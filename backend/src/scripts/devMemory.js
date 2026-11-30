/**
 * Runs the API against a throwaway in-memory Turso database and seeds the demo
 * account. Data disappears on exit.
 */
import { createApp } from '../app.js';
import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { env } from '../config/env.js';
import { seedDemoData } from './seedData.js';

await connectDatabase(':memory:');
console.log('Connected to an in-memory Turso database (data is not persisted)');

const credentials = await seedDemoData();
console.log(`Demo login: ${credentials.email} / ${credentials.password}`);

const server = createApp().listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port}/api`);
});

async function shutdown() {
  server.close();
  await disconnectDatabase();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
