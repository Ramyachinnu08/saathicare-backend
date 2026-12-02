import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db/pool.js';
import { wrap, notFound } from '../lib/errors.js';
import { patientOut } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';

export const patients = Router();
patients.use(requireAuth);

const schema = z.object({
  name: z.string().min(1).max(100),
  age: z.number().int().min(0).max(120),
  gender: z.string().min(1).max(10),
  condition: z.string().max(500).default(''),
  mobility: z.enum(['walk', 'walking_assist', 'wheelchair', 'stretcher']).default('walk'),
  allergies: z.string().max(500).default(''),
  emergencyContact: z.string().min(10).max(16),
  photoUrl: z.string().url().optional().nullable(),
  // the patient's own mobile number (optional), notes for the partner, and the language the patient speaks
  phone: z.string().trim().max(16).default(''),
  notes: z.string().trim().max(1000).default(''),
  language: z.string().trim().max(30).default('Telugu'),
});

patients.get('/', wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM patients WHERE family_id=$1 ORDER BY created_at', [req.user.id]);
  res.json({ patients: rows.map(patientOut) });
}));

patients.post('/', wrap(async (req, res) => {
  const p = schema.parse(req.body);
  const { rows } = await q(
    `INSERT INTO patients (family_id,name,age,gender,condition,mobility,allergies,emergency_contact,photo_url,phone,notes,language)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [req.user.id, p.name, p.age, p.gender, p.condition, p.mobility, p.allergies, p.emergencyContact, p.photoUrl ?? null,
     p.phone, p.notes, p.language || 'Telugu'],
  );
  res.status(201).json({ patient: patientOut(rows[0]) });
}));

patients.put('/:id', wrap(async (req, res) => {
  const p = schema.partial().parse(req.body);
  const { rows } = await q(
    `UPDATE patients SET
       name=COALESCE($3,name), age=COALESCE($4,age), gender=COALESCE($5,gender),
       condition=COALESCE($6,condition), mobility=COALESCE($7,mobility), allergies=COALESCE($8,allergies),
       emergency_contact=COALESCE($9,emergency_contact), photo_url=COALESCE($10,photo_url),
       phone=COALESCE($11,phone), notes=COALESCE($12,notes), language=COALESCE($13,language)
     WHERE id=$1 AND family_id=$2 RETURNING *`,
    [req.params.id, req.user.id, p.name, p.age, p.gender, p.condition, p.mobility, p.allergies, p.emergencyContact, p.photoUrl,
     p.phone, p.notes, p.language || undefined],
  );
  if (!rows[0]) throw notFound('Patient');
  res.json({ patient: patientOut(rows[0]) });
}));

patients.delete('/:id', wrap(async (req, res) => {
  const { rowCount } = await q('DELETE FROM patients WHERE id=$1 AND family_id=$2', [req.params.id, req.user.id]);
  if (!rowCount) throw notFound('Patient');
  res.json({ ok: true });
}));
