import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { q, tx } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap, notFound } from '../lib/errors.js';
import { bookingOut, DEFAULT_STEPS } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';
import { createOrder, verifySignature } from '../lib/razorpay.js';
import { SERVICE_KEYS, serviceTypeFor, charges, couponDiscount, loadPrices } from '../lib/pricing.js';
import { walletAdd } from '../lib/wallet.js';

export const bookings = Router();
bookings.use(requireAuth);

export const BOOKING_SELECT = `
  SELECT b.*, p.name AS patient_name, h.name AS hospital_name,
         au.name AS attendant_name, au.phone AS attendant_phone
    FROM bookings b
    JOIN patients p ON p.id = b.patient_id
    JOIN hospitals h ON h.id = b.hospital_id
    LEFT JOIN users au ON au.id = b.attendant_id`;

export async function loadBooking(id) {
  const { rows } = await q(`${BOOKING_SELECT} WHERE b.id=$1`, [id]);
  if (!rows[0]) return null;
  const { rows: steps } = await q('SELECT * FROM booking_steps WHERE booking_id=$1 ORDER BY position', [id]);
  return bookingOut(rows[0], steps);
}

const canSee = (b, user) => user.role === 'admin' || b.familyUid === user.id || b.attendantUid === user.id;

const createSchema = z.object({
  patientId: z.string().uuid(),
  hospitalId: z.string().uuid(),
  serviceType: z.enum(['hospitalCompanion', 'pickupDrop', 'hospitalWait']),
  department: z.string().max(60).default(''),
  appointmentTime: z.string().datetime({ offset: true }),
  pickupAddress: z.string().min(3),
  returnAddress: z.string().optional().default(''),
  pickupLat: z.number().default(0),
  pickupLng: z.number().default(0),
  proofUrl: z.string().url().optional().nullable(),
  identityType: z.enum(['gov', 'hosp', 'other']).optional().nullable(),
  identityUrl: z.string().url().optional().nullable(),
  // sent by the patient app
  services: z.array(z.enum(SERVICE_KEYS)).max(SERVICE_KEYS.length).optional().default([]),
  pickupTime: z.string().datetime({ offset: true }).optional().nullable(),
  instructions: z.string().max(1000).optional().default(''),
  notes: z.string().max(1000).optional().default(''),
  coupon: z.string().max(20).optional().default(''),
  clientAmount: z.number().int().nonnegative().optional().nullable(),
});

const genCode = () => 'SC' + crypto.randomInt(100000, 999999);

