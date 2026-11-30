import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@libsql/client';

/**
 * Document store on Turso (libSQL). Models keep the same calls they used with
 * Mongoose; each record is one JSON document in the `documents` table.
 */

const SCHEMA_TYPES = { String, Number, Boolean, Date };

export class ObjectId {}
SCHEMA_TYPES.ObjectId = ObjectId;

export class ValidationError extends Error {
  constructor(errors) {
    super('Validation failed');
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

export class CastError extends Error {
  constructor(pathName) {
    super(`Cast failed for ${pathName}`);
    this.name = 'CastError';
    this.path = pathName;
  }
}

export function isValidObjectId(value) {
  return typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
}

export function newId() {
  return randomBytes(12).toString('hex');
}

export function collectionName(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('y') && !'aeiou'.includes(lower.at(-2) || '')) return `${lower.slice(0, -1)}ies`;
  return `${lower}s`;
}

function isSchemaType(type) {
  return type === String || type === Number || type === Boolean || type === Date || type === ObjectId;
}

function parseFields(definition) {
  const fields = new Map();
  for (const [key, value] of Object.entries(definition || {})) fields.set(key, parseField(value));
  return fields;
}

function parseField(def) {
  if (def instanceof Schema) return { kind: 'subdoc', schema: def, id: def.options._id !== false };
  if (Array.isArray(def)) return { kind: 'array', of: parseField(def[0] ?? { type: String }) };
  if (def && typeof def === 'object' && Object.prototype.hasOwnProperty.call(def, 'type')) {
    if (Array.isArray(def.type)) {
      const inner = def.type[0];
      const of = inner instanceof Schema
        ? { kind: 'subdoc', schema: inner, id: inner.options._id !== false }
        : parseField({ type: inner });
      return { kind: 'array', of, default: def.default };
    }
    if (isSchemaType(def.type)) {
      return {
        kind: 'scalar',
        type: def.type,
        required: Boolean(def.required),
        trim: Boolean(def.trim),
        lowercase: Boolean(def.lowercase),
        enum: def.enum || null,
        min: def.min,
        max: def.max,
        maxlength: def.maxlength,
        default: def.default,
        select: def.select,
        ref: def.ref || null,
        unique: Boolean(def.unique),
      };
    }
  }
  if (def && typeof def === 'object') return { kind: 'embedded', fields: parseFields(def) };
  return { kind: 'scalar', type: String };
}

export class Schema {
  constructor(definition = {}, options = {}) {
    this.definition = definition;
    this.options = options;
    this.methods = {};
    this.statics = {};
    this.virtuals = {};
    this.hooks = [];
    this.indexes = [];
    this.jsonOptions = {};
    this.objectOptions = {};
    this.fields = parseFields(definition);
  }

  index(fields, options = {}) {
    this.indexes.push({ fields, unique: Boolean(options.unique) });
    return this;
  }

  pre(name, fn) {
    if (name === 'save') this.hooks.push(fn);
    return this;
  }

  set(key, value) {
    if (key === 'toJSON') this.jsonOptions = value || {};
    if (key === 'toObject') this.objectOptions = value || {};
    return this;
  }

  virtual(name) {
    const entry = {
      get(fn) {
        this.getter = fn;
        return this;
      },
    };
    this.virtuals[name] = entry;
    return entry;
  }
}

Schema.Types = { ObjectId };

function cloneDefault(value) {
  if (typeof value === 'function') return value();
  if (Array.isArray(value)) return [...value];
  if (value && typeof value === 'object') return { ...value };
  return value;
}

function idValue(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'object' && value._id != null) return String(value._id);
  return String(value);
}

function applyDefaults(schema, data) {
  if (!schema?.fields || !data || typeof data !== 'object') return;
  for (const [key, field] of schema.fields) {
    if (data[key] === undefined) {
      if (field.default !== undefined) data[key] = cloneDefault(field.default);
      else if (field.kind === 'array') data[key] = [];
      else if (field.kind === 'embedded') data[key] = {};
    }
    if (field.kind === 'embedded' && data[key] && typeof data[key] === 'object') {
      applyDefaults({ fields: field.fields }, data[key]);
    }
    if (field.kind === 'array' && field.of?.kind === 'subdoc' && Array.isArray(data[key])) {
      data[key] = data[key].map((item) => prepareSubdoc(field.of, item));
    }
  }
  if (schema.options?.timestamps) {
    if (!data.createdAt) data.createdAt = new Date();
    if (!data.updatedAt) data.updatedAt = new Date();
  }
}

function prepareSubdoc(field, value) {
  const data = value && typeof value === 'object' ? { ...value } : {};
  if (field.id && !data._id) data._id = newId();
  applyDefaults(field.schema, data);
  return data;
}

