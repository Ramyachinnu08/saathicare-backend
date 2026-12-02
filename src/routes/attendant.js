import { Router } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { q, tx } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap, notFound } from '../lib/errors.js';
import { bookingOut, patientOut, hospitalOut } from '../lib/mappers.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { BOOKING_SELECT, loadBooking } from './bookings.js';
import { supportContacts } from './config.js';

export const attendant = Router();
attendant.use(requireAuth, requireRole('attendant', 'admin'));

const share = () => Number(env.ATTENDANT_SHARE ?? 0.65);

const attOut = (a) => ({
  photoUrl: a.photo_url, idVerified: a.id_verified, policeVerified: a.police_verified, trainingCert: a.training_cert,
  rating: Number(a.rating), jobsDone: a.jobs_done, status: a.status, vehicle: a.vehicle,
});

// ---------- profile ----------
attendant.get('/me', wrap(async (req, res) => {
  await q(`INSERT INTO attendants (user_id,status) VALUES ($1,'offline') ON CONFLICT (user_id) DO NOTHING`, [req.user.id]);
  const { rows } = await q('SELECT * FROM attendants WHERE user_id=$1', [req.user.id]);
  res.json({ attendant: attOut(rows[0]), sharePercent: Math.round(share() * 100) });
}));

attendant.patch('/me', wrap(async (req, res) => {
  const d = z.object({ photoUrl: z.string().url().optional().nullable(), vehicle: z.string().max(32).optional().nullable(), trainingCert: z.string().optional().nullable() }).parse(req.body);
  const { rows } = await q(
    `UPDATE attendants SET photo_url=COALESCE($2,photo_url), vehicle=COALESCE($3,vehicle), training_cert=COALESCE($4,training_cert), updated_at=NOW() WHERE user_id=$1 RETURNING *`,
    [req.user.id, d.photoUrl ?? null, d.vehicle ?? null, d.trainingCert ?? null],
  );
  res.json({ attendant: attOut(rows[0]) });
}));

attendant.post('/status', wrap(async (req, res) => {
  const { status } = z.object({ status: z.enum(['available', 'offline']) }).parse(req.body);
  await q(`INSERT INTO attendants (user_id,status) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET status=$2, updated_at=NOW()`, [req.user.id, status]);
  res.json({ ok: true });
}));

// ---------- earnings ----------
const startOfWeek = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };

