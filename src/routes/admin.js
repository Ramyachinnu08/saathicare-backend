import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap, notFound } from '../lib/errors.js';
import { bookingOut, incidentOut, userOut, hospitalOut, patientOut } from '../lib/mappers.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { BOOKING_SELECT, loadBooking } from './bookings.js';

export const admin = Router();
admin.use(requireAuth, requireRole('admin'));

const STATUSES = ['pendingVerification', 'confirmed', 'attendantAssigned', 'enRoute', 'pickedUp', 'atHospital', 'completed', 'rated', 'cancelled', 'noShow'];
const ACTIVE = `('attendantAssigned','enRoute','pickedUp','atHospital')`;

// Booking rows with the family (customer) name and phone added
const ADMIN_BOOKING_SELECT = `
  SELECT x.*, fu.name AS family_name, fu.phone AS family_phone
    FROM (${BOOKING_SELECT}) x
    JOIN users fu ON fu.id = x.family_id`;

const adminBookingOut = (r) => ({ ...bookingOut(r), familyName: r.family_name ?? null, familyPhone: r.family_phone ?? null, updatedAt: r.updated_at });

const partnerOut = (r) => ({
  ...userOut(r),
  createdAt: r.created_at,
  blocked: r.blocked === true,
  photoUrl: r.photo_url,
  rating: Number(r.rating),
  jobsDone: r.jobs_done,
  status: r.status,
  vehicle: r.vehicle,
  trainingCert: r.training_cert,
  idVerified: r.id_verified,
  policeVerified: r.police_verified,
  verified: r.id_verified && r.police_verified,
  lat: r.current_lat,
  lng: r.current_lng,
  activeJobs: r.active_jobs ?? 0,
  completedJobs: r.completed_jobs ?? 0,
});

const PARTNER_SELECT = `
  SELECT u.*, a.photo_url, a.id_verified, a.police_verified, a.training_cert, a.rating, a.jobs_done, a.status,
         a.vehicle, a.current_lat, a.current_lng,
         (SELECT COUNT(*) FROM bookings b WHERE b.attendant_id=u.id AND b.status IN ${ACTIVE})::int AS active_jobs,
         (SELECT COUNT(*) FROM bookings b WHERE b.attendant_id=u.id AND b.status IN ('completed','rated'))::int AS completed_jobs
    FROM users u JOIN attendants a ON a.user_id=u.id`;

// ---------------------------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------------------------

// GET /api/admin/stats  (kept for older clients)
admin.get('/stats', wrap(async (_req, res) => {
  const { rows } = await q(`
    SELECT
      (SELECT COUNT(*) FROM bookings WHERE status='pendingVerification')::int AS pending_verification,
      (SELECT COUNT(*) FROM bookings WHERE status='confirmed' AND attendant_id IS NULL)::int AS awaiting_attendant,
      (SELECT COUNT(*) FROM bookings WHERE status IN ${ACTIVE})::int AS active,
      (SELECT COUNT(*) FROM bookings WHERE status IN ('completed','rated'))::int AS completed,
      (SELECT COUNT(*) FROM incidents WHERE status='open')::int AS open_incidents,
      (SELECT COUNT(*) FROM users WHERE role='family')::int AS families,
      (SELECT COUNT(*) FROM users WHERE role='attendant')::int AS attendants,
      (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='success')::int AS revenue`);
  res.json(rows[0]);
}));

// GET /api/admin/dashboard  -> cards, 7-day chart, status chart, recent bookings, partners waiting for approval
admin.get('/dashboard', wrap(async (_req, res) => {
  const { rows: c } = await q(`
    SELECT
      (SELECT COUNT(*) FROM patients)::int AS total_patients,
      (SELECT COUNT(*) FROM users WHERE role='family')::int AS total_families,
      (SELECT COUNT(*) FROM attendants)::int AS total_partners,
      (SELECT COUNT(*) FROM attendants WHERE id_verified AND police_verified)::int AS verified_partners,
      (SELECT COUNT(*) FROM attendants WHERE NOT (id_verified AND police_verified))::int AS pending_partners,
      (SELECT COUNT(*) FROM bookings)::int AS total_bookings,
      (SELECT COUNT(*) FROM bookings WHERE created_at >= date_trunc('day', NOW()))::int AS new_bookings,
      (SELECT COUNT(*) FROM bookings WHERE status='confirmed' AND attendant_id IS NULL)::int AS awaiting_partner,
      (SELECT COUNT(*) FROM bookings WHERE status IN ${ACTIVE})::int AS active_visits,
      (SELECT COUNT(*) FROM bookings WHERE status IN ('completed','rated'))::int AS completed_visits,
      (SELECT COUNT(*) FROM bookings WHERE status='cancelled')::int AS cancelled_bookings,
      (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='success')::int AS total_revenue,
      (SELECT COALESCE(SUM(amount - advance_amount),0) FROM bookings
        WHERE payment_status='advance_paid' AND status NOT IN ('cancelled','noShow'))::int AS pending_payments,
      (SELECT COUNT(*) FROM incidents WHERE status='open')::int AS emergency_requests`);

  const { rows: byDay } = await q(`
    SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COUNT(b.id)::int AS count
      FROM generate_series(date_trunc('day', NOW()) - INTERVAL '6 days', date_trunc('day', NOW()), INTERVAL '1 day') AS d(day)
      LEFT JOIN bookings b ON date_trunc('day', b.created_at) = d.day
     GROUP BY d.day ORDER BY d.day`);

  const { rows: byStatus } = await q(`SELECT status, COUNT(*)::int AS count FROM bookings GROUP BY status ORDER BY count DESC`);
  const { rows: recent } = await q(`${ADMIN_BOOKING_SELECT} ORDER BY x.created_at DESC LIMIT 6`);
  const { rows: pending } = await q(`${PARTNER_SELECT} WHERE NOT (a.id_verified AND a.police_verified) ORDER BY u.created_at DESC LIMIT 6`);

  res.json({
    cards: c[0],
    byDay,
    byStatus,
    recentBookings: recent.map(adminBookingOut),
    pendingPartners: pending.map(partnerOut),
  });
}));

