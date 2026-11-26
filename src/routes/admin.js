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

admin.get('/users', wrap(async (req, res) => {
  const role = req.query.role?.toString();
  const { rows } = await q(`SELECT * FROM users WHERE ($1::text IS NULL OR role=$1) ORDER BY created_at DESC LIMIT 500`, [role ?? null]);
  res.json({ users: rows.map(userOut) });
}));


// =============================================================================================
// PART 3: hospitals, services, documents, membership, service areas
// =============================================================================================

// ---------- hospitals ----------

const adminHospitalOut = (h) => ({
  id: h.id, name: h.name, address: h.address, city: h.city, lat: h.lat, lng: h.lng,
  partnered: h.partnered, contact: h.contact ?? null, active: h.active,
  bookingCount: h.booking_count ?? 0, completedCount: h.completed_count ?? 0,
});
const HOSPITAL_SELECT = `
  SELECT h.*,
         (SELECT COUNT(*) FROM bookings b WHERE b.hospital_id=h.id)::int AS booking_count,
         (SELECT COUNT(*) FROM bookings b WHERE b.hospital_id=h.id AND b.status IN ('completed','rated'))::int AS completed_count
    FROM hospitals h`;
const hospitalFields = {
  name: z.string().trim().min(2).max(120), address: z.string().trim().min(3).max(300), city: z.string().trim().min(2).max(60),
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
  partnered: z.boolean(), contact: z.string().trim().max(16).nullable(), active: z.boolean(),
};

// GET /api/admin/hospitals?q=&filter=all|active|inactive|partnered
admin.get('/hospitals', wrap(async (req, res) => {
  const search = (req.query.q ?? '').toString().trim();
  const filter = (req.query.filter ?? 'all').toString();
  const { rows } = await q(
    `${HOSPITAL_SELECT}
      WHERE ($1 = '' OR h.name ILIKE '%'||$1||'%' OR h.address ILIKE '%'||$1||'%' OR h.city ILIKE '%'||$1||'%')
        AND ($2 = 'all' OR ($2 = 'active' AND h.active) OR ($2 = 'inactive' AND NOT h.active) OR ($2 = 'partnered' AND h.partnered))
      ORDER BY h.active DESC, h.city, h.name LIMIT 500`,
    [search, filter],
  );
  const { rows: t } = await q(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active)::int AS active,
    COUNT(*) FILTER (WHERE partnered AND active)::int AS partnered, COUNT(DISTINCT city) FILTER (WHERE active)::int AS cities FROM hospitals`);
  res.json({ hospitals: rows.map(adminHospitalOut), summary: t[0] });
}));

// POST /api/admin/hospitals  { name, address, city, lat, lng, partnered?, contact? }
admin.post('/hospitals', wrap(async (req, res) => {
  const h = z.object({ ...hospitalFields, partnered: hospitalFields.partnered.default(false), contact: hospitalFields.contact.optional(), active: hospitalFields.active.default(true) }).parse(req.body);
  const { rows: dup } = await q('SELECT id FROM hospitals WHERE LOWER(name)=LOWER($1) AND LOWER(city)=LOWER($2)', [h.name, h.city]);
  if (dup[0]) throw new ApiError(409, 'EXISTS', 'A hospital with this name is already in this city');
  const row = await tx(async (c) => {
    const { rows } = await c.query(`INSERT INTO hospitals (name,address,city,lat,lng,partnered,contact,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [h.name, h.address, h.city, h.lat, h.lng, h.partnered, h.contact || null, h.active]);
    await audit(c, req.user.id, 'hospital_add', rows[0].id, { name: h.name, city: h.city });
    return rows[0];
  });
  res.status(201).json({ hospital: adminHospitalOut(row) });
}));