attendant.get('/earnings', wrap(async (req, res) => {
  const { rows } = await q(`${BOOKING_SELECT} WHERE b.attendant_id=$1 AND b.status IN ('completed','rated') ORDER BY b.updated_at DESC`, [req.user.id]);
  const { rows: adj } = await q('SELECT * FROM partner_adjustments WHERE attendant_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const { rows: wd } = await q('SELECT * FROM partner_withdrawals WHERE attendant_id=$1 ORDER BY created_at DESC', [req.user.id]);
  const s = share();
  const weekStart = startOfWeek();
  const lastWd = wd.find((w) => w.status === 'processing');
  const items = rows.map((r) => {
    const completedAt = new Date(r.updated_at);
    const paid = completedAt < weekStart;
    const processing = !paid && lastWd && completedAt < new Date(lastWd.created_at);
    return {
      booking: bookingOut(r),
      earned: Math.round(r.amount * s),
      completedAt: r.updated_at,
      status: paid ? 'paid' : processing ? 'processing' : 'pending',
      paidAt: paid ? weekStart : null,
    };
  });
  res.json({
    sharePercent: Math.round(s * 100),
    items,
    adjustments: adj.map((a) => ({ id: a.id, bookingId: a.booking_id, kind: a.kind, amount: a.amount, reason: a.reason, status: a.status, paidAt: a.paid_at, createdAt: a.created_at })),
    withdrawals: wd.map((w) => ({ id: w.id, amount: w.amount, method: w.method, status: w.status, reference: w.reference, createdAt: w.created_at, paidAt: w.paid_at })),
  });
}));

attendant.post('/earnings/withdraw', wrap(async (req, res) => {
  const { amount, method } = z.object({ amount: z.number().int().positive(), method: z.enum(['bank', 'upi']).default('bank') }).parse(req.body);
  const { rows: open } = await q(`SELECT id FROM partner_withdrawals WHERE attendant_id=$1 AND status='processing'`, [req.user.id]);
  if (open[0]) throw new ApiError(409, 'PENDING', 'A withdrawal is already being processed');
  const { rows } = await q(
    `INSERT INTO partner_withdrawals (attendant_id, amount, method, reference) VALUES ($1,$2,$3,$4) RETURNING *`,
    [req.user.id, amount, method, 'WD' + Date.now().toString().slice(-8)],
  );
  res.status(201).json({ withdrawal: rows[0] });
}));

// ---------- job lists ----------
attendant.get('/jobs/open', wrap(async (req, res) => {
  const { rows } = await q(
    `${BOOKING_SELECT}
      WHERE b.status='confirmed' AND b.attendant_id IS NULL AND b.appointment_time > NOW() - INTERVAL '2 hours'
        AND NOT EXISTS (SELECT 1 FROM booking_rejections r WHERE r.booking_id=b.id AND r.attendant_id=$1)
      ORDER BY b.appointment_time`,
    [req.user.id],
  );
  res.json({ jobs: rows.map((r) => bookingOut(r)) });
}));

attendant.get('/jobs/mine', wrap(async (req, res) => {
  const { rows } = await q(`${BOOKING_SELECT} WHERE b.attendant_id=$1 ORDER BY b.appointment_time DESC`, [req.user.id]);
  const out = [];
  for (const r of rows) {
    const { rows: steps } = await q('SELECT * FROM booking_steps WHERE booking_id=$1 ORDER BY position', [r.id]);
    out.push(bookingOut(r, steps));
  }
  res.json({ jobs: out });
}));

attendant.get('/jobs/:id', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b) throw notFound('Job');
  const open = b.status === 'confirmed' && !b.attendantUid;
  if (!open && b.attendantUid !== req.user.id && req.user.role !== 'admin') throw notFound('Job');

  const { rows: pr } = await q('SELECT to_jsonb(p.*) AS p FROM patients p WHERE p.id=$1', [b.patientId]);
  const { rows: hr } = await q('SELECT to_jsonb(h.*) AS h FROM hospitals h WHERE h.id=$1', [b.hospitalId]);
  const { rows: fr } = await q('SELECT name, phone FROM users WHERE id=$1', [b.familyUid]);
  const p = pr[0]?.p, h = hr[0]?.h;
  res.json({
    booking: b,
    patient: p ? patientOut(p) : null,
    hospital: h ? hospitalOut(h) : null,
    family: fr[0] ? { name: fr[0].name, phone: fr[0].phone } : null,
    earning: Math.round(b.amount * share()),
    sharePercent: Math.round(share() * 100),
    supportPhone: (await supportContacts()).phone,
  });
}));

// ---------- accept / reject ----------
attendant.post('/jobs/:id/accept', wrap(async (req, res) => {
  const { rowCount } = await q(
    `UPDATE bookings SET attendant_id=$2, status='attendantAssigned', handover_otp=$3, updated_at=NOW()
      WHERE id=$1 AND status='confirmed' AND attendant_id IS NULL`,
    [req.params.id, req.user.id, String(crypto.randomInt(1000, 9999))],
  );
  if (!rowCount) throw new ApiError(409, 'TAKEN', 'This booking was already taken by another partner');
  await q(`UPDATE attendants SET status='on_trip', updated_at=NOW() WHERE user_id=$1`, [req.user.id]);
  res.json({ booking: await loadBooking(req.params.id) });
}));

attendant.post('/jobs/:id/reject', wrap(async (req, res) => {
  const { reason } = z.object({ reason: z.string().min(2).max(300) }).parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b) throw notFound('Job');
  await q(
    `INSERT INTO booking_rejections (booking_id, attendant_id, reason) VALUES ($1,$2,$3)
     ON CONFLICT (booking_id, attendant_id) DO UPDATE SET reason=$3, created_at=NOW()`,
    [b.id, req.user.id, reason],
  );
  if (b.attendantUid === req.user.id && b.status === 'attendantAssigned') {
    await q(`UPDATE bookings SET attendant_id=NULL, status='confirmed', updated_at=NOW() WHERE id=$1`, [b.id]);
    await q(`UPDATE attendants SET status='available', updated_at=NOW() WHERE user_id=$1`, [req.user.id]);
  }
  res.json({ ok: true });
}));

