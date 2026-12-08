import {
  ROUNDS, GAMES, GAME_BY_ID, ROUND_BY_ID, MAX_SCORE, resolve, dependents,
} from './bracket.js';
import { logoUrl } from './logos.js';

const app = document.getElementById('app');
let S = null; // server state from /api/state

// ---------- tiny DOM helper (never uses innerHTML, so user text is always escaped) ----------
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    n.append(kid instanceof Node ? kid : String(kid));
  }
  return n;
}

async function api(path, { method = 'GET', body, admin = false } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (admin) headers['x-admin-password'] = sessionStorage.getItem('cfp-admin') || '';
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const teamName = (seed) => S.teams[seed] || `Seed ${seed}`;

/** Logo image for a seed, or null when the team has no known logo. Decorative: the name is always shown. */
function teamLogo(seed, cls = 'logo', size = 80) {
  const src = seed ? logoUrl(S.teams[seed], size) : null;
  if (!src) return null;
  const img = el('img', { class: cls, src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.remove());
  return img;
}

/** Set a bracket row's logo slot to the seed's logo (or leave it empty). */
function setLogo(slot, seed) {
  const src = seed ? logoUrl(S.teams[seed]) : null;
  if (slot.dataset.src === (src ?? '')) return;
  slot.dataset.src = src ?? '';
  slot.replaceChildren(src ? teamLogo(seed) : '');
}
const gameLabel = (g) => S.labels[g.id] || g.label;
const fmtDate = (iso) => new Date(iso).toLocaleString(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

function placeholder(slot) {
  const f = GAME_BY_ID[slot.winner];
  if (f.top.seed && f.bottom.seed) return `Winner of ${f.top.seed}/${f.bottom.seed}`;
  return `Winner of ${f.id.replace('-', ' ')}`;
}

/** Apply a new scoreline to a game; if that changes who advances, wipe downstream picks. */
function commitScore(scores, gameId, next) {
  const before = resolve(scores)[gameId].winner;
  if (next.top == null && next.bottom == null) delete scores[gameId];
  else scores[gameId] = next;
  const after = resolve(scores)[gameId].winner;
  if (before && after && before !== after) {
    for (const d of dependents(gameId)) delete scores[d];
  }
}

// ---------- bracket component ----------
/**
 * scores: gameId -> {top, bottom} (mutated in place by caller via onCommit)
 * editable: render score inputs
 * results/scored: when viewing an entry, actual results + scoreEntry() output
 */
function renderBracket({ scores, editable = false, results = null, scored = null, onCommit }) {
  const cards = {};
  const root = el('div', { class: 'bracket' });

  for (const r of ROUNDS) {
    const list = el('div', { class: 'round-games' });
    for (const g of GAMES.filter((x) => x.round === r.id)) {
      cards[g.id] = makeCard(g);
      list.append(cards[g.id].node);
    }
    root.append(el('div', { class: 'round' },
      el('div', { class: 'round-head' },
        el('div', { class: 'rn' }, r.name),
        el('div', { class: 'rp' }, `${r.points} pts per correct winner`)),
      list));
  }

  function makeCard(g) {
    const tag = el('span', { class: 'tag' });
    const node = el('div', { class: `game${g.id === 'NC' ? ' champ' : ''}` },
      el('div', { class: 'game-label' }, el('span', {}, gameLabel(g)), tag));
    const rows = {};
    for (const side of ['top', 'bottom']) {
      const seedEl = el('span', { class: 'seed' });
      const logoEl = el('span', { class: 'logo-slot' });
      const nameEl = el('span', { class: 'tname' });
      let scoreEl;
      if (editable) {
        scoreEl = el('input', {
          type: 'number', class: 'score', min: 0, max: MAX_SCORE, step: 1, inputmode: 'numeric', placeholder: '–',
        });
        scoreEl.addEventListener('change', () => {
          const raw = scoreEl.value.trim();
          let v = raw === '' ? null : Math.round(Number(raw));
          if (v != null && (!Number.isFinite(v) || v < 0)) v = null;
          if (v != null) v = Math.min(v, MAX_SCORE);
          const cur = { top: null, bottom: null, ...(scores[g.id] || {}) };
          cur[side] = v;
          onCommit(g.id, cur);
        });
      } else {
        scoreEl = el('span', { class: 'score-ro' });
      }
      rows[side] = { row: el('div', { class: 'team' }, seedEl, logoEl, nameEl, scoreEl), seedEl, logoEl, nameEl, scoreEl };
      node.append(rows[side].row);
    }
    const actual = el('div', { class: 'actual' });
    actual.hidden = true;
    node.append(actual);
    return { node, rows, tag, actual };
  }

  function refresh() {
    const res = resolve(scores);
    const act = results ? resolve(results) : null;
    const eliminated = new Set(act ? Object.values(act).map((a) => a.loser).filter(Boolean) : []);

    for (const g of GAMES) {
      const c = cards[g.id];
      const r = res[g.id];
      const s = scores[g.id] || {};
      const st = scored?.games[g.id];
      const decided = act?.[g.id].winner;

      for (const side of ['top', 'bottom']) {
        const seed = r[side];
        const x = c.rows[side];
        x.seedEl.textContent = seed ?? '';
        setLogo(x.logoEl, seed);
        x.nameEl.textContent = seed ? teamName(seed) : placeholder(g[side]);
        x.nameEl.title = x.nameEl.textContent;
        x.nameEl.classList.toggle('tbd', !seed);
        x.row.classList.toggle('win', r.side === side);
        x.row.classList.toggle('lose', !!r.side && r.side !== side);
        x.row.classList.toggle('out', !!(scored && !decided && seed && eliminated.has(seed)));
        if (editable) {
          x.scoreEl.disabled = !(r.top && r.bottom);
          x.scoreEl.setAttribute('aria-label', `${gameLabel(g)}: ${seed ? teamName(seed) : 'TBD'} score`);
          if (document.activeElement !== x.scoreEl) x.scoreEl.value = s[side] ?? '';
        } else {
          x.scoreEl.textContent = s[side] ?? '–';
        }
      }

      c.node.classList.remove('correct', 'wrong', 'busted');
      c.tag.className = 'tag';
      c.tag.textContent = '';
      if (st) {
        if (st.status === 'correct') { c.node.classList.add('correct'); c.tag.classList.add('good'); c.tag.textContent = `✓ +${st.points}`; }
        else if (st.status === 'wrong') { c.node.classList.add('wrong'); c.tag.classList.add('bad'); c.tag.textContent = '✗ 0'; }
        else if (st.status === 'busted') { c.node.classList.add('busted'); c.tag.classList.add('bad'); c.tag.textContent = 'Pick eliminated'; }
      }

      if (decided && results[g.id]) {
        const a = act[g.id];
        const rs = results[g.id];
        c.actual.hidden = false;
        c.actual.replaceChildren('Final: ',
          el('b', {}, `${teamName(a.top)} ${rs.top}`), ' – ', el('b', {}, `${rs.bottom} ${teamName(a.bottom)}`),
          st?.err != null ? ` · off by ${st.err}` : '');
      } else {
        c.actual.hidden = true;
      }
    }
  }

  refresh();
  return { node: el('div', { class: 'bracket-scroll' }, root), refresh };
}

function championBanner(seed, label = 'Your national champion') {
  return el('div', { class: 'champion-banner' },
    el('div', { class: 'lbl' }, label),
    seed ? teamLogo(seed, 'champ-logo', 240) : null,
    el('div', { class: 'team-name' }, seed ? teamName(seed) : '—'));
}

// ---------- views ----------
const DRAFT_KEY = 'cfp-draft-2026';
const loadDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT_KEY)) || {}; } catch { return {}; } };
const saveDraft = (s) => localStorage.setItem(DRAFT_KEY, JSON.stringify(s));

