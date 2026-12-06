import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreEntry, resolve, dependents } from '../public/bracket.js';

// Higher seed (lower number) wins every game, by 28-14.
const chalk = {
  'R1-1': { top: 28, bottom: 14 }, 'R1-2': { top: 28, bottom: 14 },
  'R1-3': { top: 28, bottom: 14 }, 'R1-4': { top: 28, bottom: 14 },
  'QF-1': { top: 28, bottom: 14 }, 'QF-2': { top: 28, bottom: 14 },
  'QF-3': { top: 28, bottom: 14 }, 'QF-4': { top: 28, bottom: 14 },
  'SF-1': { top: 28, bottom: 14 }, 'SF-2': { top: 28, bottom: 14 },
  NC: { top: 28, bottom: 14 },
};

test('chalk bracket resolves to the 1 seed as champion', () => {
  assert.equal(resolve(chalk).NC.winner, 1);
  assert.equal(resolve(chalk)['SF-2'].winner, 2);
});

test('perfect bracket scores 280 with zero tiebreak error', () => {
  const s = scoreEntry(chalk, chalk);
  assert.equal(s.points, 4 * 10 + 4 * 20 + 2 * 40 + 80);
  assert.equal(s.correct, 11);
  assert.equal(s.scoreError, 0);
});

test('scoring with partial results, upset and eliminated picks', () => {
  // 9 beats 8 in reality, 31-27
  const results = { 'R1-1': { top: 27, bottom: 31 } };
  const s = scoreEntry(chalk, results);
  assert.equal(s.points, 0);
  assert.equal(s.games['R1-1'].status, 'wrong');
  // error: predicted 28-14 (W-L), actual 31-27 -> 3 + 13
  assert.equal(s.scoreError, 16);
  // entry still has 1 seed alive everywhere else; only R1-1 lost
  assert.equal(s.potential, 280 - 10);
});

test('busted picks lose potential', () => {
  // 1 seed loses in QF-1 to the 8 seed
  const results = { 'R1-1': { top: 28, bottom: 14 }, 'QF-1': { top: 10, bottom: 20 } };
  const s = scoreEntry(chalk, results);
  assert.equal(s.points, 10);
  assert.equal(s.games['SF-1'].status, 'busted');
  assert.equal(s.games.NC.status, 'busted');
  assert.equal(s.potential, 280 - 20 - 40 - 80);
});

test('dependents are transitive', () => {
  assert.deepEqual(dependents('R1-1').sort(), ['NC', 'QF-1', 'SF-1']);
  assert.deepEqual(dependents('NC'), []);
});