// ---------- job execution ----------
attendant.post('/jobs/:id/start', wrap(async (req, res) => {
  const { rowCount } = await q(`UPDATE bookings SET status='enRoute', updated_at=NOW() WHERE id=$1 AND attendant_id=$2 AND status='attendantAssigned'`, [req.params.id, req.user.id]);
  if (!rowCount) throw notFound('Job');
  res.json({ booking: await loadBooking(req.params.id) });
}));

attendant.post('/jobs/:id/verify-service-otp', wrap(async (req, res) => {
  const { otp } = z.object({ otp: z.string().length(4) }).parse(req.body);
  const { rows } = await q('SELECT service_otp, service_otp_expires FROM bookings WHERE id=$1 AND attendant_id=$2', [req.params.id, req.user.id]);
  const b = rows[0];
  if (!b) throw notFound('Job');
  const devBypass = env.NODE_ENV !== 'production' && otp === '0000';
  if (!devBypass) {
    if (!b.service_otp || b.service_otp !== otp) throw new ApiError(400, 'OTP_INVALID', 'Wrong OTP');
    if (b.service_otp_expires && new Date(b.service_otp_expires) < new Date()) throw new ApiError(400, 'OTP_EXPIRED', 'OTP expired. Ask the family to resend.');
  }
  await q(`UPDATE bookings SET service_started_at=NOW(), status=CASE WHEN status IN ('attendantAssigned','enRoute') THEN 'enRoute' ELSE status END, updated_at=NOW() WHERE id=$1`, [req.params.id]);
  res.json({ booking: await loadBooking(req.params.id) });
}));

attendant.post('/jobs/:id/step', wrap(async (req, res) => {
  const { key, photoUrl, note } = z.object({ key: z.string(), photoUrl: z.string().url().optional().nullable(), note: z.string().max(500).optional() }).parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b || b.attendantUid !== req.user.id) throw notFound('Job');
  await tx(async (c) => {
    const { rowCount } = await c.query(
      `UPDATE booking_steps SET done=TRUE, done_at=NOW(), photo_url=COALESCE($3,photo_url), note=COALESCE($4,note) WHERE booking_id=$1 AND step_key=$2`,
      [b.id, key, photoUrl ?? null, note ?? null],
    );
    if (!rowCount) throw new ApiError(400, 'BAD_STEP', 'Unknown step');
    const status = key === 'pickup' ? 'pickedUp' : key === 'registration' ? 'atHospital' : key === 'drop_home' ? 'completed' : null;
    if (status) await c.query(`UPDATE bookings SET status=$2, pickup_photo_url=COALESCE($3,pickup_photo_url), updated_at=NOW() WHERE id=$1`, [b.id, status, key === 'pickup' ? photoUrl ?? null : null]);
    if (key === 'drop_home') await c.query(`UPDATE attendants SET status='available', jobs_done=COALESCE(jobs_done,0)+1, updated_at=NOW() WHERE user_id=$1`, [req.user.id]);
  });
  res.json({ booking: await loadBooking(b.id) });
}));

attendant.get('/jobs/:id/handover-otp', wrap(async (req, res) => {
  const { rows } = await q('SELECT handover_otp FROM bookings WHERE id=$1 AND attendant_id=$2', [req.params.id, req.user.id]);
  if (!rows[0]) throw notFound('Job');
  res.json({ otp: rows[0].handover_otp });
}));

attendant.post('/location', wrap(async (req, res) => {
  const { bookingId, lat, lng } = z.object({ bookingId: z.string().uuid(), lat: z.number(), lng: z.number() }).parse(req.body);
  const { rowCount } = await q(`UPDATE bookings SET attendant_lat=$3, attendant_lng=$4 WHERE id=$1 AND attendant_id=$2`, [bookingId, req.user.id, lat, lng]);
  if (!rowCount) throw notFound('Job');
  await q('INSERT INTO trip_locations (booking_id,lat,lng) VALUES ($1,$2,$3)', [bookingId, lat, lng]);
  await q(`UPDATE attendants SET current_lat=$2, current_lng=$3, updated_at=NOW() WHERE user_id=$1`, [req.user.id, lat, lng]);
  res.json({ ok: true });
}));
