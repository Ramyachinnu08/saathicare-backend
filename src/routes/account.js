import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { q } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap } from '../lib/errors.js';
import { revokeAll } from '../lib/tokens.js';
import { userOut } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';

// The OTP is never sent back in the reply on a live server. On a developer's own computer it is, to make testing easy.
const devCode = (code) => (env.NODE_ENV !== 'production' && env.OTP_MODE === 'fixed' ? { devCode: code } : {});

export const account = Router();
account.use(requireAuth);

const phoneSchema = z.string().regex(/^\+91\d{10}$/, 'Phone must be +91XXXXXXXXXX');

const SERVER_ONLY_KEYS = ['wallet', 'membership'];

// ---------- generic per-user JSON store (profile extras, expenses, reminders, wallet, ...) ----------
// GET /api/account/data/:key   -> { value }
account.get('/data/:key', wrap(async (req, res) => {
  const { rows } = await q('SELECT value FROM user_data WHERE user_id=$1 AND key=$2', [req.user.id, req.params.key]);
  res.json({ value: rows[0]?.value ?? null });
}));

// POST /api/account/data/:key  { value }  -> upsert
account.post('/data/:key', wrap(async (req, res) => {
  // Money is changed only by the server (see routes/wallet.js). An app may read these two but never write them.
  if (req.user.role === 'family' && SERVER_ONLY_KEYS.includes(req.params.key)) {
    throw new ApiError(403, 'UPDATE_APP', 'Please update the SathiCare app to the latest version to use the wallet and membership.');
  }
  if (!/^[\w.:-]{1,40}$/.test(req.params.key)) throw new ApiError(400, 'BAD_KEY', 'Invalid key');
  const value = req.body?.value ?? null;
  await q(
    `INSERT INTO user_data (user_id, key, value, updated_at) VALUES ($1,$2,$3,NOW())
     ON CONFLICT (user_id, key) DO UPDATE SET value=$3, updated_at=NOW()`,
    [req.user.id, req.params.key, JSON.stringify(value)],
  );
  res.json({ ok: true });
}));

// ---------- account management ----------
// POST /api/account/change-password { currentPassword, newPassword }
account.post('/change-password', wrap(async (req, res) => {
  const { currentPassword, newPassword } = z.object({ currentPassword: z.string(), newPassword: z.string().min(6).max(72) }).parse(req.body);
  const { rows } = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  const hash = rows[0]?.password_hash;
  if (hash && !(await bcrypt.compare(currentPassword, hash))) throw new ApiError(400, 'BAD_PASSWORD', 'Current password is incorrect');
  await q('UPDATE users SET password_hash=$2 WHERE id=$1', [req.user.id, await bcrypt.hash(newPassword, 10)]);
  res.json({ ok: true });
}));

// PATCH /api/account/email { email }
account.patch('/email', wrap(async (req, res) => {
  const { email } = z.object({ email: z.string().email().nullable() }).parse(req.body);
  const { rows } = await q('UPDATE users SET email=$2 WHERE id=$1 RETURNING *', [req.user.id, email]);
  res.json({ user: userOut(rows[0]) });
}));

// POST /api/account/change-phone/request { phone }  -> OTP to the new number
account.post('/change-phone/request', wrap(async (req, res) => {
  const { phone } = z.object({ phone: phoneSchema }).parse(req.body);
  const { rows } = await q('SELECT id FROM users WHERE phone=$1 AND id<>$2', [phone, req.user.id]);
  if (rows[0]) throw new ApiError(409, 'EXISTS', 'This mobile number is already used by another account');
  const code = env.OTP_MODE === 'fixed' ? env.OTP_FIXED_CODE : String(Math.floor(100000 + Math.random() * 900000));
  await q(`INSERT INTO otp_codes (phone, code, expires_at) VALUES ($1,$2,NOW() + INTERVAL '10 minutes')`, [phone, code]);
  res.json({ ok: true, ...devCode(code) });
}));

// POST /api/account/change-phone/verify { phone, code }
account.post('/change-phone/verify', wrap(async (req, res) => {
  const { phone, code } = z.object({ phone: phoneSchema, code: z.string().length(6) }).parse(req.body);
  const { rows } = await q(
    `SELECT id FROM otp_codes WHERE phone=$1 AND code=$2 AND used=FALSE AND expires_at > NOW() ORDER BY created_at DESC LIMIT 1`,
    [phone, code],
  );
  if (!rows[0]) throw new ApiError(400, 'OTP_INVALID', 'Invalid or expired OTP');
  await q('UPDATE otp_codes SET used=TRUE WHERE id=$1', [rows[0].id]);
  const { rows: users } = await q('UPDATE users SET phone=$2, phone_verified=TRUE WHERE id=$1 RETURNING *', [req.user.id, phone]);
  res.json({ user: userOut(users[0]) });
}));

// DELETE /api/account  -> soft delete (keeps booking history consistent)
account.delete('/', wrap(async (req, res) => {
  await q(
    `UPDATE users SET name='Deleted User', phone=CONCAT('del_', id::text), email=NULL, password_hash=NULL, fcm_token=NULL WHERE id=$1`,
    [req.user.id],
  );
  await q('DELETE FROM user_data WHERE user_id=$1', [req.user.id]);
  await revokeAll(req.user.id);
  res.json({ ok: true });
}));
