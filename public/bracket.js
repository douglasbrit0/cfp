// Shared bracket definition + scoring. Imported by both the server and the browser.

export const SEEDS = 12;
export const MAX_SCORE = 199;

// Points for picking the correct winner of a game in each round.
export const ROUNDS = [
  { id: 'R1', name: 'First Round', points: 10 },
  { id: 'QF', name: 'Quarterfinals', points: 20 },
  { id: 'SF', name: 'Semifinals', points: 40 },
  { id: 'NC', name: 'National Championship', points: 80 },
];

// 12-team bracket: seeds 1-4 get byes. No reseeding.
// Games must stay in topological order (feeders before the games they feed).
export const GAMES = [
  { id: 'R1-1', round: 'R1', label: 'First Round · 8 vs 9', top: { seed: 8 }, bottom: { seed: 9 } },
  { id: 'R1-2', round: 'R1', label: 'First Round · 5 vs 12', top: { seed: 5 }, bottom: { seed: 12 } },
  { id: 'R1-3', round: 'R1', label: 'First Round · 7 vs 10', top: { seed: 7 }, bottom: { seed: 10 } },
  { id: 'R1-4', round: 'R1', label: 'First Round · 6 vs 11', top: { seed: 6 }, bottom: { seed: 11 } },
  { id: 'QF-1', round: 'QF', label: 'Quarterfinal 1', top: { seed: 1 }, bottom: { winner: 'R1-1' } },
  { id: 'QF-2', round: 'QF', label: 'Quarterfinal 2', top: { seed: 4 }, bottom: { winner: 'R1-2' } },
  { id: 'QF-3', round: 'QF', label: 'Quarterfinal 3', top: { seed: 2 }, bottom: { winner: 'R1-3' } },
  { id: 'QF-4', round: 'QF', label: 'Quarterfinal 4', top: { seed: 3 }, bottom: { winner: 'R1-4' } },
  { id: 'SF-1', round: 'SF', label: 'Semifinal 1', top: { winner: 'QF-1' }, bottom: { winner: 'QF-2' } },
  { id: 'SF-2', round: 'SF', label: 'Semifinal 2', top: { winner: 'QF-3' }, bottom: { winner: 'QF-4' } },
  { id: 'NC', round: 'NC', label: 'National Championship', top: { winner: 'SF-1' }, bottom: { winner: 'SF-2' } },
];

export const GAME_BY_ID = Object.fromEntries(GAMES.map((g) => [g.id, g]));
export const ROUND_BY_ID = Object.fromEntries(ROUNDS.map((r) => [r.id, r]));

const isScore = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_SCORE;

/** 'top' | 'bottom' | null for a {top, bottom} scoreline. Ties and blanks give null. */
export function sideWinner(s) {
  if (!s || !isScore(s.top) || !isScore(s.bottom) || s.top === s.bottom) return null;
  return s.top > s.bottom ? 'top' : 'bottom';
}

/**
 * Walk the bracket given a map of gameId -> {top, bottom} scores.
 * Teams are identified by seed number. Returns gameId -> {top, bottom, side, winner, loser}.
 */
export function resolve(scores = {}) {
  const out = {};
  for (const g of GAMES) {
    const slot = (s) => s.seed ?? out[s.winner]?.winner ?? null;
    const top = slot(g.top);
    const bottom = slot(g.bottom);
    const side = top && bottom ? sideWinner(scores[g.id]) : null;
    out[g.id] = {
      top,
      bottom,
      side,
      winner: side ? (side === 'top' ? top : bottom) : null,
      loser: side ? (side === 'top' ? bottom : top) : null,
    };
  }
  return out;
}

/** All games downstream of gameId (transitively). */
export function dependents(gameId) {
  const result = [];
  const queue = [gameId];
  while (queue.length) {
    const id = queue.shift();
    for (const g of GAMES) {
      if (g.top.winner === id || g.bottom.winner === id) {
        result.push(g.id);
        queue.push(g.id);
      }
    }
  }
  return result;
}

/** Winner/loser score pair, regardless of which side won. */
function winLose(s, side) {
  return side === 'top' ? [s.top, s.bottom] : [s.bottom, s.top];
}

/**
 * Score one entry against actual results.
 * - points: round points for each correctly picked winner
 * - potential: points + points still available from picks whose team is alive
 * - scoreError: tiebreaker; sum over decided games of
 *   |predicted winning score - actual winning score| + |predicted losing score - actual losing score|
 */
export function scoreEntry(picks, results) {
  const mine = resolve(picks);
  const actual = resolve(results);
  const eliminated = new Set();
  for (const g of GAMES) if (actual[g.id].loser) eliminated.add(actual[g.id].loser);

  let points = 0, potential = 0, correct = 0, decided = 0, scoreError = 0;
  const games = {};
  for (const g of GAMES) {
    const pts = ROUND_BY_ID[g.round].points;
    const a = actual[g.id];
    const m = mine[g.id];
    if (a.winner) {
      decided++;
      const ok = m.winner === a.winner;
      let err = null;
      if (m.side) {
        const [pw, pl] = winLose(picks[g.id], m.side);
        const [aw, al] = winLose(results[g.id], a.side);
        err = Math.abs(pw - aw) + Math.abs(pl - al);
        scoreError += err;
      }
      if (ok) { points += pts; correct++; }
      games[g.id] = { status: ok ? 'correct' : 'wrong', points: ok ? pts : 0, err };
    } else {
      const alive = m.winner != null && !eliminated.has(m.winner);
      if (alive) potential += pts;
      games[g.id] = { status: alive ? 'pending' : 'busted', points: 0, err: null };
    }
  }
  return {
    points,
    potential: points + potential,
    correct,
    decided,
    scoreError,
    champion: mine.NC.winner,
    games,
  };
}
