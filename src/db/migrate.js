import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { pool } from './pool.js';

const here = dirname(fileURLToPath(import.meta.url));
const reset = process.argv.includes('--reset');

const sql = readFileSync(join(here, 'schema.sql'), 'utf8');

try {
  if (reset) {
    console.log('Dropping all tables...');
    await pool.query(`
      DROP TABLE IF EXISTS payments, incidents, trip_locations, booking_steps, bookings,
        hospitals, patients, attendants, refresh_tokens, otp_codes, users CASCADE;
    `);
  }
  await pool.query(sql);
  console.log('Migration complete.');
} catch (e) {
  console.error('Migration failed:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}