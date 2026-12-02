import { Router } from 'express';
import { q } from '../db/pool.js';
import { env } from '../config.js';
import { wrap } from '../lib/errors.js';
import { loadPrices } from '../lib/pricing.js';

export const config = Router();

/** Support contacts: what the admin saved in Settings, else the server default. */
export async function supportContacts() {
  const { rows } = await q(`SELECT value FROM app_settings WHERE key='business'`);
  const b = rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  return {
    phone: text(b.supportPhone).replace(/[\s-]/g, '') || env.SUPPORT_PHONE,
    email: text(b.supportEmail),
    hours: text(b.supportHours),
    emergencyPhone: text(b.emergencyPhone).replace(/[\s-]/g, ''),
  };
}

// GET /api/config  (no login needed) -> what the apps need to show: prices, support contacts, service areas.
// Nothing private is returned here.
config.get('/', wrap(async (_req, res) => {
  const [prices, support, areas] = await Promise.all([
    loadPrices(),
    supportContacts(),
    q('SELECT city, area, pincodes, active FROM service_areas ORDER BY city, area'),
  ]);
  const cities = new Map();
  for (const a of areas.rows) {
    const key = a.city.trim().toLowerCase();
    if (!cities.has(key)) cities.set(key, { city: a.city.trim(), live: false, areas: [], pincodes: [] });
    const c = cities.get(key);
    if (a.active) c.live = true;
    c.areas.push({ name: a.area, live: a.active });
    if (a.active) for (const pin of a.pincodes.split(/[\s,]+/).filter(Boolean)) if (!c.pincodes.includes(pin)) c.pincodes.push(pin);
  }
  res.set('Cache-Control', 'no-store');
  res.json({
    prices: prices.items, travelCharge: prices.travel, handlingCharge: prices.handling,
    advancePercent: Math.round(env.ADVANCE_RATIO * 100),
    support,
    serviceAreas: [...cities.values()].sort((x, y) => Number(y.live) - Number(x.live) || x.city.localeCompare(y.city)),
  });
}));
