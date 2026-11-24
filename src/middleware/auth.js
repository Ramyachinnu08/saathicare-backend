import jwt from 'jsonwebtoken';
import { env } from '../config.js';
import { ApiError } from '../lib/errors.js';

export function requireAuth(req, _res, next) {
  const h = req.headers.authorization ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new ApiError(401, 'UNAUTHENTICATED', 'Missing token'));
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET);
    req.user = { id: p.sub, role: p.role, phone: p.phone };
    next();
  } catch {
    next(new ApiError(401, 'TOKEN_INVALID', 'Invalid or expired token'));
  }
}

export const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return next(new ApiError(403, 'FORBIDDEN', 'Not allowed'));
  }
  next();
};