// ---------------------------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------------------------

// GET /api/admin/bookings?status=&q=     status can also be: active | unassigned
admin.get('/bookings', wrap(async (req, res) => {
  const status = req.query.status?.toString() || null;
  const search = (req.query.q ?? '').toString().trim();
  let where = 'TRUE';
  const params = [search];
  if (status === 'active') where = `x.status IN ${ACTIVE}`;
  else if (status === 'unassigned') where = `x.status IN ('pendingVerification','confirmed') AND x.attendant_id IS NULL`;
  else if (status) {
    if (!STATUSES.includes(status)) throw new ApiError(400, 'BAD_STATUS', 'Unknown status');
    params.push(status);
    where = `x.status = $2`;
  }
  const { rows } = await q(
    `${ADMIN_BOOKING_SELECT}
      WHERE ${where}
        AND ($1 = '' OR x.code ILIKE '%'||$1||'%' OR x.patient_name ILIKE '%'||$1||'%' OR x.hospital_name ILIKE '%'||$1||'%'
             OR fu.phone ILIKE '%'||$1||'%' OR fu.name ILIKE '%'||$1||'%' OR COALESCE(x.attendant_name,'') ILIKE '%'||$1||'%')
      ORDER BY x.created_at DESC LIMIT 300`,
    params,
  );
  res.json({ bookings: rows.map(adminBookingOut) });
}));

// GET /api/admin/bookings/:id  -> booking + patient + hospital + family + who rejected it
admin.get('/bookings/:id', wrap(async (req, res) => {
  const b = await loadBooking(req.params.id);
  if (!b) throw notFound('Booking');
  const { rows: pr } = await q('SELECT to_jsonb(p.*) AS p FROM patients p WHERE p.id=$1', [b.patientId]);
  const { rows: hr } = await q('SELECT to_jsonb(h.*) AS h FROM hospitals h WHERE h.id=$1', [b.hospitalId]);
  const { rows: fr } = await q('SELECT name, phone, email FROM users WHERE id=$1', [b.familyUid]);
  const { rows: rej } = await q(
    `SELECT r.reason, r.created_at, u.name, u.phone FROM booking_rejections r JOIN users u ON u.id=r.attendant_id
      WHERE r.booking_id=$1 ORDER BY r.created_at DESC`,
    [b.id],
  );
  const { rows: pay } = await q('SELECT amount, kind, method, status, created_at FROM payments WHERE booking_id=$1 ORDER BY created_at', [b.id]);
  const { rows: otp } = await q('SELECT handover_otp, service_otp, rating_note, updated_at FROM bookings WHERE id=$1', [b.id]);
  res.json({
    booking: { ...b, updatedAt: otp[0]?.updated_at ?? null, ratingNote: otp[0]?.rating_note ?? null },
    patient: pr[0]?.p ? patientOut(pr[0].p) : null,
    hospital: hr[0]?.h ? hospitalOut(hr[0].h) : null,
    family: fr[0] ?? null,
    rejections: rej.map((r) => ({ name: r.name, phone: r.phone, reason: r.reason, at: r.created_at })),
    payments: pay.map((p) => ({ amount: p.amount, kind: p.kind, method: p.method, status: p.status, at: p.created_at })),
    otps: { handover: otp[0]?.handover_otp ?? null, service: otp[0]?.service_otp ?? null },
  });
}));