// PATCH /api/admin/hospitals/:id  any of { name, address, city, lat, lng, partnered, contact, active }
// Hospitals are never deleted (old bookings point to them). Set active=false to hide one from the patient app.
admin.patch('/hospitals/:id', wrap(async (req, res) => {
  const h = z.object(hospitalFields).partial().parse(req.body);
  const row = await tx(async (c) => {
    const { rows } = await c.query(
      `UPDATE hospitals SET name=COALESCE($2,name), address=COALESCE($3,address), city=COALESCE($4,city), lat=COALESCE($5,lat), lng=COALESCE($6,lng),
              partnered=COALESCE($7,partnered), contact=CASE WHEN $8::boolean THEN $9 ELSE contact END, active=COALESCE($10,active)
        WHERE id=$1 RETURNING *`,
      [req.params.id, h.name ?? null, h.address ?? null, h.city ?? null, h.lat ?? null, h.lng ?? null, h.partnered ?? null,
       h.contact !== undefined, h.contact || null, h.active ?? null],
    );
    if (!rows[0]) throw notFound('Hospital');
    await audit(c, req.user.id, 'hospital_edit', req.params.id, h);
    return rows[0];
  });
  res.json({ hospital: adminHospitalOut(row) });
}));

// ---------- services ----------

const SERVICE_INFO = {
  hospitalCompanion: ['Full Hospital Visit', 'Pickup from home, help at every step in the hospital, and drop back home.'],
  pickupDrop: ['Pickup & Drop Only', 'Safe travel from home to the hospital and back.'],
  hospitalWait: ['Hospital Assistance Only', 'A partner stays with the patient inside the hospital.'],
};
const serviceSettings = async () => {
  const { rows } = await q(`SELECT value FROM app_settings WHERE key='services'`);
  return rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
};

// GET /api/admin/services -> the three services with price, on/off switch and booking numbers
admin.get('/services', wrap(async (_req, res) => {
  const set = await serviceSettings();
  const { rows } = await q(`
    SELECT b.service_type,
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE b.status IN ('completed','rated'))::int AS completed,
           COUNT(*) FILTER (WHERE b.status IN ('cancelled','noShow'))::int AS cancelled,
           COALESCE(SUM((SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.booking_id=b.id AND p.status='success' AND p.kind IN ('advance','balance'))),0)::int AS collected
      FROM bookings b GROUP BY b.service_type`);
  const services = Object.keys(SERVICE_INFO).map((key) => {
    const r = rows.find((x) => x.service_type === key) ?? {};
    const price = env.PRICES[key];
    return {
      key, name: SERVICE_INFO[key][0], description: SERVICE_INFO[key][1], price,
      advance: Math.round(price * env.ADVANCE_RATIO), partnerEarning: Math.round(price * env.ATTENDANT_SHARE),
      enabled: set[key]?.enabled !== false,
      total: r.total ?? 0, completed: r.completed ?? 0, cancelled: r.cancelled ?? 0, collected: r.collected ?? 0,
    };
  });
  res.json({ services, advancePercent: Math.round(env.ADVANCE_RATIO * 100), partnerSharePercent: Math.round(env.ATTENDANT_SHARE * 100) });
}));

// POST /api/admin/services/:key  { enabled }  -> switched-off services cannot be booked
admin.post('/services/:key', wrap(async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  if (!SERVICE_INFO[req.params.key]) throw notFound('Service');
  await tx(async (c) => {
    const { rows } = await c.query(`SELECT value FROM app_settings WHERE key='services' FOR UPDATE`);
    const v = rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
    v[req.params.key] = { ...(v[req.params.key] ?? {}), enabled };
    if (!Object.keys(SERVICE_INFO).some((k) => v[k]?.enabled !== false)) throw new ApiError(400, 'LAST_SERVICE', 'At least one service must stay switched on');
    await c.query(`INSERT INTO app_settings (key, value, updated_at) VALUES ('services',$1,NOW())
                   ON CONFLICT (key) DO UPDATE SET value=$1, updated_at=NOW()`, [JSON.stringify(v)]);
    await audit(c, req.user.id, enabled ? 'service_on' : 'service_off', req.params.key, {});
  });
  res.json({ ok: true, enabled });
}));

