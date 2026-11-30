/**
 * Copy every collection from the current MongoDB database into Turso.
 * Reads MONGODB_URI and writes to TURSO_DATABASE_URL / TURSO_DATABASE.
 */
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { env } from '../config/env.js';
import { replaceCollection } from '../db/mongoose.js';

function convert(value) {
  if (value == null) return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && (value._bsontype === 'ObjectId' || typeof value.toHexString === 'function')) {
    return String(value);
  }
  if (Array.isArray(value)) return value.map((item) => convert(item));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (key === '__v') continue;
      out[key] = convert(item);
    }
    return out;
  }
  return value;
}

async function migrate() {
  if (!env.mongoUri) {
    throw new Error('Set MONGODB_URI to the MongoDB database you want to copy.');
  }

  await mongoose.connect(env.mongoUri, { serverSelectionTimeoutMS: 10000 });
  await connectDatabase();

  const collections = (await mongoose.connection.db.listCollections().toArray())
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith('system.'));

  for (const name of collections) {
    const docs = await mongoose.connection.db.collection(name).find().toArray();
    const converted = docs.map((doc) => convert(doc)).filter((doc) => doc._id);
    await replaceCollection(name, converted);
    console.log(`${name}: ${converted.length}`);
  }

  await mongoose.disconnect();
  await disconnectDatabase();
}

migrate().catch(async (error) => {
  console.error(error.message || error);
  try {
    await mongoose.disconnect();
  } catch {
    // The MongoDB connection may never have opened.
  }
  await disconnectDatabase();
  process.exit(1);
});