function prepareItem(field, value) {
  if (!field) return value;
  if (field.kind === 'subdoc') return prepareSubdoc(field, value);
  if (field.kind === 'scalar' && field.type === ObjectId) return idValue(value);
  if (field.kind === 'scalar' && field.type === Date) return value == null || value === '' ? null : new Date(value);
  return value;
}

function normalize(schema, data) {
  if (!schema?.fields || !data) return;
  for (const [key, field] of schema.fields) {
    if (data[key] == null) continue;
    if (field.kind === 'scalar') {
      if (field.type === String && typeof data[key] === 'string') {
        if (field.trim) data[key] = data[key].trim();
        if (field.lowercase) data[key] = data[key].toLowerCase();
      }
      if (field.type === ObjectId) data[key] = idValue(data[key]);
      if (field.type === Date && !(data[key] instanceof Date)) data[key] = new Date(data[key]);
      if (field.type === Number && data[key] !== '' && typeof data[key] !== 'number') {
        const parsed = Number(data[key]);
        if (!Number.isNaN(parsed)) data[key] = parsed;
      }
    }
    if (field.kind === 'array' && Array.isArray(data[key])) {
      data[key] = data[key].map((item) => prepareItem(field.of, item));
      if (field.of?.kind === 'subdoc') data[key].forEach((item) => normalize(field.of.schema, item));
    }
    if (field.kind === 'embedded') normalize({ fields: field.fields }, data[key]);
    if (field.kind === 'subdoc') normalize(field.schema, data[key]);
  }
}

function validate(schema, data, errors, prefix = '') {
  if (!schema?.fields) return;
  for (const [key, field] of schema.fields) {
    const label = prefix ? `${prefix}.${key}` : key;
    const value = data[key];
    if (field.kind === 'scalar') {
      if (field.required && (value == null || value === '')) errors[label] = { message: `${label} is required` };
      if (field.enum && value != null && value !== '' && !field.enum.includes(value)) {
        errors[label] = { message: `${label} is invalid` };
      }
      if (field.maxlength != null && typeof value === 'string' && value.length > field.maxlength) {
        errors[label] = { message: `${label} is too long` };
      }
      if (field.min != null && typeof value === 'number' && value < field.min) errors[label] = { message: `${label} is too small` };
      if (field.max != null && typeof value === 'number' && value > field.max) errors[label] = { message: `${label} is too big` };
    }
    if (field.kind === 'array' && field.of?.kind === 'subdoc' && Array.isArray(value)) {
      value.forEach((item, index) => validate(field.of.schema, item, errors, `${label}.${index}`));
    }
    if (field.kind === 'embedded' && value) validate({ fields: field.fields }, value, errors, label);
    if (field.kind === 'subdoc' && value) validate(field.schema, value, errors, label);
  }
}

function reviveDates(schema, data) {
  if (!data || typeof data !== 'object') return data;
  if (schema?.options?.timestamps) {
    if (typeof data.createdAt === 'string') data.createdAt = new Date(data.createdAt);
    if (typeof data.updatedAt === 'string') data.updatedAt = new Date(data.updatedAt);
  }
  if (!schema?.fields) return data;
  for (const [key, field] of schema.fields) {
    if (data[key] == null) continue;
    if (field.kind === 'scalar' && field.type === Date) data[key] = new Date(data[key]);
    if (field.kind === 'array' && field.of?.kind === 'subdoc' && Array.isArray(data[key])) {
      data[key].forEach((item) => reviveDates(field.of.schema, item));
    }
    if (field.kind === 'embedded') reviveDates({ fields: field.fields }, data[key]);
    if (field.kind === 'subdoc') reviveDates(field.schema, data[key]);
  }
  return data;
}

function plainFrom(schema, data) {
  if (!data || typeof data !== 'object') return data;
  const ret = Array.isArray(data) ? [...data] : { ...data };
  if (!schema?.fields) return ret;
  for (const [key, field] of schema.fields) {
    if (ret[key] == null) continue;
    if (field.kind === 'array' && field.of?.kind === 'subdoc' && Array.isArray(ret[key])) {
      ret[key] = ret[key].map((item) => plainFrom(field.of.schema, item));
    } else if (field.kind === 'embedded') {
      ret[key] = plainFrom({ fields: field.fields, jsonOptions: {} }, ret[key]);
    } else if (field.kind === 'subdoc') {
      ret[key] = plainFrom(field.schema, ret[key]);
    }
  }
  if (schema.jsonOptions?.transform) schema.jsonOptions.transform(null, ret);
  if (schema.jsonOptions?.virtuals && schema.virtuals) {
    for (const [name, virtual] of Object.entries(schema.virtuals)) {
      if (virtual.getter) ret[name] = virtual.getter.call(data);
    }
    if (data._id != null) ret.id = String(data._id);
  }
  return ret;
}

