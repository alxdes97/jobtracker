import { createApp } from './app.js';
import { connectDatabase } from './config/db.js';
import { env } from './config/env.js';

async function start() {
  try {
    await connectDatabase();
    console.log(env.databaseRemote ? 'Connected to Turso' : 'Connected to the local Turso database');
  } catch (error) {
    console.error('Could not connect to Turso:', error.message);
    console.error('Set TURSO_DATABASE_URL (or TURSO_DATABASE) and TURSO_AUTH_TOKEN.');
    process.exit(1);
  }

  createApp().listen(env.port, '0.0.0.0', () => {
    console.log(`API listening on http://0.0.0.0:${env.port}/api`);
  });
}

start();