function viewPicks() {
  if (S.locked) {
    const myId = localStorage.getItem('cfp-id');
    return [
      el('div', { class: 'notice' }, `Picks locked ${fmtDate(S.lockAt)}. `,
        myId ? el('a', { href: `#/entry/${myId}` }, 'View your bracket') : null,
        myId ? ' · ' : null,
        el('a', { href: '#/leaderboard' }, 'See the leaderboard')),
    ];
  }
  if (!S.teamsReady) {
    return [el('div', { class: 'panel' },
      el('h2', {}, 'Bracket coming soon'),
      el('p', { class: 'muted' }, 'The 12-team field has not been entered yet. Check back once the bracket is set.'))];
  }

  const scores = loadDraft();
  const filledCount = () => GAMES.filter((g) => resolve(scores)[g.id].winner).length;

  // --- load existing entry ---
  const lName = el('input', { type: 'text', placeholder: 'Your name', value: localStorage.getItem('cfp-name') || '' });
  const lPin = el('input', { type: 'password', placeholder: 'PIN' });
  const lMsg = el('div', { class: 'msg' });
  const loadPanel = el('div', { class: 'panel plain' },
    el('h3', {}, 'Already entered? Load your bracket'),
    el('form', {
      class: 'row',
      onsubmit: async (e) => {
        e.preventDefault();
        lMsg.className = 'msg';
        try {
          const data = await api('/api/entries/login', { method: 'POST', body: { name: lName.value, pin: lPin.value } });
          for (const k of Object.keys(scores)) delete scores[k];
          Object.assign(scores, data.picks);
          saveDraft(scores);
          sName.value = data.name;
          sPin.value = lPin.value;
          localStorage.setItem('cfp-name', data.name);
          localStorage.setItem('cfp-id', data.id);
          update();
          lMsg.className = 'msg ok';
          lMsg.textContent = `Loaded ${data.name}'s bracket. Make changes and hit Save.`;
        } catch (err) {
          lMsg.className = 'msg error';
          lMsg.textContent = err.message;
        }
      },
    },
    el('div', { class: 'field' }, el('label', {}, 'Name'), lName),
    el('div', { class: 'field' }, el('label', {}, 'PIN'), lPin),
    el('button', { class: 'btn ghost', type: 'submit' }, 'Load')),
    lMsg);

  // --- bracket ---
  const bracket = renderBracket({
    scores,
    editable: true,
    onCommit(id, next) {
      commitScore(scores, id, next);
      saveDraft(scores);
      update();
    },
  });
  const champSlot = el('div');
  const progress = el('span', { class: 'muted small' });

  // --- save ---
  const sName = el('input', { type: 'text', placeholder: 'Display name', maxlength: 40, value: localStorage.getItem('cfp-name') || '' });
  const sPin = el('input', { type: 'password', placeholder: 'At least 4 characters' });
  const sMsg = el('div', { class: 'msg' });
  const saveBtn = el('button', { class: 'btn', type: 'submit' }, 'Save Bracket');
  const savePanel = el('div', { class: 'panel' },
    el('h3', {}, 'Lock in your picks'),
    el('p', { class: 'muted small' },
      'Pick a name and a PIN. Use the same name and PIN to come back and edit any time before ',
      fmtDate(S.lockAt), '.'),
    el('form', {
      class: 'row',
      onsubmit: async (e) => {
        e.preventDefault();
        sMsg.className = 'msg';
        sMsg.textContent = '';
        saveBtn.disabled = true;
        try {
          const data = await api('/api/entries', { method: 'PUT', body: { name: sName.value, pin: sPin.value, picks: scores } });
          localStorage.setItem('cfp-name', data.name);
          localStorage.setItem('cfp-id', data.id);
          sMsg.className = 'msg ok';
          sMsg.textContent = data.updated ? 'Bracket updated!' : 'Bracket saved! Good luck.';
        } catch (err) {
          sMsg.className = 'msg error';
          sMsg.textContent = err.message;
        } finally {
          saveBtn.disabled = false;
        }
      },
    },
    el('div', { class: 'field' }, el('label', {}, 'Name'), sName),
    el('div', { class: 'field' }, el('label', {}, 'PIN'), sPin),
    saveBtn,
    el('button', {
      class: 'btn ghost',
      type: 'button',
      onclick: () => {
        if (!confirm('Clear every score in your bracket?')) return;
        for (const k of Object.keys(scores)) delete scores[k];
        saveDraft(scores);
        update();
      },
    }, 'Clear'),
    progress),
    sMsg);

  function update() {
    bracket.refresh();
    progress.textContent = `${filledCount()} of ${GAMES.length} games picked`;
    champSlot.replaceChildren(championBanner(resolve(scores).NC.winner));
  }
  update();

  return [
    loadPanel,
    el('p', { class: 'muted small' },
      'Enter a predicted final score for every game. The team you give more points advances. Your picks save in this browser as you go.'),
    bracket.node,
    champSlot,
    el('div', { style: 'height:24px' }),
    savePanel,
  ];
}

