import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const localDatabase = `file:${path.join(backendRoot, 'data', 'jobtracker.db').replace(/\\/g, '/')}`;
const configuredDatabase = process.env.TURSO_DATABASE_URL || process.env.TURSO_DATABASE || '';

export const env = {
  port: Number(process.env.PORT) || 5000,
  /** Remote Turso URL, or a local libSQL file when no Turso database is configured. */
  databaseUrl: configuredDatabase || localDatabase,
  databaseToken: process.env.TURSO_AUTH_TOKEN || '',
  databaseRemote: configuredDatabase.startsWith('libsql:') || configuredDatabase.startsWith('https:'),
  /** Kept so a one-time copy can still read the old database. */
  mongoUri: process.env.MONGODB_URI || '',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-insecure-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  corsOrigin: (process.env.CORS_ORIGIN || 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  isProduction: process.env.NODE_ENV === 'production',
  r2: {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
    bucket: process.env.R2_BUCKET || 'jobtracker',
  },
};

if (env.isProduction && env.jwtSecret === 'dev-only-insecure-secret') {
  throw new Error('JWT_SECRET must be set in production');
}

if (env.isProduction && !configuredDatabase) {
  throw new Error('Set TURSO_DATABASE_URL or TURSO_DATABASE in production');
}