// POST /api/admin/bookings/:id/verify  -> call-back done, booking confirmed
admin.post('/bookings/:id/verify', wrap(async (req, res) => {
  await q(`UPDATE bookings SET callback_confirmed=TRUE, status=CASE WHEN payment_status<>'pending' AND status='pendingVerification' THEN 'confirmed' ELSE status END, updated_at=NOW() WHERE id=$1`, [req.params.id]);
  const b = await loadBooking(req.params.id);
  if (!b) throw notFound('Booking');
  res.json({ booking: b });
}));

// POST /api/admin/bookings/:id/assign  { attendantId }   (also used to re-assign)
admin.post('/bookings/:id/assign', wrap(async (req, res) => {
  const { attendantId } = z.object({ attendantId: z.string().uuid() }).parse(req.body);
  const cur = await loadBooking(req.params.id);
  if (!cur) throw notFound('Booking');
  if (!['pendingVerification', 'confirmed', 'attendantAssigned'].includes(cur.status)) {
    throw new ApiError(400, 'CANNOT_ASSIGN', 'This booking is already in progress or finished');
  }
  const { rows: att } = await q('SELECT user_id FROM attendants WHERE user_id=$1', [attendantId]);
  if (!att[0]) throw notFound('Partner');
  await q(
    `UPDATE bookings SET attendant_id=$2, status='attendantAssigned',
            handover_otp=LPAD((floor(random()*9000)+1000)::text,4,'0'), updated_at=NOW() WHERE id=$1`,
    [req.params.id, attendantId],
  );
  // free the previous partner if this was a re-assignment
  if (cur.attendantUid && cur.attendantUid !== attendantId) {
    await q(`UPDATE attendants SET status='available', updated_at=NOW() WHERE user_id=$1 AND status='on_trip'`, [cur.attendantUid]);
  }
  res.json({ booking: await loadBooking(req.params.id) });
}));

// POST /api/admin/bookings/:id/unassign  -> back to "confirmed", open for partners again
admin.post('/bookings/:id/unassign', wrap(async (req, res) => {
  const cur = await loadBooking(req.params.id);
  if (!cur) throw notFound('Booking');
  if (cur.status !== 'attendantAssigned') throw new ApiError(400, 'CANNOT_UNASSIGN', 'Only possible before the visit starts');
  await q(`UPDATE bookings SET attendant_id=NULL, status='confirmed', updated_at=NOW() WHERE id=$1`, [cur.id]);
  if (cur.attendantUid) await q(`UPDATE attendants SET status='available', updated_at=NOW() WHERE user_id=$1 AND status='on_trip'`, [cur.attendantUid]);
  res.json({ booking: await loadBooking(cur.id) });
}));

// POST /api/admin/bookings/:id/status  { status }
admin.post('/bookings/:id/status', wrap(async (req, res) => {
  const { status } = z.object({ status: z.enum(STATUSES) }).parse(req.body);
  const cur = await loadBooking(req.params.id);
  if (!cur) throw notFound('Booking');
  await q(`UPDATE bookings SET status=$2, updated_at=NOW() WHERE id=$1`, [req.params.id, status]);
  if (cur.attendantUid && ['cancelled', 'noShow', 'completed'].includes(status)) {
    await q(`UPDATE attendants SET status='available', updated_at=NOW() WHERE user_id=$1 AND status='on_trip'`, [cur.attendantUid]);
  }
  res.json({ booking: await loadBooking(req.params.id) });
}));

// ---------------------------------------------------------------------------------------------
// Partners
// ---------------------------------------------------------------------------------------------

// GET /api/admin/partners?filter=all|pending|verified|online&q=
admin.get('/partners', wrap(async (req, res) => {
  const filter = (req.query.filter ?? 'all').toString();
  const search = (req.query.q ?? '').toString().trim();
  const where = {
    pending: 'NOT (a.id_verified AND a.police_verified)',
    verified: 'a.id_verified AND a.police_verified',
    online: `a.status IN ('available','on_trip')`,
    all: 'TRUE',
  }[filter] ?? 'TRUE';
  const { rows } = await q(
    `${PARTNER_SELECT} WHERE ${where} AND ($1 = '' OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%')
      ORDER BY u.created_at DESC LIMIT 500`,
    [search],
  );
  res.json({ partners: rows.map(partnerOut) });
}));

// GET /api/admin/partners/available?bookingId=   -> for the assignment screen
admin.get('/partners/available', wrap(async (req, res) => {
  const bookingId = req.query.bookingId?.toString() || null;
  const { rows } = await q(
    `${PARTNER_SELECT} ORDER BY (a.id_verified AND a.police_verified) DESC, (a.status='available') DESC, a.rating DESC, u.name`,
  );
  let rejected = new Set();
  if (bookingId) {
    const { rows: rj } = await q('SELECT attendant_id FROM booking_rejections WHERE booking_id=$1', [bookingId]);
    rejected = new Set(rj.map((r) => r.attendant_id));
  }
  res.json({ partners: rows.map((r) => ({ ...partnerOut(r), rejectedThis: rejected.has(r.id) })) });
}));