async function viewLeaderboard() {
  const { rows, locked } = await api('/api/leaderboard');
  const myId = Number(localStorage.getItem('cfp-id'));
  if (!rows.length) {
    return [el('div', { class: 'panel' }, el('h2', {}, 'Leaderboard'), el('p', { class: 'muted' }, 'No entries yet. ', el('a', { href: '#/picks' }, 'Be the first.')))];
  }
  const decided = Object.keys(S.results).length;
  return [
    el('div', { class: 'panel' },
      el('h2', {}, 'Leaderboard'),
      el('p', { class: 'muted small' },
        `${rows.length} entries · ${decided} of ${GAMES.length} games final. `,
        locked ? 'Click a name to see their bracket.' : `Brackets are revealed when picks lock (${fmtDate(S.lockAt)}).`),
      el('div', { style: 'overflow-x:auto' },
        el('table', {},
          el('thead', {}, el('tr', {},
            el('th', {}, '#'),
            el('th', {}, 'Name'),
            locked ? el('th', {}, 'Champion Pick') : null,
            el('th', { class: 'num' }, 'Correct'),
            el('th', { class: 'num', title: 'Points + points still possible' }, 'Max'),
            el('th', { class: 'num', title: 'Total points off on scorelines (lower is better)' }, 'Tiebreak'),
            el('th', { class: 'num' }, 'Points'))),
          el('tbody', {}, rows.map((r) => el('tr', { style: r.id === myId ? 'background:#1f1a0c' : null },
            el('td', { class: 'rank' }, r.rank),
            el('td', {}, locked ? el('a', { href: `#/entry/${r.id}` }, r.name) : r.name),
            locked ? el('td', {}, r.champion ? el('span', { class: 'with-logo' }, teamLogo(r.champion, 'logo sm'), teamName(r.champion)) : '—') : null,
            el('td', { class: 'num' }, `${r.correct}/${r.decided}`),
            el('td', { class: 'num' }, r.potential),
            el('td', { class: 'num' }, r.decided ? r.scoreError : '—'),
            el('td', { class: 'num pts' }, r.points))))))),
  ];
}

