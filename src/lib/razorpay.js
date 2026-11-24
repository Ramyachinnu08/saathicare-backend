import crypto from 'node:crypto';
import { env } from '../config.js';

let rzp = null;
async function client() {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return null;
  if (!rzp) {
    const { default: Razorpay } = await import('razorpay');
    rzp = new Razorpay({ key_id: env.RAZORPAY_KEY_ID, key_secret: env.RAZORPAY_KEY_SECRET });
  }
  return rzp;
}

export async function createOrder(amountInr, receipt) {
  const c = await client();
  if (!c) return { id: `order_demo_${Date.now()}`, demo: true };
  return c.orders.create({ amount: amountInr * 100, currency: 'INR', receipt });
}

export function verifySignature(orderId, paymentId, signature) {
  if (orderId.startsWith('order_demo_')) return true;
  if (!env.RAZORPAY_KEY_SECRET) return false;
  const expected = crypto.createHmac('sha256', env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
  return expected === signature;
}
