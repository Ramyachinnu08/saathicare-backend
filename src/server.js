import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { env } from './config.js';
import { errorHandler } from './lib/errors.js';
import { auth } from './routes/auth.js';
import { patients } from './routes/patients.js';
import { hospitals } from './routes/hospitals.js';
import { bookings } from './routes/bookings.js';
import { uploads } from './routes/uploads.js';
import { incidents } from './routes/incidents.js';
import { attendant } from './routes/attendant.js';
import { admin } from './routes/admin.js';
import { documents } from './routes/documents.js';
import { account } from './routes/account.js';
import { config } from './routes/config.js';
import { wallet, membership } from './routes/wallet.js';

const app = express();
const here = dirname(fileURLToPath(import.meta.url));

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.header('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '2mb' }));
app.use(morgan(env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.get('/health', (_req, res) => res.json({ ok: true, service: 'saathicare-api', time: new Date().toISOString() }));

// Admin dashboard (web page): http://localhost:8080/admin
app.use('/admin', express.static(join(here, 'admin-ui'), { index: 'admin.html', maxAge: 0 }));

app.use('/files', express.static(env.UPLOAD_DIR, { maxAge: '7d' }));
app.use('/api/config', config);
app.use('/api/auth', auth);
app.use('/api/account', account);
app.use('/api/wallet', wallet);
app.use('/api/membership', membership);
app.use('/api/patients', patients);
app.use('/api/hospitals', hospitals);
app.use('/api/bookings', bookings);
app.use('/api/upload', uploads);
app.use('/api/incidents', incidents);
app.use('/api/attendant', attendant);
app.use('/api/admin', admin);
app.use('/api/documents', documents);

app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
app.use(errorHandler);

app.listen(env.PORT, () => console.log(`Saathi Care API listening on :${env.PORT} (${env.NODE_ENV})`));
