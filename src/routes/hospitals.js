import { Router } from 'express';
import { q } from '../db/pool.js';
import { wrap } from '../lib/errors.js';
import { hospitalOut } from '../lib/mappers.js';
import { requireAuth } from '../middleware/auth.js';

export const hospitals = Router();
hospitals.use(requireAuth);

// GET /api/hospitals?q=apollo&lat=12.9&lng=77.6
hospitals.get('/', wrap(async (req, res) => {
  const search = (req.query.q ?? '').toString().trim();
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  const hasLoc = Number.isFinite(lat) && Number.isFinite(lng);

  const { rows } = await q(
    `SELECT *,
       ${hasLoc ? `2*6371*asin(sqrt(pow(sin(radians(lat-$2)/2),2)+cos(radians($2))*cos(radians(lat))*pow(sin(radians(lng-$3)/2),2)))` : 'NULL'} AS distance_km
     FROM hospitals
     WHERE active = TRUE AND ($1 = '' OR name ILIKE '%'||$1||'%' OR address ILIKE '%'||$1||'%' OR city ILIKE '%'||$1||'%')
     ORDER BY ${hasLoc ? 'distance_km' : 'partnered DESC, name'} LIMIT 50`,
    hasLoc ? [search, lat, lng] : [search],
  );
  res.json({ hospitals: rows.map((h) => ({ ...hospitalOut(h), distanceKm: h.distance_km })) });
}));