// GET /api/admin/partners/:id  -> profile + everything the partner saved (documents, bank, profile) + work history
admin.get('/partners/:id', wrap(async (req, res) => {
  const { rows } = await q(`${PARTNER_SELECT} WHERE u.id=$1`, [req.params.id]);
  if (!rows[0]) throw notFound('Partner');
  const { rows: data } = await q('SELECT key, value, updated_at FROM user_data WHERE user_id=$1 ORDER BY key', [req.params.id]);
  const { rows: jobs } = await q(`${ADMIN_BOOKING_SELECT} WHERE x.attendant_id=$1 ORDER BY x.appointment_time DESC LIMIT 30`, [req.params.id]);
  const { rows: rej } = await q(
    `SELECT r.reason, r.created_at, b.code FROM booking_rejections r JOIN bookings b ON b.id=r.booking_id
      WHERE r.attendant_id=$1 ORDER BY r.created_at DESC LIMIT 30`,
    [req.params.id],
  );
  res.json({
    partner: partnerOut(rows[0]),
    data: data.map((d) => ({ key: d.key, value: d.value, updatedAt: d.updated_at })),
    jobs: jobs.map(adminBookingOut),
    rejections: rej.map((r) => ({ code: r.code, reason: r.reason, at: r.created_at })),
  });
}));

// POST /api/admin/partners/:id/approve  { approved: true|false }
admin.post('/partners/:id/approve', wrap(async (req, res) => {
  const { approved } = z.object({ approved: z.boolean() }).parse(req.body);
  const { rowCount } = await q(
    `UPDATE attendants SET id_verified=$2, police_verified=$2,
            status=CASE WHEN $2 THEN status ELSE 'offline' END, updated_at=NOW() WHERE user_id=$1`,
    [req.params.id, approved],
  );
  if (!rowCount) throw notFound('Partner');
  const { rows } = await q(`${PARTNER_SELECT} WHERE u.id=$1`, [req.params.id]);
  res.json({ partner: partnerOut(rows[0]) });
}));

// Older attendant endpoints (kept so nothing else breaks)
admin.get('/attendants', wrap(async (_req, res) => {
  const { rows } = await q(`${PARTNER_SELECT} ORDER BY u.name`);
  res.json({ attendants: rows.map(partnerOut) });
}));

// POST /api/admin/attendants  { phone, name, vehicle? }
admin.post('/attendants', wrap(async (req, res) => {
  const { phone, name, vehicle } = z.object({
    phone: z.string().regex(/^\+91\d{10}$/, 'Phone must be +91XXXXXXXXXX'), name: z.string().min(2).max(100), vehicle: z.string().max(32).optional(),
  }).parse(req.body);
  const { rows: ex } = await q('SELECT role FROM users WHERE phone=$1', [phone]);
  if (ex[0] && ex[0].role !== 'attendant') throw new ApiError(409, 'EXISTS', 'This mobile number already belongs to a patient or admin account');
  const { rows } = await q(
    `INSERT INTO users (phone,name,role,account_type) VALUES ($1,$2,'attendant','partner')
     ON CONFLICT (phone) DO UPDATE SET name=$2 RETURNING *`,
    [phone, name],
  );
  await q(`INSERT INTO attendants (user_id,vehicle) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET vehicle=COALESCE($2,attendants.vehicle)`, [rows[0].id, vehicle ?? null]);
  res.status(201).json({ user: userOut(rows[0]) });
}));

admin.post('/attendants/:id/verify', wrap(async (req, res) => {
  const { idVerified, policeVerified } = z.object({ idVerified: z.boolean().optional(), policeVerified: z.boolean().optional() }).parse(req.body);
  await q(`UPDATE attendants SET id_verified=COALESCE($2,id_verified), police_verified=COALESCE($3,police_verified), updated_at=NOW() WHERE user_id=$1`, [req.params.id, idVerified ?? null, policeVerified ?? null]);
  res.json({ ok: true });
}));


// =============================================================================================
// PART 2: patients (family accounts), payments, wallet, live tracking
// =============================================================================================

const audit = (c, adminId, action, targetId, details) =>
  c.query('INSERT INTO admin_audit (admin_id, action, target_id, details) VALUES ($1,$2,$3,$4)', [adminId, action, targetId, JSON.stringify(details ?? {})]);

