import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { q } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap } from '../lib/errors.js';
import { signAccess, issueRefresh, rotateRefresh, revokeAll } from '../lib/tokens.js';
import { userOut } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';

// The OTP is never sent back in the reply on a live server. On a developer's own computer it is, to make testing easy.
const devCode = (code) => (env.NODE_ENV !== 'production' && env.OTP_MODE === 'fixed' ? { devCode: code } : {});

export const auth = Router();
const phoneSchema = z.string().regex(/^\+91\d{10}$/, 'Phone must be +91XXXXXXXXXX');

async function createOtp(phone) {
  const code = env.OTP_MODE === 'fixed' ? env.OTP_FIXED_CODE : String(Math.floor(100000 + Math.random() * 900000));
  await q(`INSERT INTO otp_codes (phone, code, expires_at) VALUES ($1,$2,NOW() + INTERVAL '10 minutes')`, [phone, code]);
  return code;
}
async function consumeOtp(phone, code) {
  const { rows } = await q(`SELECT id FROM otp_codes WHERE phone=$1 AND code=$2 AND used=FALSE AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1`, [phone, code]);
  if (!rows[0]) throw new ApiError(400, 'OTP_INVALID', 'Invalid or expired OTP');
  await q('UPDATE otp_codes SET used=TRUE WHERE id=$1', [rows[0].id]);
}
async function tokensFor(user) {
  return { accessToken: signAccess(user), refreshToken: await issueRefresh(user.id), user: userOut(user) };
}
async function ensureAttendantRow(userId) {
  await q(`INSERT INTO attendants (user_id, status) VALUES ($1,'offline') ON CONFLICT (user_id) DO NOTHING`, [userId]);
}

// POST /api/auth/register  { name, phone, email?, password, accountType }  accountType: patient | family_member | partner
auth.post('/register', wrap(async (req, res) => {
  const d = z.object({
    name: z.string().min(2).max(100), phone: phoneSchema, email: z.string().email().optional().nullable(),
    password: z.string().min(6).max(72), accountType: z.enum(['patient', 'family_member', 'partner']).default('family_member'),
  }).parse(req.body);
  const { rows: existing } = await q('SELECT id, phone_verified FROM users WHERE phone=$1', [d.phone]);
  if (existing[0]?.phone_verified) throw new ApiError(409, 'EXISTS', 'Mobile number already registered. Please login.');
  const role = d.accountType === 'partner' ? 'attendant' : 'family';
  const hash = await bcrypt.hash(d.password, 10);
  const { rows } = await q(
    `INSERT INTO users (phone, name, email, password_hash, account_type, role) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (phone) DO UPDATE SET name=$2, email=$3, password_hash=$4, account_type=$5, role=$6 RETURNING id`,
    [d.phone, d.name, d.email ?? null, hash, d.accountType, role],
  );
  if (role === 'attendant') await ensureAttendantRow(rows[0].id);
  const code = await createOtp(d.phone);
  res.status(201).json({ ok: true, ...devCode(code) });
}));

// POST /api/auth/send-otp { phone }
auth.post('/send-otp', wrap(async (req, res) => {
  const { phone } = z.object({ phone: phoneSchema }).parse(req.body);
  const code = await createOtp(phone);
  res.json({ ok: true, ...devCode(code) });
}));

// POST /api/auth/verify-otp { phone, code, name?, partner? }
auth.post('/verify-otp', wrap(async (req, res) => {
  const { phone, code, name, partner } = z.object({
    phone: phoneSchema, code: z.string().length(6), name: z.string().min(1).max(100).optional(), partner: z.boolean().optional(),
  }).parse(req.body);
  await consumeOtp(phone, code);
  const { rows: ex } = await q('SELECT * FROM users WHERE phone=$1', [phone]);
  if (ex[0]?.blocked) throw new ApiError(403, 'BLOCKED', 'This account is blocked. Please contact SathiCare support.');
  if (partner && ex[0] && ex[0].role === 'family' && ex[0].phone_verified) {
    throw new ApiError(403, 'WRONG_APP', 'This number is a family account. Please use the SathiCare app.');
  }
  if (!partner && ex[0] && ex[0].role === 'attendant') {
    throw new ApiError(403, 'WRONG_APP', 'This number is a partner account. Please use SathiCare Partner app.');
  }
  const role = partner ? 'attendant' : 'family';
  const { rows } = await q(
    `INSERT INTO users (phone, name, phone_verified, role, account_type) VALUES ($1, $2, TRUE, $4, $5)
     ON CONFLICT (phone) DO UPDATE SET name = COALESCE($3, users.name), phone_verified = TRUE RETURNING *`,
    [phone, name ?? 'User', name ?? null, role, partner ? 'partner' : 'family_member'],
  );
  if (rows[0].role === 'attendant') await ensureAttendantRow(rows[0].id);
  res.json(await tokensFor(rows[0]));
}));

