import 'dotenv/config';

const must = (k, fallback) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined) throw new Error(`Missing env ${k}`);
  return v;
};

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? 'development',
  PORT: Number(process.env.PORT ?? 8080),
  DATABASE_URL: must('DATABASE_URL', 'postgres://saathi:saathi@localhost:5432/saathicare'),
  DATABASE_SSL: process.env.DATABASE_SSL === 'true',
  JWT_ACCESS_SECRET: must('JWT_ACCESS_SECRET', 'dev-access-secret-change-me'),
  JWT_REFRESH_SECRET: must('JWT_REFRESH_SECRET', 'dev-refresh-secret-change-me'),
  JWT_ACCESS_TTL: process.env.JWT_ACCESS_TTL ?? '1h',
  JWT_REFRESH_TTL_DAYS: Number(process.env.JWT_REFRESH_TTL_DAYS ?? 30),
  OTP_MODE: process.env.OTP_MODE ?? 'fixed', // fixed | sms
  OTP_FIXED_CODE: process.env.OTP_FIXED_CODE ?? '123456',
  UPLOAD_DIR: process.env.UPLOAD_DIR ?? 'uploads',
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL ?? `http://localhost:${process.env.PORT ?? 8080}`,
  RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID ?? '',
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET ?? '',
  SUPPORT_PHONE: process.env.SUPPORT_PHONE ?? '+919999999999',
  PRICES: { hospitalCompanion: 1500, pickupDrop: 699, hospitalWait: 899 },
  ADVANCE_RATIO: 0.5,
  ATTENDANT_SHARE: 0.65,
};