// Wallet lives in user_data (key "wallet") in the same shape the patient app uses:
// { balance, transactions: [{ id, type: credit|debit|refund, amount, note, date }] }
async function walletAdd(c, userId, type, amount, note) {
  const { rows } = await c.query(`SELECT value FROM user_data WHERE user_id=$1 AND key='wallet' FOR UPDATE`, [userId]);
  const v = rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
  const w = { balance: Number(v.balance) || 0, transactions: Array.isArray(v.transactions) ? v.transactions : [] };
  if (type === 'debit' && w.balance < amount) throw new ApiError(400, 'LOW_BALANCE', `Wallet has only Rs ${w.balance}`);
  w.balance += type === 'debit' ? -amount : amount;
  w.transactions.unshift({ id: 'tx' + Date.now(), type, amount, note, date: new Date().toISOString() });
  await c.query(
    `INSERT INTO user_data (user_id, key, value, updated_at) VALUES ($1,'wallet',$2,NOW())
     ON CONFLICT (user_id, key) DO UPDATE SET value=$2, updated_at=NOW()`,
    [userId, JSON.stringify(w)],
  );
  return w;
}
const walletOf = (value) => {
  const v = value && typeof value === 'object' ? value : {};
  return { balance: Number(v.balance) || 0, transactions: Array.isArray(v.transactions) ? v.transactions : [] };
};

const familyOut = (r) => ({
  ...userOut(r),
  createdAt: r.created_at,
  blocked: r.blocked === true,
  phoneVerified: r.phone_verified === true,
  patientCount: r.patient_count ?? 0,
  bookingCount: r.booking_count ?? 0,
  totalPaid: r.total_paid ?? 0,
  walletBalance: walletOf(r.wallet).balance,
});

const FAMILY_SELECT = `
  SELECT u.*,
         (SELECT COUNT(*) FROM patients p WHERE p.family_id=u.id)::int AS patient_count,
         (SELECT COUNT(*) FROM bookings b WHERE b.family_id=u.id)::int AS booking_count,
         (SELECT COALESCE(SUM(pay.amount),0) FROM payments pay JOIN bookings b ON b.id=pay.booking_id
           WHERE b.family_id=u.id AND pay.status='success' AND pay.kind IN ('advance','balance'))::int AS total_paid,
         (SELECT value FROM user_data d WHERE d.user_id=u.id AND d.key='wallet') AS wallet
    FROM users u`;

// GET /api/admin/families?q=&filter=all|blocked
admin.get('/families', wrap(async (req, res) => {
  const search = (req.query.q ?? '').toString().trim();
  const blockedOnly = req.query.filter === 'blocked';
  const { rows } = await q(
    `${FAMILY_SELECT} WHERE u.role='family' AND u.phone NOT LIKE 'del_%'
       AND ($2::boolean = FALSE OR u.blocked)
       AND ($1 = '' OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%' OR COALESCE(u.email,'') ILIKE '%'||$1||'%'
            OR EXISTS (SELECT 1 FROM patients p WHERE p.family_id=u.id AND p.name ILIKE '%'||$1||'%'))
     ORDER BY u.created_at DESC LIMIT 500`,
    [search, blockedOnly],
  );
  res.json({ families: rows.map(familyOut) });
}));

// GET /api/admin/families/:id -> account, patients, bookings, payments, wallet, membership, saved profile
admin.get('/families/:id', wrap(async (req, res) => {
  const { rows } = await q(`${FAMILY_SELECT} WHERE u.id=$1 AND u.role='family'`, [req.params.id]);
  if (!rows[0]) throw notFound('Account');
  const { rows: pats } = await q('SELECT to_jsonb(p.*) AS p FROM patients p WHERE p.family_id=$1 ORDER BY p.created_at', [req.params.id]);
  const { rows: bks } = await q(`${ADMIN_BOOKING_SELECT} WHERE x.family_id=$1 ORDER BY x.created_at DESC LIMIT 50`, [req.params.id]);
  const { rows: pay } = await q(
    `SELECT pay.amount, pay.kind, pay.method, pay.status, pay.created_at, b.code FROM payments pay JOIN bookings b ON b.id=pay.booking_id
      WHERE b.family_id=$1 ORDER BY pay.created_at DESC LIMIT 100`,
    [req.params.id],
  );
  const { rows: data } = await q(`SELECT key, value FROM user_data WHERE user_id=$1 AND key IN ('membership','profile')`, [req.params.id]);
  const get = (k) => data.find((d) => d.key === k)?.value ?? null;
  res.json({
    family: familyOut(rows[0]),
    patients: pats.map((r) => patientOut(r.p)),
    bookings: bks.map(adminBookingOut),
    payments: pay.map((p) => ({ amount: p.amount, kind: p.kind, method: p.method, status: p.status, at: p.created_at, code: p.code })),
    wallet: walletOf(rows[0].wallet),
    membership: get('membership'),
    profile: get('profile'),
  });
}));

