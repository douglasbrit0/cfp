// Request handler for the pool: JSON API + static files, with Postgres storage.
// Used by server.js locally and by api/index.js on Vercel.
import { readFile } from 'node:fs/promises';
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  GAMES, ROUNDS, SEEDS, MAX_SCORE, resolve, scoreEntry,
} from './public/bracket.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// First Round kicks off Fri Dec 18, 2026, 8:00 p.m. ET. Changeable from the admin page.
const DEFAULT_LOCK_AT = '2026-12-19T01:00:00.000Z';

// ---------- database ----------
// Same tables the Retool admin dashboard reads: cfp_settings (key -> JSON) and cfp_entries.
let pool = null;
function db() {
  if (!process.env.DATABASE_URL) throw new HttpError(503, 'The server has no database. Set the DATABASE_URL environment variable.');
  // One connection per instance is plenty for a pool this size, and keeps serverless instances
  // from using up the database's connection limit.
  pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, idleTimeoutMillis: 10_000 });
  return pool;
}

let schemaReady = null;
async function query(sql, params) {
  schemaReady ??= db().query(`
    CREATE TABLE IF NOT EXISTS cfp_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
    CREATE TABLE IF NOT EXISTS cfp_entries (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      picks JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cfp_entries_name_lower ON cfp_entries (lower(name));
  `).catch((err) => { schemaReady = null; throw err; });
  await schemaReady;
  return (await db().query(sql, params)).rows;
}

async function getSettings() {
  const rows = await query('SELECT key, value FROM cfp_settings');
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    teams: s.teams ?? {},
    labels: s.labels ?? {},
    results: s.results ?? {},
    lockAt: s.lockAt ?? DEFAULT_LOCK_AT,
  };
}
const setSetting = (key, value) => query(
  'INSERT INTO cfp_settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
  [key, JSON.stringify(value)],
);

const isLocked = (lockAt) => Date.now() >= Date.parse(lockAt);
const teamsReady = (teams) => {
  for (let s = 1; s <= SEEDS; s++) if (!teams[s]?.trim()) return false;
  return true;
};
const findByName = async (name) => (await query('SELECT * FROM cfp_entries WHERE lower(name) = lower($1)', [name]))[0];

// ---------- helpers ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(data);
}

async function readJson(req) {
  // Some hosts (Vercel) parse the body before the handler runs.
  if (req.body !== undefined) {
    if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
      try { return req.body.length ? JSON.parse(req.body.toString('utf8')) : {}; }
      catch { throw new HttpError(400, 'Invalid JSON'); }
    }
    return req.body ?? {};
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'Invalid JSON'); }
}

