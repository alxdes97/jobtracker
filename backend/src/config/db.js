import { connect, disconnect } from '../db/mongoose.js';
import { env } from './env.js';

export async function connectDatabase(url = env.databaseUrl, authToken = env.databaseToken) {
  const token = url.startsWith('libsql:') || url.startsWith('https:') ? authToken : '';
  await connect(url, token);
}

export async function disconnectDatabase() {
  await disconnect();
}