// POST /api/admin/users/:id/block  { blocked: true|false }   (patients and partners; never admins)
admin.post('/users/:id/block', wrap(async (req, res) => {
  const { blocked } = z.object({ blocked: z.boolean() }).parse(req.body);
  await tx(async (c) => {
    const { rows } = await c.query(`UPDATE users SET blocked=$2 WHERE id=$1 AND role<>'admin' RETURNING id`, [req.params.id, blocked]);
    if (!rows[0]) throw notFound('Account');
    if (blocked) {
      await c.query('UPDATE refresh_tokens SET revoked=TRUE WHERE user_id=$1', [req.params.id]);
      await c.query(`UPDATE attendants SET status='offline', updated_at=NOW() WHERE user_id=$1`, [req.params.id]);
    }
    await audit(c, req.user.id, blocked ? 'block_account' : 'unblock_account', req.params.id, {});
  });
  res.json({ ok: true, blocked });
}));

// ---------- wallet ----------

// GET /api/admin/wallets?q=  -> every family account that has a wallet
admin.get('/wallets', wrap(async (req, res) => {
  const search = (req.query.q ?? '').toString().trim();
  const { rows } = await q(
    `SELECT u.id, u.name, u.phone, d.value, d.updated_at FROM user_data d JOIN users u ON u.id=d.user_id
      WHERE d.key='wallet' AND ($1 = '' OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%')
      ORDER BY d.updated_at DESC LIMIT 500`,
    [search],
  );
  const wallets = rows.map((r) => {
    const w = walletOf(r.value);
    const sum = (t) => w.transactions.filter((x) => x.type === t).reduce((a, x) => a + (Number(x.amount) || 0), 0);
    return { uid: r.id, name: r.name, phone: r.phone, balance: w.balance, added: sum('credit'), spent: sum('debit'), refunded: sum('refund'), txCount: w.transactions.length, updatedAt: r.updated_at, last: w.transactions.slice(0, 1)[0] ?? null };
  });
  res.json({ wallets, totalBalance: wallets.reduce((a, w) => a + w.balance, 0) });
}));

// POST /api/admin/users/:id/wallet/adjust  { amount: +/- integer, note }
admin.post('/users/:id/wallet/adjust', wrap(async (req, res) => {
  const { amount, note } = z.object({ amount: z.number().int().refine((n) => n !== 0, 'Amount cannot be 0'), note: z.string().min(3).max(200) }).parse(req.body);
  const { rows: u } = await q(`SELECT id FROM users WHERE id=$1 AND role='family'`, [req.params.id]);
  if (!u[0]) throw notFound('Account');
  const wallet = await tx(async (c) => {
    const w = await walletAdd(c, req.params.id, amount > 0 ? 'credit' : 'debit', Math.abs(amount), `Admin adjustment: ${note}`);
    await audit(c, req.user.id, 'wallet_adjust', req.params.id, { amount, note, balanceAfter: w.balance });
    return w;
  });
  res.json({ wallet });
}));

// ---------- payments ----------

// GET /api/admin/payments?kind=&status=&q=
admin.get('/payments', wrap(async (req, res) => {
  const kind = req.query.kind?.toString() || null;
  const status = req.query.status?.toString() || null;
  const search = (req.query.q ?? '').toString().trim();
  const share = Number(env.ATTENDANT_SHARE ?? 0.65);
  const { rows } = await q(
    `SELECT pay.*, b.code, b.id AS bid, fu.name AS family_name, fu.phone AS family_phone
       FROM payments pay JOIN bookings b ON b.id=pay.booking_id JOIN users fu ON fu.id=b.family_id
      WHERE ($1::text IS NULL OR pay.kind=$1) AND ($2::text IS NULL OR pay.status=$2)
        AND ($3 = '' OR b.code ILIKE '%'||$3||'%' OR fu.name ILIKE '%'||$3||'%' OR fu.phone ILIKE '%'||$3||'%')
      ORDER BY pay.created_at DESC LIMIT 300`,
    [kind, status, search],
  );
  const { rows: t } = await q(`
    SELECT
      (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='success' AND kind IN ('advance','balance'))::int AS collected,
      (SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='success' AND kind='refund')::int AS refunded,
      (SELECT COUNT(*) FROM payments WHERE status='failed')::int AS failed_count,
      (SELECT COALESCE(SUM(amount),0) FROM bookings WHERE status IN ('completed','rated'))::int AS completed_value,
      (SELECT COALESCE(SUM(amount - advance_amount),0) FROM bookings WHERE payment_status='advance_paid' AND status NOT IN ('cancelled','noShow'))::int AS balance_due,
      (SELECT COALESCE(SUM(amount),0) FROM partner_withdrawals WHERE status='processing')::int AS payouts_pending,
      (SELECT COALESCE(SUM(amount),0) FROM partner_withdrawals WHERE status='paid')::int AS payouts_paid`);
  const x = t[0];
  res.json({
    summary: {
      collected: x.collected, refunded: x.refunded, failedCount: x.failed_count, balanceDue: x.balance_due,
      partnerEarnings: Math.round(x.completed_value * share), platformShare: Math.round(x.completed_value * (1 - share)),
      sharePercent: Math.round(share * 100), payoutsPending: x.payouts_pending, payoutsPaid: x.payouts_paid,
    },
    payments: rows.map((p) => ({ id: p.id, bookingId: p.bid, code: p.code, familyName: p.family_name, familyPhone: p.family_phone, amount: p.amount, kind: p.kind, method: p.method, status: p.status, orderId: p.razorpay_order_id, paymentId: p.razorpay_payment_id, at: p.created_at })),
  });
}));