bookings.post('/', wrap(async (req, res) => {
  const d = createSchema.parse(req.body);
  const { rows: pat } = await q('SELECT id FROM patients WHERE id=$1 AND family_id=$2', [d.patientId, req.user.id]);
  if (!pat[0]) throw notFound('Patient');
  const { rows: hosp } = await q('SELECT id FROM hospitals WHERE id=$1 AND active', [d.hospitalId]);
  if (!hosp[0]) throw notFound('Hospital');

  // Admin can switch a service off (Admin panel > Service Management)
  const { rows: sv } = await q(`SELECT value FROM app_settings WHERE key='services'`);

  // ---- amount: always worked out here, never taken from the app ----
  const services = [...new Set(d.services)];
  let amount, discount = 0, coupon = '', breakdown = null;
  if (services.length) {
    d.serviceType = serviceTypeFor(services);
    breakdown = charges(services, await loadPrices());
    const [{ rows: prev }, { rows: mem }] = await Promise.all([
      q(`SELECT 1 FROM bookings WHERE family_id=$1 AND status NOT IN ('cancelled') LIMIT 1`, [req.user.id]),
      q(`SELECT value FROM user_data WHERE user_id=$1 AND key='membership'`, [req.user.id]),
    ]);
    const m = mem[0]?.value;
    const memberPlan = m && typeof m === 'object' && m.plan && m.expiry && new Date(m.expiry) > new Date() ? m.plan : '';
    const c = couponDiscount(d.coupon, breakdown.subtotal, { firstBooking: !prev[0], memberPlan });
    if (c.error) throw new ApiError(400, 'COUPON_INVALID', c.error);
    coupon = c.code; discount = c.discount;
    amount = Math.max(breakdown.subtotal - discount, 0);
  } else {
    amount = env.PRICES[d.serviceType]; // older clients that do not send a services list
  }
  if (d.clientAmount != null && d.clientAmount !== amount) {
    throw new ApiError(409, 'PRICE_MISMATCH', `Our prices were updated. The new total is Rs ${amount} (your app showed Rs ${d.clientAmount}). Please check the amount and pay again.`);
  }
  if (sv[0]?.value?.[d.serviceType]?.enabled === false) {
    throw new ApiError(400, 'SERVICE_OFF', 'This service is not available right now. Please choose another service.');
  }
  const advance = Math.round(amount * env.ADVANCE_RATIO);
  const appt = new Date(d.appointmentTime);
  const chosenPickup = d.pickupTime ? new Date(d.pickupTime) : null;
  const pickup = chosenPickup && chosenPickup < appt ? chosenPickup : new Date(appt.getTime() - 90 * 60e3);

  const id = await tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO bookings (code,family_id,patient_id,hospital_id,service_type,department,appointment_time,pickup_time,
         pickup_address,return_address,pickup_lat,pickup_lng,proof_url,identity_type,identity_url,amount,advance_amount,
         services,instructions,hospital_notes,coupon,discount,charges)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING id`,
      [genCode(), req.user.id, d.patientId, d.hospitalId, d.serviceType, d.department, appt, pickup,
       d.pickupAddress, d.returnAddress || d.pickupAddress, d.pickupLat, d.pickupLng,
       d.proofUrl ?? null, d.identityType ?? null, d.identityUrl ?? null, amount, advance,
       JSON.stringify(services), d.instructions || null, d.notes || null, coupon || null, discount, breakdown ? JSON.stringify(breakdown) : null],
    );
    const bid = rows[0].id;
    const steps = d.serviceType === 'pickupDrop'
      ? DEFAULT_STEPS.filter(([k]) => k === 'pickup' || k === 'drop_home')
      : d.serviceType === 'hospitalWait'
        ? DEFAULT_STEPS.filter(([k]) => k !== 'pickup' && k !== 'drop_home')
        : DEFAULT_STEPS;
    for (let i = 0; i < steps.length; i++) {
      await c.query('INSERT INTO booking_steps (booking_id,step_key,label,position) VALUES ($1,$2,$3,$4)', [bid, steps[i][0], steps[i][1], i]);
    }
    return bid;
  });
  res.status(201).json({ booking: await loadBooking(id) });
}));

bookings.get('/my', wrap(async (req, res) => {
  const scope = String(req.query.scope ?? 'all');
  const filter = {
    active: `b.status IN ('attendantAssigned','enRoute','pickedUp','atHospital')`,
    upcoming: `b.status IN ('pendingVerification','confirmed','attendantAssigned','enRoute','pickedUp','atHospital')`,
    past: `b.status IN ('completed','rated','cancelled','noShow')`,
    all: 'TRUE',
  }[scope] ?? 'TRUE';
  const { rows } = await q(`${BOOKING_SELECT} WHERE b.family_id=$1 AND ${filter} ORDER BY b.appointment_time DESC`, [req.user.id]);
  const out = [];
  for (const r of rows) {
    const { rows: steps } = await q('SELECT * FROM booking_steps WHERE booking_id=$1 ORDER BY position', [r.id]);
    out.push(bookingOut(r, steps));
  }
  res.json({ bookings: out });
}));

bookings.get('/:id', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b || !canSee(b, req.user)) throw notFound('Booking');
  res.json({ booking: b });
}));

// GET /api/bookings/:id/assistant -> real details of the partner assigned to this booking (for the customer)
bookings.get('/:id/assistant', wrap(async (req, res) => {
  const { rows: bk } = await q('SELECT family_id, attendant_id FROM bookings WHERE id=$1', [req.params.id]);
  if (!bk[0] || bk[0].family_id !== req.user.id) throw notFound('Booking');
  if (!bk[0].attendant_id) return res.json({ assistant: null });
  const pid = bk[0].attendant_id;
  const [{ rows: u }, { rows: st }, { rows: rv }] = await Promise.all([
    q(`SELECT u.name, u.phone, u.created_at, a.photo_url, a.id_verified, a.police_verified, a.training_cert
         FROM users u LEFT JOIN attendants a ON a.user_id=u.id WHERE u.id=$1`, [pid]),
    q(`SELECT COUNT(*) FILTER (WHERE status IN ('completed','rated'))::int AS visits,
              COUNT(rating)::int AS reviews, ROUND(AVG(rating),1)::float AS rating
         FROM bookings WHERE attendant_id=$1`, [pid]),
    q(`SELECT b.rating, b.rating_note, b.updated_at, fu.name FROM bookings b JOIN users fu ON fu.id=b.family_id
        WHERE b.attendant_id=$1 AND b.rating IS NOT NULL ORDER BY b.updated_at DESC LIMIT 5`, [pid]),
  ]);
  if (!u[0]) return res.json({ assistant: null });
  // Reviewers are shown as "Priya S." so other customers' full names stay private.
  const shortName = (n) => {
    const parts = String(n ?? '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'Customer';
    return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
  };
  res.json({
    assistant: {
      name: u[0].name, phone: u[0].phone, photoUrl: u[0].photo_url ?? null, memberSince: u[0].created_at,
      idVerified: u[0].id_verified === true, policeVerified: u[0].police_verified === true, trained: Boolean(u[0].training_cert),
      visitsCompleted: st[0].visits, reviewCount: st[0].reviews, rating: st[0].reviews ? st[0].rating : null,
      reviews: rv.map((r) => ({ name: shortName(r.name), rating: r.rating, note: r.rating_note ?? '', at: r.updated_at })),
    },
  });
}));

bookings.get('/:id/track', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b || !canSee(b, req.user)) throw notFound('Booking');
  const { rows } = await q('SELECT lat,lng,recorded_at FROM trip_locations WHERE booking_id=$1 ORDER BY recorded_at DESC LIMIT 100', [b.id]);
  res.json({ current: b.attendantLat != null ? { lat: b.attendantLat, lng: b.attendantLng } : null, points: rows.reverse() });
}));

// GET /api/bookings/:id/service-otp  -> family sees the pre-service OTP (generated/refreshed here, 30 min validity)
bookings.get('/:id/service-otp', wrap(async (req, res) => {
  const { rows } = await q('SELECT family_id, status, service_otp, service_otp_expires, service_started_at FROM bookings WHERE id=$1', [req.params.id]);
  const b = rows[0];
  if (!b || b.family_id !== req.user.id) throw notFound('Booking');
  const refresh = req.query.refresh === '1';
  let otp = b.service_otp, expires = b.service_otp_expires;
  if (refresh || !otp || !expires || new Date(expires) < new Date()) {
    otp = String(crypto.randomInt(1000, 9999));
    expires = new Date(Date.now() + 30 * 60e3);
    await q('UPDATE bookings SET service_otp=$2, service_otp_expires=$3 WHERE id=$1', [req.params.id, otp, expires]);
  }
  res.json({ otp, expiresAt: expires, verified: !!b.service_started_at, serviceStartedAt: b.service_started_at, status: b.status });
}));

// ---------- payments: 50% advance at booking, the rest ("balance") after the visit ----------

const payBody = z.object({
  paymentId: z.string().min(1).max(64), orderId: z.string().min(1).max(64), signature: z.string().max(200).optional().default(''), method: z.string().max(16).optional().nullable(),
});

async function startPayment(b, kind, amount) {
  const order = await createOrder(amount, `${b.code}-${kind}`);
  await q(`INSERT INTO payments (booking_id,amount,kind,razorpay_order_id) VALUES ($1,$2,$3,$4)`, [b.id, amount, kind, order.id]);
  return { orderId: order.id, amount, currency: 'INR', keyId: env.RAZORPAY_KEY_ID, demo: order.demo === true };
}

// The order must be one we created for THIS booking and this kind of payment, and still unpaid.
async function finishPayment(b, kind, body, apply) {
  const { rows } = await q(`SELECT id, status FROM payments WHERE booking_id=$1 AND razorpay_order_id=$2 AND kind=$3`, [b.id, body.orderId, kind]);
  if (!rows[0]) throw new ApiError(400, 'ORDER_UNKNOWN', 'This payment does not belong to this booking');
  if (rows[0].status === 'success') return; // already recorded, nothing more to do
  if (!verifySignature(body.orderId, body.paymentId, body.signature)) throw new ApiError(400, 'SIGNATURE_INVALID', 'Payment verification failed');
  await tx(async (c) => {
    await apply(c);
    await c.query(`UPDATE payments SET status='success', razorpay_payment_id=$2, method=$3 WHERE id=$1`, [rows[0].id, body.paymentId, body.method ?? null]);
  });
}

bookings.post('/:id/payment/order', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  if (b.paymentStatus !== 'pending') throw new ApiError(400, 'ALREADY_PAID', 'Advance already paid');
  if (['cancelled', 'noShow'].includes(b.status)) throw new ApiError(400, 'CANCELLED', 'This booking is cancelled');
  const out = await startPayment(b, 'advance', b.advanceAmount);
  await q('UPDATE bookings SET razorpay_order_id=$2 WHERE id=$1', [b.id, out.orderId]);
  res.json(out);
}));

bookings.post('/:id/payment/verify', wrap(async (req, res) => {
  const body = payBody.parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  await finishPayment(b, 'advance', body, (c) => c.query(
    `UPDATE bookings SET payment_status='advance_paid', status=CASE WHEN status='pendingVerification' THEN 'confirmed' ELSE status END,
            razorpay_payment_id=$2, updated_at=NOW() WHERE id=$1 AND payment_status='pending'`, [b.id, body.paymentId]));
  res.json({ booking: await loadBooking(b.id) });
}));

// Balance = amount - advance. It can be paid once the visit is completed.
bookings.post('/:id/payment/balance/order', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  if (b.paymentStatus === 'paid') throw new ApiError(400, 'ALREADY_PAID', 'This booking is already fully paid');
  if (b.paymentStatus !== 'advance_paid') throw new ApiError(400, 'NOT_DUE', 'There is no balance to pay for this booking');
  if (!['completed', 'rated'].includes(b.status)) throw new ApiError(400, 'NOT_COMPLETED', 'The balance can be paid after the visit is completed');
  const balance = b.amount - b.advanceAmount;
  if (balance <= 0) {
    await q(`UPDATE bookings SET payment_status='paid', updated_at=NOW() WHERE id=$1`, [b.id]);
    return res.json({ orderId: null, amount: 0, currency: 'INR', nothingDue: true });
  }
  res.json(await startPayment(b, 'balance', balance));
}));

bookings.post('/:id/payment/balance/verify', wrap(async (req, res) => {
  const body = payBody.parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  await finishPayment(b, 'balance', body, (c) => c.query(
    `UPDATE bookings SET payment_status='paid', updated_at=NOW() WHERE id=$1 AND payment_status='advance_paid'`, [b.id]));
  res.json({ booking: await loadBooking(b.id) });
}));

// POST /api/bookings/:id/payment/wallet  { kind: 'advance' | 'balance' }
// Takes the money from the customer's wallet and marks the booking paid in one step (both happen, or neither).
bookings.post('/:id/payment/wallet', wrap(async (req, res) => {
  const { kind } = z.object({ kind: z.enum(['advance', 'balance']) }).parse(req.body);
  await tx(async (c) => {
    const { rows } = await c.query('SELECT id, code, family_id, status, payment_status, amount, advance_amount FROM bookings WHERE id=$1 FOR UPDATE', [req.params.id]);
    const b = rows[0];
    if (!b || b.family_id !== req.user.id) throw notFound('Booking');
    if (['cancelled', 'noShow'].includes(b.status)) throw new ApiError(400, 'CANCELLED', 'This booking is cancelled');
    if (kind === 'advance') {
      if (b.payment_status !== 'pending') throw new ApiError(400, 'ALREADY_PAID', 'Advance already paid');
      if (b.advance_amount > 0) await walletAdd(c, req.user.id, 'debit', b.advance_amount, `Advance for booking ${b.code}`);
      await c.query(`UPDATE bookings SET payment_status='advance_paid', status=CASE WHEN status='pendingVerification' THEN 'confirmed' ELSE status END, updated_at=NOW() WHERE id=$1`, [b.id]);
      await c.query(`INSERT INTO payments (booking_id,amount,kind,method,status) VALUES ($1,$2,'advance','wallet','success')`, [b.id, b.advance_amount]);
    } else {
      if (b.payment_status === 'paid') throw new ApiError(400, 'ALREADY_PAID', 'This booking is already fully paid');
      if (b.payment_status !== 'advance_paid') throw new ApiError(400, 'NOT_DUE', 'There is no balance to pay for this booking');
      if (!['completed', 'rated'].includes(b.status)) throw new ApiError(400, 'NOT_COMPLETED', 'The balance can be paid after the visit is completed');
      const balance = b.amount - b.advance_amount;
      if (balance > 0) {
        await walletAdd(c, req.user.id, 'debit', balance, `Balance for booking ${b.code}`);
        await c.query(`INSERT INTO payments (booking_id,amount,kind,method,status) VALUES ($1,$2,'balance','wallet','success')`, [b.id, balance]);
      }
      await c.query(`UPDATE bookings SET payment_status='paid', updated_at=NOW() WHERE id=$1`, [b.id]);
    }
  });
  res.json({ booking: await loadBooking(req.params.id) });
}));

bookings.post('/:id/handover', wrap(async (req, res) => {
  const { otp } = z.object({ otp: z.string().length(4) }).parse(req.body);
  const { rows } = await q('SELECT handover_otp, family_id FROM bookings WHERE id=$1', [req.params.id]);
  if (!rows[0] || rows[0].family_id !== req.user.id) throw notFound('Booking');
  if (env.NODE_ENV !== 'production' && otp === '0000') { /* dev bypass */ }
  else if (rows[0].handover_otp !== otp) throw new ApiError(400, 'OTP_INVALID', 'Wrong handover OTP');
  await q(`UPDATE bookings SET status='completed', updated_at=NOW() WHERE id=$1`, [req.params.id]);
  await q(`UPDATE booking_steps SET done=TRUE, done_at=NOW() WHERE booking_id=$1 AND step_key='drop_home'`, [req.params.id]);
  res.json({ booking: await loadBooking(req.params.id) });
}));

bookings.post('/:id/rate', wrap(async (req, res) => {
  const { rating, note } = z.object({ rating: z.number().int().min(1).max(5), note: z.string().max(500).optional() }).parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  if (!['completed', 'rated'].includes(b.status)) throw new ApiError(400, 'NOT_COMPLETED', 'Booking not completed yet');
  await tx(async (c) => {
    await c.query(`UPDATE bookings SET rating=$2, rating_note=$3, status='rated', updated_at=NOW() WHERE id=$1`, [b.id, rating, note ?? null]);
    if (b.attendantUid) {
      await c.query(
        `UPDATE attendants SET rating = ROUND(((rating*jobs_done)+$2)/(jobs_done+1.0),2), jobs_done=jobs_done+1, updated_at=NOW() WHERE user_id=$1`,
        [b.attendantUid, rating],
      );
    }
  });
  res.json({ booking: await loadBooking(b.id) });
}));

bookings.post('/:id/cancel', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  if (!['pendingVerification', 'confirmed'].includes(b.status)) throw new ApiError(400, 'CANNOT_CANCEL', 'Booking already in progress');
  // Cancel and give the advance back to the wallet in one step, so it can never be refunded twice.
  let refunded = 0;
  await tx(async (c) => {
    const { rows } = await c.query('SELECT status, payment_status, advance_amount, code FROM bookings WHERE id=$1 FOR UPDATE', [b.id]);
    const cur = rows[0];
    if (!['pendingVerification', 'confirmed'].includes(cur.status)) throw new ApiError(400, 'CANNOT_CANCEL', 'Booking already in progress');
    if (cur.payment_status === 'advance_paid' && cur.advance_amount > 0) {
      await walletAdd(c, req.user.id, 'refund', cur.advance_amount, `Refund for booking ${cur.code}`);
      await c.query(`INSERT INTO payments (booking_id,amount,kind,method,status) VALUES ($1,$2,'refund','wallet','success')`, [b.id, cur.advance_amount]);
      refunded = cur.advance_amount;
    }
    await c.query(`UPDATE bookings SET status='cancelled', payment_status=CASE WHEN $2 > 0 THEN 'refunded' ELSE payment_status END, updated_at=NOW() WHERE id=$1`, [b.id, refunded]);
  });
  res.json({ booking: await loadBooking(b.id), refunded });
}));