function same(left, right) {
  if (left instanceof Date || right instanceof Date) {
    const a = new Date(left).getTime();
    const b = new Date(right).getTime();
    return a === b;
  }
  if (left == null || right == null) return left == null && right == null;
  if (typeof left === 'boolean' || typeof right === 'boolean') return left === right;
  if (typeof left === 'number' || typeof right === 'number') return Number(left) === Number(right);
  return String(left) === String(right);
}

function asNumber(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value)) && !value.includes('-') && !value.includes(':')) {
    return Number(value);
  }
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? Number.NaN : time;
}

function compare(value, expected) {
  if (expected instanceof RegExp) return expected.test(value == null ? '' : String(value));
  if (expected && typeof expected === 'object' && !Array.isArray(expected) && !(expected instanceof Date)) {
    const keys = Object.keys(expected);
    if (keys.some((key) => key.startsWith('$'))) {
      if ('$ne' in expected && same(value, expected.$ne)) return false;
      if ('$in' in expected && !expected.$in.some((item) => same(value, item))) return false;
      if ('$nin' in expected && expected.$nin.some((item) => same(value, item))) return false;
      if ('$gte' in expected && !(asNumber(value) >= asNumber(expected.$gte))) return false;
      if ('$gt' in expected && !(asNumber(value) > asNumber(expected.$gt))) return false;
      if ('$lte' in expected && !(asNumber(value) <= asNumber(expected.$lte))) return false;
      if ('$lt' in expected && !(asNumber(value) < asNumber(expected.$lt))) return false;
      return true;
    }
  }
  return same(value, expected);
}

function matchParts(current, parts, expected) {
  if (!parts.length) return compare(current, expected);
  if (current == null) return compare(undefined, expected);
  const [head, ...rest] = parts;
  const value = current[head];
  if (Array.isArray(value) && rest.length) return value.some((item) => matchParts(item, rest, expected));
  if (!rest.length) return compare(value, expected);
  return matchParts(value, rest, expected);
}

function matches(data, filter) {
  if (!filter) return true;
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') {
      if (!expected.some((clause) => matches(data, clause))) return false;
      continue;
    }
    if (key === '$and') {
      if (!expected.every((clause) => matches(data, clause))) return false;
      continue;
    }
    if (!matchParts(data, key.split('.'), expected)) return false;
  }
  return true;
}

function sortValue(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return String(value).toLowerCase();
}

function compareSort(left, right, spec) {
  for (const [key, direction] of Object.entries(spec || {})) {
    const a = sortValue(left?.[key]);
    const b = sortValue(right?.[key]);
    if (a == null && b == null) continue;
    if (a == null) return direction;
    if (b == null) return -direction;
    if (a > b) return direction;
    if (a < b) return -direction;
  }
  return 0;
}

/** Parsed select strings: { fields: [...], nested: [[root, plan], ...] } or null for "everything". */
const projectionPlans = new Map();

function projectionPlan(spec) {
  const key = String(spec);
  if (projectionPlans.has(key)) return projectionPlans.get(key);
  const includes = key.split(/\s+/).filter((part) => part && !part.startsWith('+') && !part.startsWith('-'));
  let plan = null;
  if (includes.length) {
    const fields = [];
    const nested = new Map();
    for (const pathName of includes) {
      const [root, ...rest] = pathName.split('.');
      if (!rest.length) fields.push(root);
      else {
        if (!nested.has(root)) nested.set(root, []);
        nested.get(root).push(rest.join('.'));
      }
    }
    plan = { fields, nested: [...nested].map(([root, rests]) => [root, projectionPlan(rests.join(' '))]) };
  }
  projectionPlans.set(key, plan);
  return plan;
}

function applyPlan(data, plan) {
  if (!plan || !data) return data;
  const result = {};
  if (data._id != null) result._id = data._id;
  for (const field of plan.fields) result[field] = data[field];
  for (const [root, child] of plan.nested) {
    const value = data[root];
    if (Array.isArray(value)) result[root] = value.map((item) => applyPlan(item, child));
    else if (value && typeof value === 'object') result[root] = applyPlan(value, child);
  }
  return result;
}

function projectPlain(data, spec) {
  if (!spec || !data) return data;
  return applyPlan(data, projectionPlan(spec));
}

function hiddenNames(schema) {
  const names = [];
  for (const [key, field] of schema?.fields || []) {
    if (field.select === false) names.push(key);
  }
  return names;
}

function wantsHidden(select) {
  return String(select || '').split(/\s+/).some((part) => part.startsWith('+'));
}

function selectionIncludes(select) {
  return String(select || '').split(/\s+/).some((part) => part && !part.startsWith('+') && !part.startsWith('-'));
}

let client = null;
/** collection -> Map(id -> stored JSON row). Map order keeps insertion order like the old array. */
const cache = new Map();
const loading = new Map();
const writeChains = new Map();

/** Writes to one collection run one at a time; different collections do not wait on each other. */
function locked(collection, work) {
  const previous = writeChains.get(collection) || Promise.resolve();
  const run = previous.then(work, work);
  writeChains.set(collection, run.then(() => undefined, () => undefined));
  return run;
}