// POST /api/admin/bookings/:id/refund  { amount, note? }  -> money goes to the customer's SathiCare wallet
admin.post('/bookings/:id/refund', wrap(async (req, res) => {
  const { amount, note } = z.object({ amount: z.number().int().positive(), note: z.string().max(200).optional() }).parse(req.body);
  const b = await loadBooking(req.params.id);
  if (!b) throw notFound('Booking');
  if (b.paymentStatus === 'pending') throw new ApiError(400, 'NOT_PAID', 'Nothing was paid for this booking');
  if (b.paymentStatus === 'refunded') throw new ApiError(409, 'ALREADY_REFUNDED', 'This booking is already refunded');
  await tx(async (c) => {
    const { rows: paid } = await c.query(`SELECT COALESCE(SUM(amount),0)::int AS n FROM payments WHERE booking_id=$1 AND status='success' AND kind IN ('advance','balance')`, [b.id]);
    if (amount > paid[0].n) throw new ApiError(400, 'TOO_MUCH', `Only Rs ${paid[0].n} was paid for this booking`);
    // The patient app credits the wallet itself when the customer cancels. Do not pay twice.
    const { rows: wr } = await c.query(`SELECT value FROM user_data WHERE user_id=$1 AND key='wallet'`, [b.familyUid]);
    const already = walletOf(wr[0]?.value).transactions.some((t) => t.type === 'refund' && String(t.note ?? '').includes(b.code));
    if (already) throw new ApiError(409, 'ALREADY_IN_WALLET', `A refund for ${b.code} is already in the customer's wallet`);
    await walletAdd(c, b.familyUid, 'refund', amount, `Refund for booking ${b.code}${note ? ' - ' + note : ''}`);
    await c.query(`INSERT INTO payments (booking_id, amount, kind, method, status) VALUES ($1,$2,'refund','wallet','success')`, [b.id, amount]);
    await c.query(`UPDATE bookings SET payment_status='refunded', updated_at=NOW() WHERE id=$1`, [b.id]);
    await audit(c, req.user.id, 'refund', b.id, { amount, note: note ?? '', code: b.code });
  });
  res.json({ booking: await loadBooking(b.id) });
}));

// ---------- partner payouts ----------

// GET /api/admin/payouts?status=processing|paid|failed|all
admin.get('/payouts', wrap(async (req, res) => {
  const status = req.query.status?.toString() ?? 'processing';
  const { rows } = await q(
    `SELECT w.*, u.name, u.phone, (SELECT value FROM user_data d WHERE d.user_id=u.id AND d.key='bank') AS bank
       FROM partner_withdrawals w JOIN users u ON u.id=w.attendant_id
      WHERE ($1='all' OR w.status=$1) ORDER BY w.created_at DESC LIMIT 300`,
    [status],
  );
  res.json({ payouts: rows.map((w) => ({ id: w.id, partnerId: w.attendant_id, name: w.name, phone: w.phone, amount: w.amount, method: w.method, status: w.status, reference: w.reference, at: w.created_at, paidAt: w.paid_at, bank: w.bank ?? null })) });
}));

// POST /api/admin/payouts/:id  { status: paid|failed }
admin.post('/payouts/:id', wrap(async (req, res) => {
  const { status } = z.object({ status: z.enum(['paid', 'failed']) }).parse(req.body);
  await tx(async (c) => {
    const { rows } = await c.query(
      `UPDATE partner_withdrawals SET status=$2, paid_at=CASE WHEN $2='paid' THEN NOW() ELSE NULL END
        WHERE id=$1 AND status='processing' RETURNING attendant_id, amount`,
      [req.params.id, status],
    );
    if (!rows[0]) throw new ApiError(409, 'NOT_PROCESSING', 'This payout was already handled');
    await audit(c, req.user.id, 'payout_' + status, req.params.id, { partnerId: rows[0].attendant_id, amount: rows[0].amount });
  });
  res.json({ ok: true });
}));

// POST /api/admin/partners/:id/adjustments  { kind, amount, reason }  bonus/incentive/compensation add; penalty/tds deduct
admin.post('/partners/:id/adjustments', wrap(async (req, res) => {
  const d = z.object({ kind: z.enum(['bonus', 'incentive', 'compensation', 'penalty', 'tds', 'adjustment']), amount: z.number().int().positive(), reason: z.string().min(3).max(200) }).parse(req.body);
  const { rows: att } = await q('SELECT user_id FROM attendants WHERE user_id=$1', [req.params.id]);
  if (!att[0]) throw notFound('Partner');
  const signed = ['penalty', 'tds'].includes(d.kind) ? -d.amount : d.amount;
  await tx(async (c) => {
    await c.query('INSERT INTO partner_adjustments (attendant_id, kind, amount, reason) VALUES ($1,$2,$3,$4)', [req.params.id, d.kind, signed, d.reason]);
    await audit(c, req.user.id, 'partner_adjustment', req.params.id, { kind: d.kind, amount: signed, reason: d.reason });
  });
  res.status(201).json({ ok: true });
}));