async function viewEntry(id) {
  let data;
  try {
    data = await api(`/api/entries/${id}`);
  } catch (err) {
    return [el('div', { class: 'notice' }, err.message)];
  }
  const s = data.score;
  const bracket = renderBracket({ scores: data.picks, results: S.results, scored: s });
  return [
    el('h2', {}, `${data.name}'s Bracket`),
    el('div', { class: 'stats' },
      stat(s.points, 'Points'),
      stat(s.potential, 'Max Possible'),
      stat(`${s.correct}/${s.decided}`, 'Correct Winners'),
      stat(s.decided ? s.scoreError : '—', 'Tiebreak (pts off)')),
    bracket.node,
    championBanner(s.champion, `${data.name}'s national champion`),
  ];
}

const stat = (v, k) => el('div', { class: 'stat' }, el('div', { class: 'v' }, v), el('div', { class: 'k' }, k));

function viewRules() {
  const max = GAMES.reduce((sum, g) => sum + ROUND_BY_ID[g.round].points, 0);
  return [el('div', { class: 'panel' },
    el('h2', {}, 'How it works'),
    el('ol', {},
      el('li', {}, 'Predict a final score for all 11 playoff games, from the First Round through the National Championship.'),
      el('li', {}, 'The team you give more points to advances in your bracket. There are no ties.'),
      el('li', {}, `Picks lock at ${fmtDate(S.lockAt)}. Until then, come back with your name and PIN to edit them.`),
      el('li', {}, 'Other players’ brackets are hidden until picks lock.')),
    el('h3', { style: 'margin-top:24px' }, 'Scoring'),
    el('p', { class: 'muted' }, 'You score points for every game where you picked the correct winner. Later rounds are worth more:'),
    el('table', { class: 'rules-table' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Round'), el('th', { class: 'num' }, 'Games'), el('th', { class: 'num' }, 'Pts / correct pick'), el('th', { class: 'num' }, 'Round max'))),
      el('tbody', {}, ROUNDS.map((r) => {
        const n = GAMES.filter((g) => g.round === r.id).length;
        return el('tr', {}, el('td', {}, r.name), el('td', { class: 'num' }, n), el('td', { class: 'num' }, r.points), el('td', { class: 'num' }, n * r.points));
      }),
      el('tr', {}, el('td', {}, 'Total'), el('td', {}), el('td', {}), el('td', { class: 'num pts' }, max)))),
    el('h3', { style: 'margin-top:24px' }, 'Tiebreaker'),
    el('p', { class: 'muted' },
      'Ties on points are broken by scoreline accuracy. For each finished game, we add up how far your predicted winning score was from the actual winning score, plus how far your predicted losing score was from the actual losing score. Lowest total wins.'))];
}

// ---------- admin ----------
async function viewAdmin() {
  const pw = sessionStorage.getItem('cfp-admin');
  if (pw) {
    try { await api('/api/admin/verify', { method: 'POST', admin: true }); }
    catch (err) { sessionStorage.removeItem('cfp-admin'); return adminLogin(err.message); }
    return adminPanel();
  }
  return adminLogin();
}

function adminLogin(error = '') {
  const pw = el('input', { type: 'password', placeholder: 'Admin password' });
  const msg = el('div', { class: `msg${error ? ' error' : ''}` }, error);
  return [el('div', { class: 'panel' },
    el('h2', {}, 'Admin'),
    el('form', {
      class: 'row',
      onsubmit: (e) => { e.preventDefault(); sessionStorage.setItem('cfp-admin', pw.value); route(); },
    }, el('div', { class: 'field' }, el('label', {}, 'Password'), pw), el('button', { class: 'btn' }, 'Sign in')),
    msg)];
}

function feedback() {
  const m = el('div', { class: 'msg' });
  return {
    node: m,
    async run(fn, okText) {
      m.className = 'msg'; m.textContent = 'Saving…';
      try { await fn(); m.className = 'msg ok'; m.textContent = okText; await loadState(); }
      catch (err) { m.className = 'msg error'; m.textContent = err.message; }
    },
  };
}

async function adminPanel() {
  // Bracket setup
  const seedInputs = {};
  for (let s = 1; s <= 12; s++) seedInputs[s] = el('input', { type: 'text', value: S.teams[s] || '', placeholder: `Seed ${s} team`, maxlength: 40 });
  const labelInputs = {};
  for (const g of GAMES) labelInputs[g.id] = el('input', { type: 'text', value: S.labels[g.id] || '', placeholder: g.label, maxlength: 80 });
  const fbTeams = feedback();

  // Lock time
  const d = new Date(S.lockAt);
  const lockInput = el('input', { type: 'datetime-local', value: new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) });
  const fbLock = feedback();

  // Results
  const results = structuredClone(S.results);
  const resBracket = renderBracket({
    scores: results,
    editable: true,
    onCommit(id, next) { commitScore(results, id, next); resBracket.refresh(); },
  });
  const fbRes = feedback();

  // Entries
  const { rows } = await api('/api/admin/entries', { admin: true });
  const entriesBody = el('tbody', {}, rows.map((r) => el('tr', {},
    el('td', {}, r.name),
    el('td', { class: 'muted small' }, fmtDate(r.updated_at)),
    el('td', { class: 'num' }, el('button', {
      class: 'btn danger',
      onclick: async (e) => {
        if (!confirm(`Delete ${r.name}'s entry? This cannot be undone.`)) return;
        await api(`/api/admin/entries/${r.id}`, { method: 'DELETE', admin: true });
        e.target.closest('tr').remove();
        loadState();
      },
    }, 'Delete')))));

  return [
    el('div', { class: 'panel' },
      el('h2', {}, 'Bracket Setup'),
      el('p', { class: 'muted small' }, 'Enter all 12 teams by seed. Seeds 1–4 get first-round byes. Picks open once every seed is filled in.'),
      el('div', { class: 'grid-2' }, Object.entries(seedInputs).map(([s, inp]) => el('div', { class: 'seed-field' }, el('span', { class: 'seed' }, s), inp))),
      el('h3', { style: 'margin-top:22px' }, 'Game labels (optional: bowl names, dates)'),
      el('div', { class: 'grid-2' }, GAMES.map((g) => el('div', { class: 'field' }, el('label', {}, g.label), labelInputs[g.id]))),
      el('div', { style: 'margin-top:16px' }, el('button', {
        class: 'btn',
        onclick: () => fbTeams.run(() => api('/api/admin/bracket', {
          method: 'PUT', admin: true,
          body: {
            teams: Object.fromEntries(Object.entries(seedInputs).map(([s, i]) => [s, i.value])),
            labels: Object.fromEntries(Object.entries(labelInputs).map(([id, i]) => [id, i.value])),
          },
        }), 'Bracket saved.'),
      }, 'Save Bracket')),
      fbTeams.node),

    el('div', { class: 'panel' },
      el('h2', {}, 'Pick Deadline'),
      el('p', { class: 'muted small' }, `Currently ${fmtDate(S.lockAt)} (${S.locked ? 'locked' : 'open'}). The time is in your browser's time zone.`),
      el('div', { class: 'row' }, lockInput, el('button', {
        class: 'btn',
        onclick: () => fbLock.run(() => api('/api/admin/lock', { method: 'PUT', admin: true, body: { lockAt: new Date(lockInput.value).toISOString() } }), 'Deadline saved.'),
      }, 'Save Deadline')),
      fbLock.node),

    el('div', { class: 'panel' },
      el('h2', {}, 'Results'),
      el('p', { class: 'muted small' }, 'Enter final scores as games finish. Leave both boxes blank for games not yet played. The leaderboard updates as soon as you save.'),
      resBracket.node,
      el('div', { style: 'margin-top:16px' }, el('button', {
        class: 'btn',
        onclick: () => fbRes.run(() => api('/api/admin/results', { method: 'PUT', admin: true, body: { results } }), 'Results saved.'),
      }, 'Save Results')),
      fbRes.node),

    el('div', { class: 'panel' },
      el('h2', {}, `Entries (${rows.length})`),
      rows.length ? el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th', {}, 'Last updated'), el('th', {}))), entriesBody)
        : el('p', { class: 'muted' }, 'No entries yet.')),

    el('button', { class: 'btn ghost', onclick: () => { sessionStorage.removeItem('cfp-admin'); route(); } }, 'Sign out'),
  ];
}

// ---------- shell ----------
async function loadState() {
  S = await api('/api/state');
  const sub = document.getElementById('hero-sub');
  sub.replaceChildren(S.locked
    ? el('span', {}, 'Picks are locked. ', el('strong', {}, `${S.entryCount} ${S.entryCount === 1 ? 'bracket' : 'brackets'}`), ' in the pool.')
    : el('span', {}, 'Picks lock ', el('strong', {}, fmtDate(S.lockAt)), ` · ${S.entryCount} ${S.entryCount === 1 ? 'bracket' : 'brackets'} entered`));
}

async function route() {
  const hash = location.hash.replace(/^#\/?/, '') || 'picks';
  const [page, arg] = hash.split('/');
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  try {
    await loadState();
    let view;
    if (page === 'leaderboard') view = await viewLeaderboard();
    else if (page === 'rules') view = viewRules();
    else if (page === 'entry' && arg) view = await viewEntry(arg);
    else if (page === 'admin') view = await viewAdmin();
    else view = viewPicks();
    app.replaceChildren(...view);
  } catch (err) {
    app.replaceChildren(el('div', { class: 'notice' }, `Something went wrong: ${err.message}`));
  }
}

window.addEventListener('hashchange', route);
route();