async function readCollection(collection) {
  if (!client) throw new Error('Database is not connected');
  const cached = cache.get(collection);
  if (cached) return cached;
  if (!loading.has(collection)) {
    const pending = client
      .execute({ sql: 'SELECT id, doc FROM documents WHERE collection = ?', args: [collection] })
      .then((result) => {
        const rows = new Map();
        for (const row of result.rows) {
          const doc = JSON.parse(row.doc);
          rows.set(String(doc._id ?? row.id), doc);
        }
        cache.set(collection, rows);
        return rows;
      })
      .finally(() => loading.delete(collection));
    loading.set(collection, pending);
  }
  return loading.get(collection);
}

function serialize(data) {
  return JSON.stringify(data, (_key, value) => (value instanceof Date ? value.toISOString() : value));
}

function upsertStatement(collection, id, doc) {
  return {
    sql: `INSERT INTO documents (collection, id, doc) VALUES (?, ?, ?)
      ON CONFLICT(collection, id) DO UPDATE SET doc = excluded.doc`,
    args: [collection, id, doc],
  };
}

async function persist(collection, data) {
  const id = String(data._id);
  const doc = serialize(data);
  await client.execute(upsertStatement(collection, id, doc));
  cache.get(collection)?.set(id, JSON.parse(doc));
}

/** Writes many documents of one collection in a single round trip. */
async function persistMany(collection, items) {
  if (!items.length) return;
  if (items.length === 1) {
    await persist(collection, items[0]);
    return;
  }
  const prepared = items.map((data) => ({ id: String(data._id), doc: serialize(data) }));
  await client.batch(prepared.map(({ id, doc }) => upsertStatement(collection, id, doc)), 'write');
  const rows = cache.get(collection);
  if (rows) for (const { id, doc } of prepared) rows.set(id, JSON.parse(doc));
}

async function removeStored(collection, id) {
  await client.execute({
    sql: 'DELETE FROM documents WHERE collection = ? AND id = ?',
    args: [collection, String(id)],
  });
  cache.get(collection)?.delete(String(id));
}

async function removeMany(collection, ids) {
  if (!ids.length) return;
  if (ids.length === 1) {
    await removeStored(collection, ids[0]);
    return;
  }
  const keys = ids.map(String);
  await client.batch(
    keys.map((id) => ({ sql: 'DELETE FROM documents WHERE collection = ? AND id = ?', args: [collection, id] })),
    'write',
  );
  const rows = cache.get(collection);
  if (rows) for (const id of keys) rows.delete(id);
}

function scalarId(value) {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return null;
}

/**
 * Stored rows that match a filter, without copying anything. Filters compare
 * stored JSON (dates as ISO strings), which `compare` already handles.
 */
async function matchingRaw(model, filter, firstOnly = false) {
  const rows = await readCollection(model.collection);
  const idFilter = filter?._id;
  let candidates = null;
  const single = scalarId(idFilter);
  if (single != null) {
    const row = rows.get(single);
    candidates = row ? [row] : [];
  } else if (idFilter && typeof idFilter === 'object' && Array.isArray(idFilter.$in) && Object.keys(idFilter).length === 1) {
    const ids = idFilter.$in.map(scalarId);
    if (ids.every((id) => id != null)) {
      candidates = [];
      for (const id of new Set(ids)) {
        const row = rows.get(id);
        if (row) candidates.push(row);
      }
    }
  }
  const found = [];
  for (const row of candidates || rows.values()) {
    if (!matches(row, filter)) continue;
    found.push(row);
    if (firstOnly) break;
  }
  return found;
}

function revived(model, row) {
  return reviveDates(model.schema, structuredClone(row));
}

const registry = new Map();

function touch(state) {
  state.modified = true;
  if (state.parent) touch(state.parent);
}

function arrayView(state, key, field) {
  const list = state.data[key];
  return new Proxy(list, {
    get(target, prop) {
      if (prop === 'id') {
        return (lookup) => {
          const index = target.findIndex((item) => String(item?._id) === String(lookup));
          if (index < 0) return null;
          return field.of?.kind === 'subdoc' ? subdocView(state, key, index, field.of) : target[index];
        };
      }
      if (prop === 'push') {
        return (...items) => {
          for (const item of items) target.push(prepareItem(field.of, item));
          touch(state);
          return target.length;
        };
      }
      if (prop === 'splice') {
        return (start, deleteCount, ...items) => {
          const prepared = items.map((item) => prepareItem(field.of, item));
          const removed = target.splice(start, deleteCount ?? target.length, ...prepared);
          touch(state);
          return removed;
        };
      }
      const value = target[prop];
      if (typeof value === 'function') return value.bind(target);
      if (typeof prop === 'string' && /^\d+$/.test(prop) && field.of?.kind === 'subdoc') {
        return subdocView(state, key, Number(prop), field.of);
      }
      return value;
    },
  });
}