// ---------- live visit tracking ----------

// GET /api/admin/live -> every visit that is in progress, with steps, partner location and OTP records
admin.get('/live', wrap(async (_req, res) => {
  const { rows } = await q(`${ADMIN_BOOKING_SELECT} WHERE x.status IN ${ACTIVE} ORDER BY x.appointment_time LIMIT 200`);
  const out = [];
  for (const r of rows) {
    const { rows: steps } = await q('SELECT * FROM booking_steps WHERE booking_id=$1 ORDER BY position', [r.id]);
    const { rows: loc } = await q('SELECT recorded_at FROM trip_locations WHERE booking_id=$1 ORDER BY recorded_at DESC LIMIT 1', [r.id]);
    out.push({ ...adminBookingOut(r), steps: bookingOut(r, steps).steps, lastLocationAt: loc[0]?.recorded_at ?? null, handoverOtp: r.handover_otp ?? null });
  }
  res.json({ visits: out });
}));

// ---------------------------------------------------------------------------------------------
// Emergency (incidents), hospitals, users
// ---------------------------------------------------------------------------------------------

// GET /api/admin/incidents?status=open|acknowledged|resolved|all
admin.get('/incidents', wrap(async (req, res) => {
  const status = req.query.status?.toString() ?? 'open';
  const { rows } = await q(
    `SELECT i.*, p.name AS patient_name, au.name AS attendant_name, au.phone AS attendant_phone,
            fu.phone AS family_phone, fu.name AS raised_by_name, fu.role AS raised_by_role,
            b.code AS booking_code, b.attendant_lat, b.attendant_lng, hu.name AS handled_by_name
       FROM incidents i
       JOIN users fu ON fu.id=i.family_id
       LEFT JOIN bookings b ON b.id=i.booking_id
       LEFT JOIN patients p ON p.id=b.patient_id
       LEFT JOIN users au ON au.id=b.attendant_id
       LEFT JOIN users hu ON hu.id=i.handled_by
      WHERE ($1='all' OR i.status=$1) ORDER BY (i.status='open') DESC, i.created_at DESC LIMIT 300`,
    [status],
  );
  res.json({
    incidents: rows.map((r) => ({
      ...incidentOut(r),
      raisedByName: r.raised_by_name, raisedByRole: r.raised_by_role,
      bookingCode: r.booking_code ?? null, attendantPhone: r.attendant_phone ?? null,
      partnerLat: r.attendant_lat ?? null, partnerLng: r.attendant_lng ?? null,
      handledByName: r.handled_by_name ?? null, resolvedAt: r.resolved_at,
    })),
  });
}));

// POST /api/admin/incidents/:id  { status: acknowledged|resolved, note? }
admin.post('/incidents/:id', wrap(async (req, res) => {
  const { status, note } = z.object({ status: z.enum(['acknowledged', 'resolved']), note: z.string().max(500).optional() }).parse(req.body);
  const { rows } = await q(
    `UPDATE incidents SET status=$2::varchar, handled_by=$3, note=CASE WHEN $4::text IS NULL THEN note ELSE note||E'\n[Admin] '||$4 END,
            resolved_at=CASE WHEN $2::varchar='resolved' THEN NOW() ELSE resolved_at END WHERE id=$1 RETURNING *`,
    [req.params.id, status, req.user.id, note ? note : null],
  );
  if (!rows[0]) throw notFound('Incident');
  res.json({ incident: incidentOut(rows[0]) });
}));

admin.post('/hospitals', wrap(async (req, res) => {
  const h = z.object({ name: z.string(), address: z.string(), city: z.string(), lat: z.number(), lng: z.number(), partnered: z.boolean().default(false), contact: z.string().optional() }).parse(req.body);
  const { rows } = await q(`INSERT INTO hospitals (name,address,city,lat,lng,partnered,contact) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [h.name, h.address, h.city, h.lat, h.lng, h.partnered, h.contact ?? null]);
  res.status(201).json({ hospital: hospitalOut(rows[0]) });
}));

admin.get('/users', wrap(async (req, res) => {
  const role = req.query.role?.toString();
  const { rows } = await q(`SELECT * FROM users WHERE ($1::text IS NULL OR role=$1) ORDER BY created_at DESC LIMIT 500`, [role ?? null]);
  res.json({ users: rows.map(userOut) });
}));