// ---------- documents ----------

const DOC_CATEGORIES = ['appointment', 'prescription', 'lab', 'scan', 'billing', 'hospital', 'other'];

// GET /api/admin/documents?category=&q=
admin.get('/documents', wrap(async (req, res) => {
  const category = DOC_CATEGORIES.includes(req.query.category?.toString()) ? req.query.category.toString() : null;
  const search = (req.query.q ?? '').toString().trim();
  const { rows } = await q(
    `SELECT d.*, u.name AS family_name, u.phone AS family_phone, p.name AS patient_name, b.code AS booking_code
       FROM documents d JOIN users u ON u.id=d.family_id
       LEFT JOIN patients p ON p.id=d.patient_id LEFT JOIN bookings b ON b.id=d.booking_id
      WHERE ($1::text IS NULL OR d.category=$1)
        AND ($2 = '' OR d.title ILIKE '%'||$2||'%' OR d.subtype ILIKE '%'||$2||'%' OR u.name ILIKE '%'||$2||'%' OR u.phone ILIKE '%'||$2||'%'
             OR COALESCE(p.name,'') ILIKE '%'||$2||'%' OR COALESCE(b.code,'') ILIKE '%'||$2||'%')
      ORDER BY d.created_at DESC LIMIT 300`,
    [category, search],
  );
  const { rows: counts } = await q('SELECT category, COUNT(*)::int AS count FROM documents GROUP BY category');
  res.json({
    documents: rows.map((d) => ({
      id: d.id, title: d.title, category: d.category, subtype: d.subtype, url: d.url, createdAt: d.created_at,
      familyUid: d.family_id, familyName: d.family_name, familyPhone: d.family_phone,
      patientName: d.patient_name ?? null, bookingId: d.booking_id ?? null, bookingCode: d.booking_code ?? null,
    })),
    counts: Object.fromEntries(counts.map((c) => [c.category, c.count])),
    total: counts.reduce((a, c) => a + c.count, 0),
  });
}));

// DELETE /api/admin/documents/:id  { reason }  -> removes it from the customer's app as well
admin.delete('/documents/:id', wrap(async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
  await tx(async (c) => {
    const { rows } = await c.query('DELETE FROM documents WHERE id=$1 RETURNING family_id, title, category', [req.params.id]);
    if (!rows[0]) throw notFound('Document');
    await audit(c, req.user.id, 'document_delete', req.params.id, { reason, title: rows[0].title, category: rows[0].category, familyId: rows[0].family_id });
  });
  res.json({ ok: true });
}));

// ---------- membership ----------

// Membership lives in user_data (key "membership") in the same shape the patient app uses:
// { plan: ''|monthly|yearly, price, start, expiry, history: [{ plan, amount, via, date }] }
const PLANS = { monthly: { label: 'Monthly', price: 199, days: 30, discount: 10 }, yearly: { label: 'Yearly', price: 1999, days: 365, discount: 15 } };
const membershipOf = (value) => {
  const v = value && typeof value === 'object' ? value : {};
  const expiry = v.expiry ? new Date(v.expiry) : null;
  const validExpiry = expiry && !Number.isNaN(expiry.getTime()) ? expiry : null;
  const plan = typeof v.plan === 'string' ? v.plan : '';
  const history = Array.isArray(v.history) ? v.history : [];
  return {
    plan, price: Number(v.price) || 0, start: v.start ?? null, expiry: validExpiry ? validExpiry.toISOString() : null, history,
    active: plan !== '' && validExpiry !== null && validExpiry.getTime() > Date.now(),
    paid: history.reduce((a, h) => a + (h.via === 'cancelled' || h.via === 'admin' ? 0 : Number(h.amount) || 0), 0),
  };
};

