import { q } from '../db/pool.js';

// One price list for every booking.
// These are the starting prices. An admin can change them in Admin panel > Service Management; the changed
// numbers are kept in app_settings (key "prices") and the patient app downloads them from GET /api/config.
// A booking is refused when the amount the app showed is different from the amount worked out here.
export const SERVICE_ITEMS = [
  ['complete', 'Complete Hospital Visit Assistance', 1500],
  ['companion', 'Hospital Companion', 899],
  ['pickup_drop', 'Pickup & Drop Assistance', 699],
  ['registration', 'Hospital Registration Assistance', 199],
  ['consultation', 'Doctor Consultation Assistance', 299],
  ['lab', 'Lab Test Assistance', 299],
  ['pharmacy', 'Pharmacy Assistance', 149],
  ['documents', 'Medical Document Assistance', 149],
  ['night', 'Night-Time Hospital Assistance', 499],
];
export const SERVICE_KEYS = SERVICE_ITEMS.map((s) => s[0]);
export const TRAVEL_CHARGE = 200;   // added when the booking includes pickup (complete or pickup_drop)
export const HANDLING_CHARGE = 100; // added to every booking
export const COUPONS = {
  SAATHI10: '10% off, up to Rs 200',
  FIRST100: 'Rs 100 off the first booking',
  MEMBER10: '10% off for Monthly members',
  MEMBER15: '15% off for Yearly members',
};

const MAX_PRICE = 100000;
const cleanPrice = (v, fallback) => (Number.isInteger(v) && v >= 0 && v <= MAX_PRICE ? v : fallback);

/** Current prices: the defaults above with the admin's changes on top. */
export async function loadPrices(run = q) {
  const { rows } = await run(`SELECT value FROM app_settings WHERE key='prices'`);
  const v = rows[0]?.value && typeof rows[0].value === 'object' ? rows[0].value : {};
  const items = Object.fromEntries(SERVICE_ITEMS.map(([k, , def]) => [k, cleanPrice(v.items?.[k], def)]));
  return { items, travel: cleanPrice(v.travel, TRAVEL_CHARGE), handling: cleanPrice(v.handling, HANDLING_CHARGE) };
}

/** Same rule as the app: which of the three service types a set of services belongs to. */
export function serviceTypeFor(services) {
  if (services.includes('complete')) return 'hospitalCompanion';
  const core = services.filter((k) => k !== 'night');
  if (core.length === 1 && core[0] === 'pickup_drop') return 'pickupDrop';
  return 'hospitalWait';
}

/** Charges before any coupon. `prices` comes from loadPrices(). */
export function charges(services, prices) {
  const serviceCharges = services.reduce((sum, k) => sum + (prices.items[k] ?? 0), 0);
  const travel = services.includes('complete') || services.includes('pickup_drop') ? prices.travel : 0;
  const handling = services.length ? prices.handling : 0;
  return { serviceCharges, travel, handling, subtotal: serviceCharges + travel + handling };
}
/**
 * Discount for a coupon. `ctx` = { firstBooking: boolean, memberPlan: ''|'monthly'|'yearly' }.
 * Returns { discount } or { error } with a message the customer can read.
 */
export function couponDiscount(code, subtotal, ctx) {
  const c = (code ?? '').trim().toUpperCase();
  if (!c) return { code: '', discount: 0 };
  if (c === 'SAATHI10') return { code: c, discount: Math.min(Math.round(subtotal * 0.10), 200) };
  if (c === 'FIRST100') {
    if (!ctx.firstBooking) return { error: 'Coupon FIRST100 works only on your first booking. Please remove it and try again.' };
    return { code: c, discount: Math.min(100, subtotal) };
  }
  if (c === 'MEMBER10' || c === 'MEMBER15') {
    const need = c === 'MEMBER10' ? 'monthly' : 'yearly';
    if (ctx.memberPlan !== need) return { error: 'This member coupon needs an active membership. Please remove it and try again.' };
    return { code: c, discount: Math.round(subtotal * (c === 'MEMBER10' ? 0.10 : 0.15)) };
  }
  return { error: 'Invalid coupon code' };
}