function subdocView(parent, key, index, field) {
  const data = parent.data[key][index];
  const state = {
    model: null,
    schema: field.schema,
    data,
    isNew: false,
    modified: false,
    parent,
    populated: {},
    includeHidden: true,
    proxy: null,
  };
  const proxy = new Proxy(state, documentHandler);
  state.proxy = proxy;
  state.remove = () => {
    const items = parent.data[key];
    const at = items.indexOf(data);
    if (at >= 0) items.splice(at, 1);
    touch(parent);
  };
  return proxy;
}

const documentHandler = {
  get(state, prop) {
    if (prop === '$state') return state;
    if (prop === 'then') return undefined;
    if (prop === '_id') return state.data._id;
    if (prop === 'id' && state.schema?.options?._id === false) return undefined;
    if (prop === 'id') return state.data._id == null ? undefined : String(state.data._id);
    if (prop === 'isNew') return state.isNew;
    if (prop === 'save') return () => saveDocument(state);
    if (prop === 'toJSON' || prop === 'toObject') return () => externalize(state);
    if (prop === 'isModified') return () => state.modified;
    if (prop === 'deleteOne') return () => state.remove?.();
    if (typeof prop === 'symbol') return state[prop];
    if (state.populated[prop] !== undefined) return state.populated[prop];
    const field = state.schema?.fields?.get(prop);
    if (field?.select === false && !state.includeHidden) return undefined;
    const method = state.schema?.methods?.[prop];
    if (method) return method.bind(state.proxy);
    const virtual = state.schema?.virtuals?.[prop];
    if (virtual?.getter) return virtual.getter.call(state.proxy);
    if (field?.kind === 'array' && Array.isArray(state.data[prop])) return arrayView(state, prop, field);
    if (prop in state.data) return state.data[prop];
    return undefined;
  },
  set(state, prop, value) {
    const field = state.schema?.fields?.get(prop);
    if (field?.kind === 'array' && Array.isArray(value)) state.data[prop] = value.map((item) => prepareItem(field.of, item));
    else if (field?.kind === 'subdoc') state.data[prop] = prepareSubdoc(field, value);
    else if (field?.kind === 'embedded' && value && typeof value === 'object') state.data[prop] = { ...value };
    else if (field) state.data[prop] = prepareItem(field, value);
    else state.data[prop] = value;
    touch(state);
    return true;
  },
};

function externalize(state) {
  const source = { ...state.data };
  for (const [key, value] of Object.entries(state.populated)) source[key] = value;
  return plainFrom(state.schema, source);
}

function buildDocument(model, raw, options) {
  const data = raw && typeof raw === 'object' ? { ...raw } : {};
  if (!data._id) data._id = newId();
  applyDefaults(model.schema, data);
  normalize(model.schema, data);
  const state = {
    model,
    schema: model.schema,
    data,
    isNew: Boolean(options.isNew),
    modified: false,
    parent: null,
    populated: {},
    includeHidden: Boolean(options.includeHidden),
    proxy: null,
    remove: null,
  };
  const proxy = new Proxy(state, documentHandler);
  state.proxy = proxy;
  return proxy;
}

async function runHooks(doc, schema) {
  for (const hook of schema.hooks || []) {
    if (hook.length >= 1) {
      await new Promise((resolve, reject) => {
        hook.call(doc, (error) => (error ? reject(error) : resolve()));
      });
    } else {
      await hook.call(doc);
    }
  }
}

async function assertUnique(model, data) {
  const specs = [];
  for (const [key, field] of model.schema.fields) {
    if (field.unique) specs.push([key]);
  }
  for (const index of model.schema.indexes) {
    if (index.unique) specs.push(Object.keys(index.fields));
  }
  if (!specs.length) return;
  const rows = await readCollection(model.collection);
  for (const keys of specs) {
    let clash = false;
    for (const row of rows.values()) {
      if (String(row._id) !== String(data._id) && keys.every((key) => same(row[key], data[key]))) {
        clash = true;
        break;
      }
    }
    if (!clash) continue;
    const error = new Error('E11000 duplicate key');
    error.code = 11000;
    error.keyValue = Object.fromEntries(keys.map((key) => [key, data[key]]));
    throw error;
  }
}