// GET /api/admin/memberships?filter=all|active|expired&q=
admin.get('/memberships', wrap(async (req, res) => {
  const search = (req.query.q ?? '').toString().trim();
  const filter = (req.query.filter ?? 'all').toString();
  const { rows } = await q(
    `SELECT u.id, u.name, u.phone, d.value, d.updated_at FROM user_data d JOIN users u ON u.id=d.user_id
      WHERE d.key='membership' AND u.role='family' AND ($1 = '' OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%')
      ORDER BY d.updated_at DESC LIMIT 1000`,
    [search],
  );
  const all = rows.map((r) => ({ uid: r.id, name: r.name, phone: r.phone, updatedAt: r.updated_at, ...membershipOf(r.value) }))
    .filter((m) => m.plan !== '' || m.history.length);
  const summary = {
    activeMonthly: all.filter((m) => m.active && m.plan === 'monthly').length,
    activeYearly: all.filter((m) => m.active && m.plan === 'yearly').length,
    expired: all.filter((m) => !m.active).length,
    collected: all.reduce((a, m) => a + m.paid, 0),
    expiringSoon: all.filter((m) => m.active && new Date(m.expiry).getTime() - Date.now() < 7 * 864e5).length,
  };
  const members = all.filter((m) => filter === 'all' || (filter === 'active' ? m.active : !m.active))
    .map((m) => ({ ...m, history: undefined, lastPurchase: m.history[0] ?? null }));
  res.json({ members, summary, plans: PLANS });
}));

// POST /api/admin/users/:id/membership  { action: 'grant', plan, reason } | { action: 'extend', days, reason } | { action: 'cancel', reason }
admin.post('/users/:id/membership', wrap(async (req, res) => {
  const d = z.discriminatedUnion('action', [
    z.object({ action: z.literal('grant'), plan: z.enum(['monthly', 'yearly']), reason: z.string().trim().min(3).max(200) }),
    z.object({ action: z.literal('extend'), days: z.number().int().min(1).max(365), reason: z.string().trim().min(3).max(200) }),
    z.object({ action: z.literal('cancel'), reason: z.string().trim().min(3).max(200) }),
  ]).parse(req.body);
  const { rows: u } = await q(`SELECT id FROM users WHERE id=$1 AND role='family'`, [req.params.id]);
  if (!u[0]) throw notFound('Account');
  const out = await tx(async (c) => {
    const { rows } = await c.query(`SELECT value FROM user_data WHERE user_id=$1 AND key='membership' FOR UPDATE`, [req.params.id]);
    const cur = membershipOf(rows[0]?.value);
    const now = new Date();
    const m = { plan: cur.plan, price: cur.price, start: cur.start, expiry: cur.expiry, history: cur.history };
    if (d.action === 'grant') {
      const base = cur.active && cur.plan === d.plan ? new Date(cur.expiry) : now;
      m.plan = d.plan; m.price = PLANS[d.plan].price;
      m.start = cur.active ? cur.start : now.toISOString();
      m.expiry = new Date(base.getTime() + PLANS[d.plan].days * 864e5).toISOString();
      m.history.unshift({ plan: d.plan, amount: 0, via: 'admin', date: now.toISOString(), note: d.reason });
    } else if (d.action === 'extend') {
      if (!cur.active) throw new ApiError(400, 'NOT_ACTIVE', 'This customer has no active membership. Give a plan instead.');
      m.expiry = new Date(new Date(cur.expiry).getTime() + d.days * 864e5).toISOString();
      m.history.unshift({ plan: cur.plan, amount: 0, via: 'admin', date: now.toISOString(), note: `Extended ${d.days} day(s): ${d.reason}` });
    } else {
      if (!cur.active) throw new ApiError(400, 'NOT_ACTIVE', 'This customer has no active membership');
      m.history.unshift({ plan: cur.plan, amount: 0, via: 'cancelled', date: now.toISOString(), note: `By admin: ${d.reason}` });
      m.plan = ''; m.expiry = null;
    }
    await c.query(`INSERT INTO user_data (user_id, key, value, updated_at) VALUES ($1,'membership',$2,NOW())
                   ON CONFLICT (user_id, key) DO UPDATE SET value=$2, updated_at=NOW()`, [req.params.id, JSON.stringify(m)]);
    await audit(c, req.user.id, 'membership_' + d.action, req.params.id, d);
    return membershipOf(m);
  });
  res.json({ membership: out });
}));

