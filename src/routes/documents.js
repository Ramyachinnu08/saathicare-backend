import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db/pool.js';
import { wrap, notFound } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';

export const documents = Router();
documents.use(requireAuth);

const out = (d) => ({
  id: d.id,
  familyUid: d.family_id,
  patientId: d.patient_id,
  bookingId: d.booking_id,
  category: d.category,
  subtype: d.subtype,
  title: d.title,
  url: d.url,
  createdAt: d.created_at,
});

// GET /api/documents?bookingId=&category=
documents.get('/', wrap(async (req, res) => {
  const bookingId = req.query.bookingId?.toString() || null;
  const category = req.query.category?.toString() || null;
  const { rows } = await q(
    `SELECT * FROM documents
      WHERE family_id=$1
        AND ($2::uuid IS NULL OR booking_id=$2)
        AND ($3::text IS NULL OR category=$3)
      ORDER BY created_at DESC`,
    [req.user.id, bookingId, category],
  );
  res.json({ documents: rows.map(out) });
}));

// POST /api/documents  { title, category, subtype, url, bookingId?, patientId? }
documents.post('/', wrap(async (req, res) => {
  const d = z.object({
    title: z.string().min(1).max(120),
    category: z.enum(['appointment', 'prescription', 'lab', 'scan', 'billing', 'hospital', 'other']),
    subtype: z.string().max(80).default(''),
    url: z.string().url(),
    bookingId: z.string().uuid().optional().nullable(),
    patientId: z.string().uuid().optional().nullable(),
  }).parse(req.body);
  const { rows } = await q(
    `INSERT INTO documents (family_id, patient_id, booking_id, category, subtype, title, url)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [req.user.id, d.patientId ?? null, d.bookingId ?? null, d.category, d.subtype, d.title, d.url],
  );
  res.status(201).json({ document: out(rows[0]) });
}));

// DELETE /api/documents/:id
documents.delete('/:id', wrap(async (req, res) => {
  const { rowCount } = await q('DELETE FROM documents WHERE id=$1 AND family_id=$2', [req.params.id, req.user.id]);
  if (!rowCount) throw notFound('Document');
  res.json({ ok: true });
}));