function hashPin(pin, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(pin, salt, 32).toString('hex')}`;
}
function checkPin(pin, stored) {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = scryptSync(pin, salt, 32);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === candidate.length && timingSafeEqual(candidate, expected);
}

const sha = (s) => createHash('sha256').update(s).digest();
function requireAdmin(req) {
  if (!ADMIN_PASSWORD) throw new HttpError(503, 'Admin is disabled. Set the ADMIN_PASSWORD environment variable.');
  const given = String(req.headers['x-admin-password'] || '');
  if (!timingSafeEqual(sha(given), sha(ADMIN_PASSWORD))) throw new HttpError(401, 'Wrong admin password');
}

// Simple brute-force protection for PINs: 8 failures per name -> 15 minute cooldown.
// Kept in memory, so on serverless hosts it is per instance.
const failures = new Map();
function guardLogin(name) {
  const f = failures.get(name.toLowerCase());
  if (f && f.until > Date.now()) throw new HttpError(429, 'Too many wrong PINs. Try again in 15 minutes.');
}
function recordFailure(name) {
  const key = name.toLowerCase();
  const f = failures.get(key) || { count: 0, until: 0 };
  f.count++;
  if (f.count >= 8) { f.until = Date.now() + 15 * 60_000; f.count = 0; }
  failures.set(key, f);
}

function cleanName(name) {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (n.length < 1 || n.length > 40) throw new HttpError(400, 'Name must be 1–40 characters');
  return n;
}
function cleanPin(pin) {
  const p = String(pin ?? '');
  if (p.length < 4 || p.length > 64) throw new HttpError(400, 'PIN must be at least 4 characters');
  return p;
}

/** Validate a gameId -> {top, bottom} map. Blank games are skipped unless requireComplete. */
function cleanScores(input, requireComplete) {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Invalid scores');
  const out = {};
  for (const g of GAMES) {
    const s = input[g.id];
    const blank = (v) => v === null || v === undefined || v === '';
    if (!s || (blank(s.top) && blank(s.bottom))) {
      if (requireComplete) throw new HttpError(400, `Enter a score for ${g.label}`);
      continue;
    }
    const top = Number(s.top), bottom = Number(s.bottom);
    const ok = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_SCORE;
    if (blank(s.top) || blank(s.bottom) || !ok(top) || !ok(bottom)) {
      throw new HttpError(400, `Enter both scores (0–${MAX_SCORE}) for ${g.label}`);
    }
    if (top === bottom) throw new HttpError(400, `No ties in college football: fix ${g.label}`);
    out[g.id] = { top, bottom };
  }
  const r = resolve(out);
  for (const id of Object.keys(out)) {
    if (!r[id].top || !r[id].bottom) {
      throw new HttpError(400, `${GAMES.find((g) => g.id === id).label} needs both teams decided first`);
    }
  }
  return out;
}

async function leaderboard({ results, lockAt }) {
  const locked = isLocked(lockAt);
  const rows = (await query('SELECT id, name, picks FROM cfp_entries')).map((e) => {
    const s = scoreEntry(e.picks, results);
    return {
      id: e.id,
      name: e.name,
      points: s.points,
      potential: s.potential,
      correct: s.correct,
      decided: s.decided,
      scoreError: s.scoreError,
      champion: locked ? s.champion : null,
    };
  });
  rows.sort((a, b) => b.points - a.points || a.scoreError - b.scoreError || a.name.localeCompare(b.name));
  let rank = 0;
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (!prev || prev.points !== r.points || prev.scoreError !== r.scoreError) rank = i + 1;
    r.rank = rank;
  });
  return rows;
}

// ---------- routes ----------
async function handleApi(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  let m;

  if (route === 'GET /api/state') {
    const s = await getSettings();
    const [{ n }] = await query('SELECT COUNT(*)::int AS n FROM cfp_entries');
    return send(res, 200, {
      rounds: ROUNDS,
      teams: s.teams,
      labels: s.labels,
      results: s.results,
      lockAt: s.lockAt,
      locked: isLocked(s.lockAt),
      teamsReady: teamsReady(s.teams),
      entryCount: n,
      now: new Date().toISOString(),
    });
  }

  if (route === 'GET /api/leaderboard') {
    const s = await getSettings();
    return send(res, 200, { locked: isLocked(s.lockAt), rows: await leaderboard(s) });
  }

  if (route === 'POST /api/entries/login') {
    const body = await readJson(req);
    const name = cleanName(body.name);
    const pin = cleanPin(body.pin);
    guardLogin(name);
    const row = await findByName(name);
    if (!row) throw new HttpError(404, 'No entry with that name');
    if (!checkPin(pin, row.pin_hash)) { recordFailure(name); throw new HttpError(401, 'Wrong PIN'); }
    return send(res, 200, { id: row.id, name: row.name, picks: row.picks });
  }

  if (route === 'PUT /api/entries') {
    const s = await getSettings();
    if (isLocked(s.lockAt)) throw new HttpError(403, 'Picks are locked');
    if (!teamsReady(s.teams)) throw new HttpError(403, 'The bracket has not been set yet');
    const body = await readJson(req);
    const name = cleanName(body.name);
    const pin = cleanPin(body.pin);
    const picks = cleanScores(body.picks, true);
    guardLogin(name);
    const existing = await findByName(name);
    if (existing) {
      if (!checkPin(pin, existing.pin_hash)) {
        recordFailure(name);
        throw new HttpError(401, 'That name is taken. If it is yours, enter the right PIN.');
      }
      await query('UPDATE cfp_entries SET picks = $1::jsonb, updated_at = now() WHERE id = $2', [JSON.stringify(picks), existing.id]);
      return send(res, 200, { id: existing.id, name: existing.name, updated: true });
    }
    const inserted = await query(
      'INSERT INTO cfp_entries (name, pin_hash, picks) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING RETURNING id',
      [name, hashPin(pin), JSON.stringify(picks)],
    );
    // Lost a race with someone saving the same name at the same moment.
    if (!inserted.length) throw new HttpError(409, 'That name was just taken. Try again.');
    return send(res, 201, { id: inserted[0].id, name, updated: false });
  }

  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/entries\/(\d+)$/))) {
    const s = await getSettings();
    if (!isLocked(s.lockAt)) throw new HttpError(403, 'Brackets are hidden until picks lock');
    const row = (await query('SELECT id, name, picks FROM cfp_entries WHERE id = $1', [Number(m[1])]))[0];
    if (!row) throw new HttpError(404, 'Entry not found');
    return send(res, 200, { id: row.id, name: row.name, picks: row.picks, score: scoreEntry(row.picks, s.results) });
  }

  // ----- admin -----
  if (route === 'POST /api/admin/verify') {
    requireAdmin(req);
    return send(res, 200, { ok: true });
  }

  if (route === 'PUT /api/admin/bracket') {
    requireAdmin(req);
    const body = await readJson(req);
    const teams = {};
    for (let s = 1; s <= SEEDS; s++) {
      const t = String(body.teams?.[s] ?? '').trim().slice(0, 40);
      if (t) teams[s] = t;
    }
    const labels = {};
    for (const g of GAMES) {
      const l = String(body.labels?.[g.id] ?? '').trim().slice(0, 80);
      if (l) labels[g.id] = l;
    }
    await setSetting('teams', teams);
    await setSetting('labels', labels);
    return send(res, 200, { ok: true });
  }

  if (route === 'PUT /api/admin/results') {
    requireAdmin(req);
    const body = await readJson(req);
    await setSetting('results', cleanScores(body.results, false));
    return send(res, 200, { ok: true });
  }

  if (route === 'PUT /api/admin/lock') {
    requireAdmin(req);
    const body = await readJson(req);
    const t = Date.parse(body.lockAt);
    if (Number.isNaN(t)) throw new HttpError(400, 'Invalid date');
    await setSetting('lockAt', new Date(t).toISOString());
    return send(res, 200, { ok: true });
  }

  if (route === 'GET /api/admin/entries') {
    requireAdmin(req);
    const rows = await query('SELECT id, name, created_at, updated_at FROM cfp_entries ORDER BY created_at');
    return send(res, 200, { rows });
  }

  if (req.method === 'DELETE' && (m = url.pathname.match(/^\/api\/admin\/entries\/(\d+)$/))) {
    requireAdmin(req);
    await query('DELETE FROM cfp_entries WHERE id = $1', [Number(m[1])]);
    return send(res, 200, { ok: true });
  }

  throw new HttpError(404, 'Not found');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    throw new HttpError(404, 'Not found');
  }
}

/** Handles one request. Works as a Node http handler and as a Vercel function. */
export async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // On Vercel, /api/* is rewritten to the one function with the original path in ?__path.
  const rewritten = url.searchParams.get('__path');
  if (rewritten !== null) {
    url.pathname = `/api/${rewritten}`;
    url.searchParams.delete('__path');
  }
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') await serveStatic(req, res, url);
    else throw new HttpError(405, 'Method not allowed');
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Server error' : err.message });
  }
}

export async function closeDb() {
  await pool?.end();
  pool = null;
  schemaReady = null;
}