/** Validates a tracked document and fills what the stored copy has, ready to write. */
async function prepareSave(state) {
  normalize(state.schema, state.data);
  await runHooks(state.proxy, state.schema);
  normalize(state.schema, state.data);
  const errors = {};
  validate(state.schema, state.data, errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  if (!state.isNew) {
    const stored = (await readCollection(state.model.collection)).get(String(state.data._id));
    if (stored) {
      for (const key of hiddenNames(state.schema)) {
        if (state.data[key] === undefined && stored[key] !== undefined) state.data[key] = stored[key];
      }
      if (!state.data.createdAt && stored.createdAt) state.data.createdAt = new Date(stored.createdAt);
    }
  }
  await assertUnique(state.model, state.data);
  if (state.schema.options?.timestamps) state.data.updatedAt = new Date();
}

async function saveDocument(state) {
  if (!state.model) return state.proxy;
  return locked(state.model.collection, async () => {
    await prepareSave(state);
    await persist(state.model.collection, state.data);
    state.isNew = false;
    state.modified = false;
    return state.proxy;
  });
}

function plainFilter(filter) {
  const data = {};
  for (const [key, value] of Object.entries(filter || {})) {
    if (key.startsWith('$')) continue;
    if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof RegExp) && !Array.isArray(value)) continue;
    data[key] = value;
  }
  return data;
}

function applyUpdate(data, update, isNew) {
  const operators = Object.keys(update || {}).filter((key) => key.startsWith('$'));
  if (!operators.length) {
    Object.assign(data, update);
    return;
  }
  if (update.$set) Object.assign(data, update.$set);
  if (isNew && update.$setOnInsert) Object.assign(data, update.$setOnInsert);
  if (update.$inc) {
    for (const [key, amount] of Object.entries(update.$inc)) data[key] = (Number(data[key]) || 0) + amount;
  }
  if (update.$addToSet) {
    for (const [key, value] of Object.entries(update.$addToSet)) {
      const list = Array.isArray(data[key]) ? data[key] : [];
      const next = idValue(value);
      if (!list.some((item) => same(item, next))) list.push(next);
      data[key] = list;
    }
  }
  if (update.$pull) {
    for (const [key, condition] of Object.entries(update.$pull)) {
      const list = Array.isArray(data[key]) ? data[key] : [];
      data[key] = list.filter((item) => {
        if (condition && typeof condition === 'object' && !(condition instanceof Date) && !Array.isArray(condition)) {
          return !Object.entries(condition).every(([field, expected]) => same(item?.[field], expected));
        }
        return !same(item, condition);
      });
    }
  }
}


function refFor(schema, key) {
  const field = schema.fields.get(key);
  if (!field) return null;
  if (field.kind === 'scalar') return field.ref;
  if (field.kind === 'array' && field.of?.kind === 'scalar') return field.of.ref;
  if (field.kind === 'array' && field.of?.ref) return field.of.ref;
  return null;
}

async function attachPopulate(state, populates) {
  for (const spec of populates || []) {
    const ref = refFor(state.schema, spec.path);
    const Related = ref ? registry.get(ref) : null;
    const value = state.data[spec.path];
    if (!Related) continue;
    const related = await readCollection(Related.collection);
    const lookup = (id) => {
      const key = scalarId(idValue(id));
      const found = key == null ? null : related.get(key);
      return found ? projectPlain(plainFrom(Related.schema, revived(Related, found)), spec.select) : null;
    };
    if (Array.isArray(value)) {
      state.populated[spec.path] = value.map(lookup);
    } else if (value) {
      state.populated[spec.path] = lookup(value);
    } else {
      state.populated[spec.path] = null;
    }
  }
}

class Query {
  constructor(model, filter, mode) {
    this.model = model;
    this.filter = filter || {};
    this.mode = mode;
    this._sort = null;
    this._limit = null;
    this._select = null;
    this._lean = false;
    this._populate = [];
  }

  select(value) {
    this._select = value;
    return this;
  }

  sort(value) {
    this._sort = value;
    return this;
  }

  limit(value) {
    this._limit = value;
    return this;
  }

  lean() {
    this._lean = true;
    return this;
  }

  populate(pathName, fields) {
    if (pathName && typeof pathName === 'object') this._populate.push(pathName);
    else this._populate.push({ path: pathName, select: fields });
    return this;
  }

  async exec() {
    const firstOnly = this.mode === 'one' && !this._sort;
    // Match and sort the stored rows (dates are ISO strings, which sort in time
    // order), and copy only the rows that are returned.
    let rows = await matchingRaw(this.model, this.filter, firstOnly);
    if (this._sort) rows.sort((left, right) => compareSort(left, right, this._sort));
    if (this.mode === 'one') rows = rows.slice(0, 1);
    if (this._limit != null) rows = rows.slice(0, this._limit);
    const includeHidden = wantsHidden(this._select);
    const projected = selectionIncludes(this._select);
    // Without virtuals, a projection can drop unused fields before the copy.
    const projectFirst = projected && !Object.keys(this.model.schema.virtuals || {}).length;
    const output = [];
    for (const stored of rows) {
      if (this._lean || (projected && !includeHidden)) {
        const row = revived(this.model, projectFirst ? projectPlain(stored, this._select) : stored);
        let plain = plainFrom(this.model.schema, row);
        if (!includeHidden) {
          for (const key of hiddenNames(this.model.schema)) delete plain[key];
        }
        if (projected) plain = projectPlain(plain, this._select);
        output.push(plain);
        continue;
      }
      const doc = buildDocument(this.model, revived(this.model, stored), { isNew: false, includeHidden });
      await attachPopulate(doc.$state, this._populate);
      output.push(doc);
    }
    return this.mode === 'one' ? output[0] || null : output;
  }