// ---------- service areas ----------

const areaOut = (a) => ({ id: a.id, city: a.city, area: a.area, pincodes: a.pincodes, active: a.active, createdAt: a.created_at });
const pinList = z.string().trim().max(400).transform((s) => s.split(/[\s,]+/).filter(Boolean))
  .refine((l) => l.every((p) => /^\d{6}$/.test(p)), 'Each PIN code must be 6 digits').transform((l) => [...new Set(l)].join(', '));

// GET /api/admin/areas -> the list, plus where bookings actually come from
admin.get('/areas', wrap(async (_req, res) => {
  const { rows } = await q('SELECT * FROM service_areas ORDER BY active DESC, city, area');
  const { rows: demand } = await q(`
    SELECT h.city, COUNT(b.id)::int AS bookings, COUNT(b.id) FILTER (WHERE b.status IN ('completed','rated'))::int AS completed,
           (SELECT COUNT(*) FROM hospitals h2 WHERE h2.city=h.city AND h2.active)::int AS hospitals
      FROM hospitals h LEFT JOIN bookings b ON b.hospital_id=h.id
     GROUP BY h.city ORDER BY bookings DESC, h.city`);
  res.json({ areas: rows.map(areaOut), demand });
}));

// POST /api/admin/areas  { city, area, pincodes }
admin.post('/areas', wrap(async (req, res) => {
  const a = z.object({ city: z.string().trim().min(2).max(60), area: z.string().trim().min(2).max(80), pincodes: pinList.default('') }).parse(req.body);
  const { rows: dup } = await q('SELECT id FROM service_areas WHERE LOWER(city)=LOWER($1) AND LOWER(area)=LOWER($2)', [a.city, a.area]);
  if (dup[0]) throw new ApiError(409, 'EXISTS', 'This area is already in the list');
  const row = await tx(async (c) => {
    const { rows } = await c.query('INSERT INTO service_areas (city, area, pincodes) VALUES ($1,$2,$3) RETURNING *', [a.city, a.area, a.pincodes]);
    await audit(c, req.user.id, 'area_add', rows[0].id, a);
    return rows[0];
  });
  res.status(201).json({ area: areaOut(row) });
}));

// PATCH /api/admin/areas/:id  any of { city, area, pincodes, active }
admin.patch('/areas/:id', wrap(async (req, res) => {
  const a = z.object({ city: z.string().trim().min(2).max(60), area: z.string().trim().min(2).max(80), pincodes: pinList, active: z.boolean() }).partial().parse(req.body);
  const row = await tx(async (c) => {
    const { rows } = await c.query(
      `UPDATE service_areas SET city=COALESCE($2,city), area=COALESCE($3,area), pincodes=COALESCE($4,pincodes), active=COALESCE($5,active) WHERE id=$1 RETURNING *`,
      [req.params.id, a.city ?? null, a.area ?? null, a.pincodes ?? null, a.active ?? null],
    );
    if (!rows[0]) throw notFound('Area');
    await audit(c, req.user.id, 'area_edit', req.params.id, a);
    return rows[0];
  });
  res.json({ area: areaOut(row) });
}));

// DELETE /api/admin/areas/:id
admin.delete('/areas/:id', wrap(async (req, res) => {
  await tx(async (c) => {
    const { rows } = await c.query('DELETE FROM service_areas WHERE id=$1 RETURNING city, area', [req.params.id]);
    if (!rows[0]) throw notFound('Area');
    await audit(c, req.user.id, 'area_delete', req.params.id, rows[0]);
  });
  res.json({ ok: true });
}));
