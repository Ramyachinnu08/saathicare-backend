import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db/pool.js';
import { env } from '../config.js';
import { wrap, notFound } from '../lib/errors.js';
import { incidentOut } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';
import { supportContacts } from './config.js';

export const incidents = Router();
incidents.use(requireAuth);

// GET /api/incidents/contacts?bookingId=  -> numbers the Emergency screen shows
incidents.get('/contacts', wrap(async (req, res) => {
  const bookingId = req.query.bookingId?.toString();
  let companion = null, family = null;
  if (bookingId) {
    const { rows } = await q(
      `SELECT b.attendant_id, au.name AS attendant_name, au.phone AS attendant_phone,
              p.name AS patient_name, p.emergency_contact
         FROM bookings b JOIN patients p ON p.id=b.patient_id
         LEFT JOIN users au ON au.id=b.attendant_id
        WHERE b.id=$1 AND b.family_id=$2`,
      [bookingId, req.user.id],
    );
    if (rows[0]) {
      if (rows[0].attendant_id) companion = { name: rows[0].attendant_name, phone: rows[0].attendant_phone };
      family = { label: `Emergency contact of ${rows[0].patient_name}`, phone: rows[0].emergency_contact };
    }
  }
  if (!family) {
    const { rows } = await q('SELECT name, emergency_contact FROM patients WHERE family_id=$1 ORDER BY created_at LIMIT 1', [req.user.id]);
    if (rows[0]) family = { label: `Emergency contact of ${rows[0].name}`, phone: rows[0].emergency_contact };
  }
  res.json({ support: (await supportContacts()).phone, ambulance: '108', companion, family });
}));

// POST /api/incidents  { bookingId?, type, note?, lat?, lng? }
incidents.post('/', wrap(async (req, res) => {
  const d = z.object({
    bookingId: z.string().uuid().optional().nullable(),
    type: z.enum(['support', 'companion', 'family', 'ambulance', 'sos']),
    note: z.string().max(500).optional().default(''),
    lat: z.number().optional().nullable(),
    lng: z.number().optional().nullable(),
  }).parse(req.body);
  const { rows } = await q(
    `INSERT INTO incidents (booking_id,family_id,type,note,lat,lng) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [d.bookingId ?? null, req.user.id, d.type, d.note, d.lat ?? null, d.lng ?? null],
  );
  // TODO: notify ops team (push / SMS / email) here
  res.status(201).json({ incident: incidentOut(rows[0]) });
}));

// GET /api/incidents/my
incidents.get('/my', wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM incidents WHERE family_id=$1 ORDER BY created_at DESC LIMIT 50', [req.user.id]);
  res.json({ incidents: rows.map(incidentOut) });
}));

incidents.get('/:id', wrap(async (req, res) => {
  const { rows } = await q('SELECT * FROM incidents WHERE id=$1 AND family_id=$2', [req.params.id, req.user.id]);
  if (!rows[0]) throw notFound('Incident');
  res.json({ incident: incidentOut(rows[0]) });
}));