// POST /api/auth/login { phone, password }
auth.post('/login', wrap(async (req, res) => {
  const { phone, password } = z.object({ phone: phoneSchema, password: z.string().min(1) }).parse(req.body);
  const { rows } = await q('SELECT * FROM users WHERE phone=$1', [phone]);
  const u = rows[0];
  if (!u) throw new ApiError(404, 'NOT_FOUND', 'Mobile number not registered');
  if (u.blocked) throw new ApiError(403, 'BLOCKED', 'This account is blocked. Please contact SathiCare support.');
  if (!u.password_hash) throw new ApiError(400, 'NO_PASSWORD', 'No password set. Use "Login with OTP" or reset your password.');
  if (!(await bcrypt.compare(password, u.password_hash))) throw new ApiError(401, 'BAD_CREDENTIALS', 'Incorrect password');
  if (!u.phone_verified) { await createOtp(phone); throw new ApiError(403, 'NOT_VERIFIED', 'Mobile not verified. OTP sent - please verify.'); }
  res.json(await tokensFor(u));
}));

auth.post('/forgot-password', wrap(async (req, res) => {
  const { phone } = z.object({ phone: phoneSchema }).parse(req.body);
  const { rows } = await q('SELECT id FROM users WHERE phone=$1', [phone]);
  if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Mobile number not registered');
  const code = await createOtp(phone);
  res.json({ ok: true, ...devCode(code) });
}));

auth.post('/reset-password', wrap(async (req, res) => {
  const { phone, code, password } = z.object({ phone: phoneSchema, code: z.string().length(6), password: z.string().min(6).max(72) }).parse(req.body);
  await consumeOtp(phone, code);
  const hash = await bcrypt.hash(password, 10);
  const { rowCount } = await q('UPDATE users SET password_hash=$2, phone_verified=TRUE WHERE phone=$1', [phone, hash]);
  if (!rowCount) throw new ApiError(404, 'NOT_FOUND', 'User not found');
  await q('UPDATE refresh_tokens SET revoked=TRUE WHERE user_id=(SELECT id FROM users WHERE phone=$1)', [phone]);
  res.json({ ok: true });
}));

auth.post('/refresh', wrap(async (req, res) => {
  const { refreshToken } = z.object({ refreshToken: z.string() }).parse(req.body);
  const r = await rotateRefresh(refreshToken);
  if (!r) throw new ApiError(401, 'REFRESH_INVALID', 'Refresh token invalid');
  res.json({ accessToken: signAccess(r.user), refreshToken: r.refresh });
}));

auth.post('/logout', requireAuth, wrap(async (req, res) => { await revokeAll(req.user.id); res.json({ ok: true }); }));

auth.get('/me', requireAuth, wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM users WHERE id=$1', [req.user.id]);
  if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'User not found');
  res.json({ user: userOut(rows[0]) });
}));

auth.patch('/me', requireAuth, wrap(async (req, res) => {
  const { name, fcmToken } = z.object({ name: z.string().min(1).max(100).optional(), fcmToken: z.string().optional() }).parse(req.body);
  const { rows } = await q('UPDATE users SET name=COALESCE($2,name), fcm_token=COALESCE($3,fcm_token) WHERE id=$1 RETURNING *', [req.user.id, name ?? null, fcmToken ?? null]);
  res.json({ user: userOut(rows[0]) });
}));

auth.post('/kyc', requireAuth, wrap(async (req, res) => {
  const { referenceId } = z.object({ referenceId: z.string().min(3) }).parse(req.body);
  const { rows } = await q('UPDATE users SET aadhaar_verified=TRUE, kyc_reference=$2 WHERE id=$1 RETURNING *', [req.user.id, referenceId]);
  res.json({ user: userOut(rows[0]) });
}));