  then(resolve, reject) {
    return this.exec().then(resolve, reject);
  }
}

function buildTracked(model, raw, options) {
  return buildDocument(model, raw, options);
}

class Model {
  constructor(name, schema) {
    this.modelName = name;
    this.schema = schema;
    this.collection = collectionName(name);
  }

  find(filter = {}) {
    return new Query(this, filter, 'many');
  }

  findOne(filter = {}) {
    return new Query(this, filter, 'one');
  }

  findById(id) {
    if (id == null || id === '') return Promise.resolve(null);
    return this.findOne({ _id: id });
  }

  async create(input) {
    const doc = buildTracked(this, input, { isNew: true, includeHidden: true });
    await doc.save();
    doc.$state.includeHidden = false;
    return doc;
  }

  insertMany(items) {
    return Promise.all((items || []).map((item) => this.create(item)));
  }

  async updateOne(filter, update, options = {}) {
    return this.findOneAndUpdate(filter, update, { ...options, new: false, returnDoc: false });
  }

  async updateMany(filter, update) {
    return locked(this.collection, async () => {
      const rows = (await matchingRaw(this, filter)).map((row) => revived(this, row));
      for (const row of rows) {
        applyUpdate(row, update, false);
        normalize(this.schema, row);
        if (this.schema.options?.timestamps) row.updatedAt = new Date();
      }
      await persistMany(this.collection, rows);
      return { modifiedCount: rows.length };
    });
  }

  /**
   * Runs several `{ updateOne: { filter, update } }` operations in one round trip.
   * Each update applies to the latest stored copy, like separate updateOne calls.
   */
  async bulkWrite(operations) {
    const ops = (operations || []).map((op) => op?.updateOne).filter(Boolean);
    if (!ops.length) return { modifiedCount: 0 };
    return locked(this.collection, async () => {
      const changed = new Map();
      for (const { filter, update } of ops) {
        const [match] = await matchingRaw(this, filter, true);
        if (!match) continue;
        const id = String(match._id);
        const data = changed.get(id) || revived(this, match);
        applyUpdate(data, update, false);
        normalize(this.schema, data);
        const errors = {};
        validate(this.schema, data, errors);
        if (Object.keys(errors).length) throw new ValidationError(errors);
        if (this.schema.options?.timestamps) data.updatedAt = new Date();
        changed.set(id, data);
      }
      await persistMany(this.collection, [...changed.values()]);
      return { modifiedCount: changed.size };
    });
  }

  async deleteOne(filter) {
    return locked(this.collection, async () => {
      const [row] = await matchingRaw(this, filter, true);
      if (!row) return { deletedCount: 0 };
      await removeStored(this.collection, row._id);
      return { deletedCount: 1 };
    });
  }

  async deleteMany(filter) {
    return locked(this.collection, async () => {
      const ids = (await matchingRaw(this, filter)).map((row) => row._id);
      await removeMany(this.collection, ids);
      return { deletedCount: ids.length };
    });
  }

  async findOneAndUpdate(filter, update, options = {}) {
    return locked(this.collection, async () => {
      const [match] = await matchingRaw(this, filter, true);
      const existing = match ? revived(this, match) : null;
      if (!existing && !options.upsert) return options.returnDoc === false ? { modifiedCount: 0 } : null;
      const isNew = !existing;
      const data = existing ? { ...existing } : { _id: newId(), ...plainFilter(filter) };
      if (isNew) applyDefaults(this.schema, data);
      applyUpdate(data, update, isNew);
      if (isNew && options.setDefaultsOnInsert) applyDefaults(this.schema, data);
      normalize(this.schema, data);
      const errors = {};
      validate(this.schema, data, errors);
      if (Object.keys(errors).length) throw new ValidationError(errors);
      await assertUnique(this, data);
      if (this.schema.options?.timestamps) data.updatedAt = new Date();
      await persist(this.collection, data);
      if (options.returnDoc === false) return { modifiedCount: 1, upsertedCount: isNew ? 1 : 0 };
      if (!options.new && !isNew) return buildTracked(this, existing, { isNew: false, includeHidden: wantsHidden(options.select) });
      if (!options.new && isNew) return null;
      return buildTracked(this, data, { isNew: false, includeHidden: true });
    });
  }

  async findOneAndDelete(filter) {
    return locked(this.collection, async () => {
      const [row] = await matchingRaw(this, filter, true);
      if (!row) return null;
      const existing = buildTracked(this, revived(this, row), { isNew: false, includeHidden: false });
      await removeStored(this.collection, row._id);
      return existing;
    });
  }

