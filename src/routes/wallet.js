import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from '../db/pool.js';
import { env } from '../config.js';
import { ApiError, wrap } from '../lib/errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { createOrder, verifySignature } from '../lib/razorpay.js';
import { PLANS, walletOf, walletAdd, membershipOf, membershipActivate, membershipCancel } from '../lib/wallet.js';

// Customer wallet and membership. Money only moves here on the server:
//  - Add Money and membership bought by UPI/card need a verified online payment first.
//  - Paying from the wallet takes the money and gives the benefit in one step, or does neither.

const payBody = z.object({
  orderId: z.string().min(1).max(64), paymentId: z.string().min(1).max(64),
  signature: z.string().max(200).optional().default(''), method: z.string().max(16).optional().nullable(),
});

async function startOrder(userId, purpose, amount, plan = null) {
  const order = await createOrder(amount, `${purpose}-${Date.now()}`);
  await q(`INSERT INTO money_orders (user_id, purpose, plan, amount, razorpay_order_id) VALUES ($1,$2,$3,$4,$5)`, [userId, purpose, plan, amount, order.id]);
  return { orderId: order.id, amount, currency: 'INR', keyId: env.RAZORPAY_KEY_ID, demo: order.demo === true };
}

// Finishes an order once. `apply(c, order)` runs in the same transaction that marks the order paid.
async function finishOrder(userId, purpose, body, apply) {
  if (!verifySignature(body.orderId, body.paymentId, body.signature)) throw new ApiError(400, 'SIGNATURE_INVALID', 'Payment verification failed');
  return tx(async (c) => {
    const { rows } = await c.query(`SELECT * FROM money_orders WHERE razorpay_order_id=$1 AND user_id=$2 AND purpose=$3 FOR UPDATE`, [body.orderId, userId, purpose]);
    if (!rows[0]) throw new ApiError(400, 'ORDER_UNKNOWN', 'This payment does not belong to your account');
    if (rows[0].status === 'success') return null; // already done: do not give the money or the plan twice
    const out = await apply(c, rows[0]);
    await c.query(`UPDATE money_orders SET status='success', razorpay_payment_id=$2, method=$3, paid_at=NOW() WHERE id=$1`, [rows[0].id, body.paymentId, body.method ?? null]);
    return out;
  });
}

const readWallet = async (userId) => walletOf((await q(`SELECT value FROM user_data WHERE user_id=$1 AND key='wallet'`, [userId])).rows[0]?.value);
const readMembership = async (userId) => membershipOf((await q(`SELECT value FROM user_data WHERE user_id=$1 AND key='membership'`, [userId])).rows[0]?.value);

// ---------- wallet ----------
export const wallet = Router();
wallet.use(requireAuth, requireRole('family'));

// GET /api/wallet
wallet.get('/', wrap(async (req, res) => res.json({ wallet: await readWallet(req.user.id) })));

// POST /api/wallet/topup/order  { amount }
wallet.post('/topup/order', wrap(async (req, res) => {
  const { amount } = z.object({ amount: z.number().int().min(10, 'Add at least Rs 10').max(50000, 'You can add up to Rs 50,000 at a time') }).parse(req.body);
  res.json(await startOrder(req.user.id, 'wallet_topup', amount));
}));

// POST /api/wallet/topup/verify  { orderId, paymentId, signature, method }
wallet.post('/topup/verify', wrap(async (req, res) => {
  const body = payBody.parse(req.body);
  await finishOrder(req.user.id, 'wallet_topup', body, (c, o) => walletAdd(c, req.user.id, 'credit', o.amount, 'Wallet recharge'));
  res.json({ wallet: await readWallet(req.user.id) });
}));

// ---------- membership ----------
export const membership = Router();
membership.use(requireAuth, requireRole('family'));

// GET /api/membership
membership.get('/', wrap(async (req, res) => res.json({ membership: await readMembership(req.user.id), plans: PLANS })));

const planBody = z.object({ plan: z.enum(['monthly', 'yearly']) });

// POST /api/membership/order  { plan }  -> pay online (UPI / card)
membership.post('/order', wrap(async (req, res) => {
  const { plan } = planBody.parse(req.body);
  res.json(await startOrder(req.user.id, 'membership', PLANS[plan].price, plan));
}));

// POST /api/membership/verify  { orderId, paymentId, signature, method }
membership.post('/verify', wrap(async (req, res) => {
  const body = payBody.parse(req.body);
  await finishOrder(req.user.id, 'membership', body, (c, o) => membershipActivate(c, req.user.id, o.plan, body.method || 'online', o.amount));
  res.json({ membership: await readMembership(req.user.id) });
}));

// POST /api/membership/wallet  { plan }  -> pay from the wallet
membership.post('/wallet', wrap(async (req, res) => {
  const { plan } = planBody.parse(req.body);
  const p = PLANS[plan];
  await tx(async (c) => {
    await walletAdd(c, req.user.id, 'debit', p.price, `${p.label} membership`);
    await membershipActivate(c, req.user.id, plan, 'wallet', p.price);
  });
  res.json({ membership: await readMembership(req.user.id), wallet: await readWallet(req.user.id) });
}));

// POST /api/membership/cancel
membership.post('/cancel', wrap(async (req, res) => {
  await tx((c) => membershipCancel(c, req.user.id));
  res.json({ membership: await readMembership(req.user.id) });
}));
