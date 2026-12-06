import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { scryptSync, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GAMES, ROUNDS, SEEDS, MAX_SCORE, resolve, scoreEntry,
} from './public/bracket.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'cfp.db');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
// First Round kicks off Fri Dec 18, 2026, 8:00 p.m. ET. Changeable from the admin page.
const DEFAULT_LOCK_AT = '2026-12-19T01:00:00.000Z';

// ---------- database ----------
await mkdir(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pin_hash TEXT NOT NULL,
    picks TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

const getSetting = (key, fallback) => {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
};
const setSetting = (key, value) => {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
};

const getTeams = () => getSetting('teams', {});
const getLabels = () => getSetting('labels', {});
const getResults = () => getSetting('results', {});
const getLockAt = () => getSetting('lockAt', DEFAULT_LOCK_AT);
const isLocked = () => Date.now() >= Date.parse(getLockAt());
const teamsReady = (teams = getTeams()) => {
  for (let s = 1; s <= SEEDS; s++) if (!teams[s]?.trim()) return false;
  return true;
};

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
  const candidate = scryptSync(pin, salt, 32);
  return timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}

const sha = (s) => createHash('sha256').update(s).digest();
function requireAdmin(req) {
  if (!ADMIN_PASSWORD) throw new HttpError(503, 'Admin is disabled. Set the ADMIN_PASSWORD environment variable.');
  const given = String(req.headers['x-admin-password'] || '');
  if (!timingSafeEqual(sha(given), sha(ADMIN_PASSWORD))) throw new HttpError(401, 'Wrong admin password');
}

// Simple brute-force protection for PINs: 8 failures per name -> 15 minute cooldown.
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

function leaderboard() {
  const results = getResults();
  const locked = isLocked();
  const rows = db.prepare('SELECT id, name, picks, updated_at FROM entries').all().map((e) => {
    const s = scoreEntry(JSON.parse(e.picks), results);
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
    const teams = getTeams();
    return send(res, 200, {
      rounds: ROUNDS,
      teams,
      labels: getLabels(),
      results: getResults(),
      lockAt: getLockAt(),
      locked: isLocked(),
      teamsReady: teamsReady(teams),
      entryCount: db.prepare('SELECT COUNT(*) AS n FROM entries').get().n,
      now: new Date().toISOString(),
    });
  }

  if (route === 'GET /api/leaderboard') {
    return send(res, 200, { locked: isLocked(), rows: leaderboard() });
  }

  if (route === 'POST /api/entries/login') {
    const body = await readJson(req);
    const name = cleanName(body.name);
    const pin = cleanPin(body.pin);
    guardLogin(name);
    const row = db.prepare('SELECT * FROM entries WHERE name = ?').get(name);
    if (!row) throw new HttpError(404, 'No entry with that name');
    if (!checkPin(pin, row.pin_hash)) { recordFailure(name); throw new HttpError(401, 'Wrong PIN'); }
    return send(res, 200, { id: row.id, name: row.name, picks: JSON.parse(row.picks) });
  }

  if (route === 'PUT /api/entries') {
    if (isLocked()) throw new HttpError(403, 'Picks are locked');
    if (!teamsReady()) throw new HttpError(403, 'The bracket has not been set yet');
    const body = await readJson(req);
    const name = cleanName(body.name);
    const pin = cleanPin(body.pin);
    const picks = cleanScores(body.picks, true);
    guardLogin(name);
    const now = new Date().toISOString();
    const existing = db.prepare('SELECT * FROM entries WHERE name = ?').get(name);
    if (existing) {
      if (!checkPin(pin, existing.pin_hash)) {
        recordFailure(name);
        throw new HttpError(401, 'That name is taken. If it is yours, enter the right PIN.');
      }
      db.prepare('UPDATE entries SET picks = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(picks), now, existing.id);
      return send(res, 200, { id: existing.id, name: existing.name, updated: true });
    }
    const info = db.prepare('INSERT INTO entries (name, pin_hash, picks, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, hashPin(pin), JSON.stringify(picks), now, now);
    return send(res, 201, { id: Number(info.lastInsertRowid), name, updated: false });
  }

  if (req.method === 'GET' && (m = url.pathname.match(/^\/api\/entries\/(\d+)$/))) {
    if (!isLocked()) throw new HttpError(403, 'Brackets are hidden until picks lock');
    const row = db.prepare('SELECT id, name, picks FROM entries WHERE id = ?').get(Number(m[1]));
    if (!row) throw new HttpError(404, 'Entry not found');
    const picks = JSON.parse(row.picks);
    return send(res, 200, { id: row.id, name: row.name, picks, score: scoreEntry(picks, getResults()) });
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
    setSetting('teams', teams);
    setSetting('labels', labels);
    return send(res, 200, { ok: true });
  }

  if (route === 'PUT /api/admin/results') {
    requireAdmin(req);
    const body = await readJson(req);
    setSetting('results', cleanScores(body.results, false));
    return send(res, 200, { ok: true });
  }

  if (route === 'PUT /api/admin/lock') {
    requireAdmin(req);
    const body = await readJson(req);
    const t = Date.parse(body.lockAt);
    if (Number.isNaN(t)) throw new HttpError(400, 'Invalid date');
    setSetting('lockAt', new Date(t).toISOString());
    return send(res, 200, { ok: true });
  }

  if (route === 'GET /api/admin/entries') {
    requireAdmin(req);
    const rows = db.prepare('SELECT id, name, created_at, updated_at FROM entries ORDER BY created_at').all();
    return send(res, 200, { rows });
  }

  if (req.method === 'DELETE' && (m = url.pathname.match(/^\/api\/admin\/entries\/(\d+)$/))) {
    requireAdmin(req);
    db.prepare('DELETE FROM entries WHERE id = ?').run(Number(m[1]));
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

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') await serveStatic(req, res, url);
    else throw new HttpError(405, 'Method not allowed');
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) send(res, status, { error: status === 500 ? 'Server error' : err.message });
  }
});

server.listen(PORT, () => {
  console.log(`CFP Predictor running on http://localhost:${PORT}`);
  if (!ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD is not set, so the admin page is disabled.');
});
