import { Router } from 'express';
import multer from 'multer';
import { mkdirSync } from 'node:fs';
import { extname } from 'node:path';
import crypto from 'node:crypto';
import { env } from '../config.js';
import { requireAuth } from '../middleware/auth.js';
import { ApiError } from '../lib/errors.js';

mkdirSync(env.UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: env.UPLOAD_DIR,
  filename: (_req, file, cb) => {
    const ext = (extname(file.originalname) || '.jpg').toLowerCase();
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(file.mimetype);
    cb(ok ? null : new ApiError(400, 'BAD_FILE', 'Only JPG/PNG/WEBP/PDF allowed'), ok);
  },
});

export const uploads = Router();

// POST /api/upload  (multipart: file)  -> { url }
uploads.post('/', requireAuth, upload.single('file'), (req, res) => {
  if (!req.file) throw new ApiError(400, 'NO_FILE', 'file is required');
  res.status(201).json({ url: `${env.PUBLIC_BASE_URL}/files/${req.file.filename}` });
});