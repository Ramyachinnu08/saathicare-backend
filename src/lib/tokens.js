import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { env } from '../config.js';
import { q } from '../db/pool.js';

export function signAccess(user) {
  return jwt.sign({ sub: user.id, role: user.role, phone: user.phone }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_TTL,
  });
}

const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');

export async function issueRefresh(userId) {
  const raw = crypto.randomBytes(48).toString('base64url');
  const expires = new Date(Date.now() + env.JWT_REFRESH_TTL_DAYS * 86400e3);
  await q('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1,$2,$3)', [
    userId, hash(raw), expires,
  ]);
  return raw;
}

export async function rotateRefresh(raw) {
  const { rows } = await q(
    `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked, u.role, u.phone
       FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
      WHERE rt.token_hash = $1`,
    [hash(raw)],
  );
  const r = rows[0];
  if (!r || r.revoked || new Date(r.expires_at) < new Date()) return null;
  await q('UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1', [r.id]);
  const next = await issueRefresh(r.user_id);
  return { user: { id: r.user_id, role: r.role, phone: r.phone }, refresh: next };
}

export async function revokeAll(userId) {
  await q('UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1', [userId]);
}