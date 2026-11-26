import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { q, tx } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap, notFound } from '../lib/errors.js';
import { bookingOut, DEFAULT_STEPS } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';
import { createOrder, verifySignature } from '../lib/razorpay.js';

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
  if (sv[0]?.value?.[d.serviceType]?.enabled === false) {
    throw new ApiError(400, 'SERVICE_OFF', 'This service is not available right now. Please choose another service.');
  }

  const amount = env.PRICES[d.serviceType];
  const advance = Math.round(amount * env.ADVANCE_RATIO);
  const appt = new Date(d.appointmentTime);
  const pickup = new Date(appt.getTime() - 90 * 60e3);

  const id = await tx(async (c) => {
    const { rows } = await c.query(
      `INSERT INTO bookings (code,family_id,patient_id,hospital_id,service_type,department,appointment_time,pickup_time,
         pickup_address,return_address,pickup_lat,pickup_lng,proof_url,identity_type,identity_url,amount,advance_amount)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [genCode(), req.user.id, d.patientId, d.hospitalId, d.serviceType, d.department, appt, pickup,
       d.pickupAddress, d.returnAddress || d.pickupAddress, d.pickupLat, d.pickupLng,
       d.proofUrl ?? null, d.identityType ?? null, d.identityUrl ?? null, amount, advance],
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

bookings.post('/:id/payment/order', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  if (b.paymentStatus !== 'pending') throw new ApiError(400, 'ALREADY_PAID', 'Advance already paid');
  const order = await createOrder(b.advanceAmount, b.code);
  await q('UPDATE bookings SET razorpay_order_id=$2 WHERE id=$1', [b.id, order.id]);
  await q(`INSERT INTO payments (booking_id,amount,kind,razorpay_order_id) VALUES ($1,$2,'advance',$3)`, [b.id, b.advanceAmount, order.id]);
  res.json({ orderId: order.id, amount: b.advanceAmount, currency: 'INR', keyId: env.RAZORPAY_KEY_ID, demo: order.demo === true });
}));

bookings.post('/:id/payment/verify', wrap(async (req, res) => {
  const { paymentId, orderId, signature, method } = z.object({
    paymentId: z.string(), orderId: z.string(), signature: z.string().optional().default(''), method: z.string().optional(),
  }).parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b || b.familyUid !== req.user.id) throw notFound('Booking');
  if (!verifySignature(orderId, paymentId, signature)) throw new ApiError(400, 'SIGNATURE_INVALID', 'Payment verification failed');
  await tx(async (c) => {
    await c.query(`UPDATE bookings SET payment_status='advance_paid', status='confirmed', razorpay_payment_id=$2, updated_at=NOW() WHERE id=$1`, [b.id, paymentId]);
    await c.query(`UPDATE payments SET status='success', razorpay_payment_id=$2, method=$3 WHERE booking_id=$1 AND razorpay_order_id=$4`, [b.id, paymentId, method ?? null, orderId]);
  });
  res.json({ booking: await loadBooking(b.id) });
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
  await q(`UPDATE bookings SET status='cancelled', updated_at=NOW() WHERE id=$1`, [b.id]);
  res.json({ booking: await loadBooking(b.id) });
}));
