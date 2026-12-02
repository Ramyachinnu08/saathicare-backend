// Wallet and membership are kept on the server in user_data (keys "wallet" and "membership").
// Only the server changes them. The apps can read them but can no longer write them.
import { ApiError } from './errors.js';

export const PLANS = {
  monthly: { label: 'Monthly', price: 199, days: 30, discount: 10 },
  yearly: { label: 'Yearly', price: 1999, days: 365, discount: 15 },
};
export const MAX_WALLET_BALANCE = 100000;

export const walletOf = (value) => {
  const v = value && typeof value === 'object' ? value : {};
  return { balance: Number(v.balance) || 0, transactions: Array.isArray(v.transactions) ? v.transactions : [] };
};

/** Adds one wallet entry inside a transaction `c`. type: credit | debit | refund. Locks the wallet row first. */
export async function walletAdd(c, userId, type, amount, note) {
  if (!Number.isInteger(amount) || amount <= 0) throw new ApiError(400, 'BAD_AMOUNT', 'Amount must be a whole number above 0');
  const { rows } = await c.query(`SELECT value FROM user_data WHERE user_id=$1 AND key='wallet' FOR UPDATE`, [userId]);
  const w = walletOf(rows[0]?.value);
  if (type === 'debit' && w.balance < amount) throw new ApiError(400, 'LOW_BALANCE', `Your wallet has only Rs ${w.balance}. Add money or choose another payment method.`);
  if (type !== 'debit' && w.balance + amount > MAX_WALLET_BALANCE) throw new ApiError(400, 'WALLET_FULL', `A wallet can hold up to Rs ${MAX_WALLET_BALANCE}`);
  w.balance += type === 'debit' ? -amount : amount;
  w.transactions.unshift({ id: 'tx' + Date.now() + Math.floor(Math.random() * 1000), type, amount, note, date: new Date().toISOString() });
  if (w.transactions.length > 500) w.transactions.length = 500;
  await c.query(
    `INSERT INTO user_data (user_id, key, value, updated_at) VALUES ($1,'wallet',$2,NOW())
     ON CONFLICT (user_id, key) DO UPDATE SET value=$2, updated_at=NOW()`,
    [userId, JSON.stringify(w)],
  );
  return w;
}

export const membershipOf = (value) => {
  const v = value && typeof value === 'object' ? value : {};
  const expiry = v.expiry ? new Date(v.expiry) : null;
  const ok = expiry && !Number.isNaN(expiry.getTime());
  const plan = typeof v.plan === 'string' ? v.plan : '';
  return {
    plan, price: Number(v.price) || 0, start: v.start ?? null, expiry: ok ? expiry.toISOString() : null,
    history: Array.isArray(v.history) ? v.history : [],
    active: plan !== '' && ok && expiry.getTime() > Date.now(),
  };
};

async function saveMembership(c, userId, m) {
  const value = { plan: m.plan, price: m.price, start: m.start, expiry: m.expiry, history: m.history.slice(0, 100) };
  await c.query(
    `INSERT INTO user_data (user_id, key, value, updated_at) VALUES ($1,'membership',$2,NOW())
     ON CONFLICT (user_id, key) DO UPDATE SET value=$2, updated_at=NOW()`,
    [userId, JSON.stringify(value)],
  );
  return membershipOf(value);
}

/** Starts or extends a plan inside a transaction `c`. `via` = how it was paid (wallet, upi, card ...). */
export async function membershipActivate(c, userId, plan, via, amount) {
  const p = PLANS[plan];
  if (!p) throw new ApiError(400, 'BAD_PLAN', 'Unknown membership plan');
  const { rows } = await c.query(`SELECT value FROM user_data WHERE user_id=$1 AND key='membership' FOR UPDATE`, [userId]);
  const m = membershipOf(rows[0]?.value);
  const now = new Date();
  const base = m.active && m.plan === plan ? new Date(m.expiry) : now;
  m.start = m.active ? m.start : now.toISOString();
  m.plan = plan;
  m.price = p.price;
  m.expiry = new Date(base.getTime() + p.days * 864e5).toISOString();
  m.history.unshift({ plan, amount, via, date: now.toISOString() });
  return saveMembership(c, userId, m);
}

export async function membershipCancel(c, userId) {
  const { rows } = await c.query(`SELECT value FROM user_data WHERE user_id=$1 AND key='membership' FOR UPDATE`, [userId]);
  const m = membershipOf(rows[0]?.value);
  if (!m.active) throw new ApiError(400, 'NOT_ACTIVE', 'You have no active membership');
  m.history.unshift({ plan: m.plan, amount: 0, via: 'cancelled', date: new Date().toISOString() });
  m.plan = '';
  m.expiry = null;
  return saveMembership(c, userId, m);
}
