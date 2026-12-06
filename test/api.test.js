// API tests against a real Postgres database. They run only when TEST_DATABASE_URL is set,
// and they delete everything in cfp_settings and cfp_entries there, so use a throwaway database:
//   createdb cfp_test && TEST_DATABASE_URL=postgres://localhost/cfp_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';

const DB = process.env.TEST_DATABASE_URL;
const skip = DB ? false : 'set TEST_DATABASE_URL to run the API tests';

let base, server, app, pgPool;
const ADMIN = 'test-admin';

const chalk = Object.fromEntries(
  ['R1-1', 'R1-2', 'R1-3', 'R1-4', 'QF-1', 'QF-2', 'QF-3', 'QF-4', 'SF-1', 'SF-2', 'NC'].map((id) => [id, { top: 28, bottom: 14 }]),
);
const teams = Object.fromEntries(
  ['Georgia', 'Utah', 'Notre Dame', 'Wake Forest', 'Texas', 'Tennessee', 'Miami', 'BYU', 'Indiana', 'Texas Tech', 'Iowa', 'Boise State']
    .map((t, i) => [i + 1, t]),
);

async function api(path, { method = 'GET', body, admin } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers['x-admin-password'] = ADMIN;
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
}

before(async () => {
  if (skip) return;
  process.env.DATABASE_URL = DB;
  process.env.ADMIN_PASSWORD = ADMIN;
  const pg = (await import('pg')).default;
  pgPool = new pg.Pool({ connectionString: DB });
  await pgPool.query('DROP TABLE IF EXISTS cfp_settings, cfp_entries');
  app = await import('../app.js');
  server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});

after(async () => {
  if (skip) return;
  await new Promise((r) => server.close(r));
  await app.closeDb();
  await pgPool.end();
});

test('creates the tables and reports an empty pool', { skip }, async () => {
  const { status, body } = await api('/api/state');
  assert.equal(status, 200);
  assert.equal(body.entryCount, 0);
  assert.equal(body.teamsReady, false);
  assert.equal(body.lockAt, '2026-12-19T01:00:00.000Z');
});

test('picks are refused until the bracket is set', { skip }, async () => {
  const r = await api('/api/entries', { method: 'PUT', body: { name: 'Ann', pin: '1234', picks: chalk } });
  assert.equal(r.status, 403);
});

test('admin sets the bracket; wrong password is rejected', { skip }, async () => {
  assert.equal((await api('/api/admin/bracket', { method: 'PUT', body: { teams } })).status, 401);
  assert.equal((await api('/api/admin/bracket', { method: 'PUT', admin: true, body: { teams, labels: { NC: 'Las Vegas' } } })).status, 200);
  const { body } = await api('/api/state');
  assert.equal(body.teamsReady, true);
  assert.equal(body.teams['1'], 'Georgia');
  assert.equal(body.labels.NC, 'Las Vegas');
});

test('saves, protects and updates an entry by name and PIN', { skip }, async () => {
  const created = await api('/api/entries', { method: 'PUT', body: { name: 'Ann', pin: '1234', picks: chalk } });
  assert.equal(created.status, 201);
  assert.equal(created.body.updated, false);

  const taken = await api('/api/entries', { method: 'PUT', body: { name: 'ann', pin: '9999', picks: chalk } });
  assert.equal(taken.status, 401);

  const upset = { ...chalk, NC: { top: 10, bottom: 31 } };
  const updated = await api('/api/entries', { method: 'PUT', body: { name: 'ANN', pin: '1234', picks: upset } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.id, created.body.id);

  const login = await api('/api/entries/login', { method: 'POST', body: { name: 'ann', pin: '1234' } });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.picks.NC, { top: 10, bottom: 31 });
  assert.equal((await api('/api/entries/login', { method: 'POST', body: { name: 'Ann', pin: '0000' } })).status, 401);
});

test('rejects incomplete or tied picks', { skip }, async () => {
  const { NC: _drop, ...missing } = chalk;
  assert.equal((await api('/api/entries', { method: 'PUT', body: { name: 'Bo', pin: '1234', picks: missing } })).status, 400);
  const tie = { ...chalk, 'R1-1': { top: 20, bottom: 20 } };
  assert.equal((await api('/api/entries', { method: 'PUT', body: { name: 'Bo', pin: '1234', picks: tie } })).status, 400);
});

test('results drive the leaderboard; champions stay hidden before the lock', { skip }, async () => {
  await api('/api/entries', { method: 'PUT', body: { name: 'Cy', pin: '1234', picks: chalk } });
  const results = { 'R1-1': { top: 28, bottom: 14 }, 'R1-2': { top: 3, bottom: 30 } };
  assert.equal((await api('/api/admin/results', { method: 'PUT', admin: true, body: { results } })).status, 200);

  const { body } = await api('/api/leaderboard');
  assert.equal(body.locked, false);
  assert.deepEqual(body.rows.map((r) => [r.name, r.points, r.rank]), [['Ann', 10, 1], ['Cy', 10, 1]]);
  assert.ok(body.rows.every((r) => r.champion === null));
  assert.equal((await api(`/api/entries/${body.rows[0].id}`)).status, 403);
});

test('after the lock, picks close and brackets become public', { skip }, async () => {
  assert.equal((await api('/api/admin/lock', { method: 'PUT', admin: true, body: { lockAt: '2020-01-01T00:00:00Z' } })).status, 200);
  assert.equal((await api('/api/entries', { method: 'PUT', body: { name: 'Dee', pin: '1234', picks: chalk } })).status, 403);

  const { body } = await api('/api/leaderboard');
  assert.equal(body.locked, true);
  const cy = body.rows.find((r) => r.name === 'Cy');
  assert.equal(cy.champion, 1);
  const entry = await api(`/api/entries/${cy.id}`);
  assert.equal(entry.status, 200);
  assert.equal(entry.body.score.points, 10);
});

test('admin lists and deletes entries', { skip }, async () => {
  const { body } = await api('/api/admin/entries', { admin: true });
  assert.deepEqual(body.rows.map((r) => r.name), ['Ann', 'Cy']);
  assert.equal((await api(`/api/admin/entries/${body.rows[0].id}`, { method: 'DELETE', admin: true })).status, 200);
  assert.equal((await api('/api/state')).body.entryCount, 1);
});

test('handles the Vercel rewrite and a pre-parsed body', { skip }, async () => {
  // Vercel sends /api/entries/login as /api/index?__path=entries/login with req.body already parsed.
  const req = Object.assign(Readable.from([]), {
    method: 'POST',
    url: '/api/index?__path=entries/login',
    headers: {},
    body: { name: 'Cy', pin: '1234' },
  });
  const out = await new Promise((resolve) => {
    const res = {
      headersSent: false,
      writeHead(status) { this.status = status; this.headersSent = true; },
      end(data) { resolve({ status: this.status, body: JSON.parse(data) }); },
    };
    app.handle(req, res);
  });
  assert.equal(out.status, 200);
  assert.equal(out.body.name, 'Cy');
});