  async aggregate(pipeline) {
    // Stages read the stored rows directly; only the (small) result is copied.
    const stages = [...(pipeline || [])];
    const first = stages[0]?.$match ? stages.shift().$match : {};
    let docs = await matchingRaw(this, first);
    let raw = true;
    for (const stage of stages) {
      if (stage.$match) docs = docs.filter((doc) => matches(doc, stage.$match));
      else if (stage.$group) return groupRows(docs, stage.$group);
      else if (stage.$project) {
        docs = docs.map((doc) => revived(this, projectStage(doc, stage.$project)));
        raw = false;
      }
    }
    return raw ? docs.map((doc) => revived(this, doc)) : docs;
  }
}

function groupRows(docs, spec) {
  const expr = spec._id;
  const field = typeof expr === 'string' && expr.startsWith('$') ? expr.slice(1) : null;
  const counts = new Map();
  for (const doc of docs) {
    const key = field ? doc[field] : null;
    const mapKey = key == null ? '__null__' : String(key);
    const current = counts.get(mapKey) || { _id: key ?? null, count: 0 };
    current.count += 1;
    counts.set(mapKey, current);
  }
  return [...counts.values()];
}

function projectStage(doc, spec) {
  if (spec.interviews?.$map) {
    return {
      _id: doc._id,
      title: doc.title,
      companyName: doc.companyName,
      status: doc.status,
      resumes: doc.resumes || [],
      interviews: (doc.interviews || []).map((interview) => ({
        _id: interview._id,
        date: interview.date,
        startsAt: interview.startsAt,
        endsAt: interview.endsAt,
        type: interview.type || '',
        format: interview.format || '',
        interviewers: interview.interviewers || [],
        hasConversation: (interview.conversation || []).some((entry) => String(entry?.message || '').trim().length > 0),
      })),
    };
  }
  const out = {};
  if (spec._id !== 0) out._id = doc._id;
  for (const [key, value] of Object.entries(spec)) {
    if (key === '_id') continue;
    if (value === 1) out[key] = doc[key];
  }
  return out;
}

function model(name, schema) {
  const instance = new Model(name, schema);
  registry.set(name, instance);
  return new Proxy(instance, {
    get(target, prop, receiver) {
      if (Reflect.has(target, prop) || prop === 'then') return Reflect.get(target, prop, receiver);
      const stat = schema.statics?.[prop];
      if (typeof stat === 'function') return stat.bind(target);
      return stat;
    },
  });
}

async function connect(url, authToken) {
  if (!url) throw new Error('A Turso database URL is required');
  if ((url.startsWith('libsql:') || url.startsWith('https:')) && !authToken) {
    throw new Error('TURSO_AUTH_TOKEN is required for the Turso database');
  }
  if (url.startsWith('file:')) {
    const filePath = url.slice('file:'.length);
    await mkdir(path.dirname(filePath), { recursive: true });
  }
  if (client?.close) await client.close();
  client = createClient(authToken ? { url, authToken } : { url });
  await client.execute(`CREATE TABLE IF NOT EXISTS documents (
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    doc TEXT NOT NULL,
    PRIMARY KEY (collection, id)
  )`);
  cache.clear();
  await preload();
}

/** Loads every collection in one round trip, so the first request on each page does not wait on Turso. */
async function preload() {
  const result = await client.execute('SELECT collection, id, doc FROM documents');
  const loaded = new Map();
  for (const row of result.rows) {
    const name = String(row.collection);
    if (!loaded.has(name)) loaded.set(name, new Map());
    const doc = JSON.parse(row.doc);
    loaded.get(name).set(String(doc._id ?? row.id), doc);
  }
  for (const [name, rows] of loaded) cache.set(name, rows);
  for (const registered of registry.values()) {
    if (!cache.has(registered.collection)) cache.set(registered.collection, new Map());
  }
}

async function disconnect() {
  cache.clear();
  if (client?.close) await client.close();
  client = null;
}

export async function replaceCollection(name, docs) {
  if (!client) throw new Error('Database is not connected');
  await client.execute({ sql: 'DELETE FROM documents WHERE collection = ?', args: [name] });
  cache.delete(name);
  const statements = docs.map((doc) => {
    const id = String(doc._id);
    return {
      sql: 'INSERT INTO documents (collection, id, doc) VALUES (?, ?, ?)',
      args: [name, id, JSON.stringify({ ...doc, _id: id })],
    };
  });
  for (let start = 0; start < statements.length; start += 200) {
    await client.batch(statements.slice(start, start + 200), 'write');
  }
  cache.delete(name);
}

const mongoose = {
  Schema,
  model,
  connect,
  disconnect,
  set() {},
  Error: { ValidationError, CastError },
  isValidObjectId,
};

export default mongoose;
export { model, connect, disconnect };
