/*
 * Local demo backend for recordings and screenshots. Patches window.fetch so the real
 * client talks to an in-memory game instead of Devvit. Runs and player-made islands
 * are checked with the same shared code as the server; other players are made up.
 *
 *   ?s=fresh     first visit (title card)            ?day=Mon..Sun picks the tier
 *   ?s=played    already played (results sheet)      ?auto=[moves] autoplays a run
 *   ?week=N      a later island from the same weekday tier
 *   ?old=1       this is an older daily (results link to today's)
 *   ?clears=N    players who cleared it (default 4; the feed card's dare)
 *   ?names=1     some foes are real players (?me=1: you are one of them)
 *   ?yesterday=1 you were a slime on yesterday's island   ?maker=1 you made this island
 *   ?thing=mud   an island featuring that thing (see shared/props.ts); ?seed=N for another
 */
import { peekOf } from '../src/shared/api';
import type { DailiesResponse, HallIslandsResponse, HallPlayersResponse, InitResponse, IslandLink, IslandRow, PlayerRow, LeaderboardRow, Mine, Puzzle, Standing } from '../src/shared/api';
import { WEEKDAYS, dailyPoolLevel, playable } from '../src/shared/pool';
import type { PoolLevel } from '../src/shared/pool';
import { AIM_MOVES, STAY, createState, isGround, isValidMove, playTurn, runLevel } from '../src/shared/sim';
import type { Fence, FoeKind, Level, Move, Rock, Spot } from '../src/shared/sim';
import { generate } from '../src/shared/gen';
import { knocksOf, totalOf } from '../src/shared/points';
import { THING_KINDS } from '../src/shared/props';
import type { ThingKind } from '../src/shared/props';
import { solve } from '../src/shared/solve';
import { teach } from '../src/shared/show';
import { thingsOf, twistOf } from '../src/shared/twist';
import { checkLevel } from '../src/shared/validate';

const LATENCY_MS = 200;
// Settings come from the query string, or from the hash where a host drops the query.
const q = new URLSearchParams(location.search || location.hash.slice(1));
const scenario = q.get('s') ?? 'fresh';

/** A real date on the requested weekday, so the tier matches. */
const dayId = (() => {
  const want = WEEKDAYS.indexOf((q.get('day') ?? 'Wed') as (typeof WEEKDAYS)[number]);
  const d = new Date(Date.UTC(2026, 10, 16)); // a Monday
  d.setUTCDate(d.getUTCDate() + Math.max(0, want) + 7 * Number(q.get('week') ?? 0));
  return d.toISOString().slice(0, 10);
})();

/** A fresh island featuring one thing (two with `also`), solved so the demo has a line to replay. */
const withThing = (kind: ThingKind, from: number, also?: ThingKind): PoolLevel | null => {
  for (let seed = from; seed < from + 4000; seed++) {
    const raw = generate(seed, { foes: 3, turns: 4, thing: kind, ...(also ? { also } : {}) });
    if (!raw) continue;
    const best = solve(raw, 8);
    if (best.score < 3 || best.moves.length < 2) continue;
    // Like the daily islands: the feed card must show the thing at work.
    const show = teach(raw);
    if (!show?.used) continue;
    return { ...raw, par: best.score, star: 'spare', id: `demo-${kind}`, tier: 2, rate: 0, solution: best.moves, show: show.move };
  }
  return null;
};
const featured = THING_KINDS.find((k) => k === q.get('thing'));
const partner = THING_KINDS.find((k) => k === q.get('also'));
const pool: PoolLevel = (featured && withThing(featured, Number(q.get('seed') ?? 1), partner)) || dailyPoolLevel(dayId);
const names = q.get('names') === '1' ? ['moss_wrangler', q.get('me') === '1' ? 'you' : 'jellybean_jo', 'cliffhanger42'] : null;
const puzzle: Puzzle = {
  id: dayId,
  number: 12,
  weekday: WEEKDAYS[(new Date(dayId).getUTCDay() + 6) % 7]!,
  level: playable(pool),
  by: null,
  ...(names ? { names: playable(pool).foes.map((_, i) => names[i] ?? null) } : {}),
};
const foes = puzzle.level.foes.length;

// Make-believe crowd: first-try scores skew low; a few got everything.
const PLAYERS = 1284;
const firstTries = Array.from({ length: foes + 1 }, (_, s) => Math.round(PLAYERS * [0.3, 0.26, 0.2, 0.12, 0.07, 0.03, 0.02][s]! || 6));
const NAMES = ['moss_wrangler', 'jellybean_jo', 'cliffhanger42', 'gloopy', 'sunset_sam', 'puddle_duck', 'tumbleweed', 'okra_okay'];

// "Already played": the solver's line with its last move swapped for standing still.
const earlier: Move[] = Array.from({ length: puzzle.level.turns }, (_, i) => (i < pool.solution.length - 1 ? pool.solution[i]! : STAY));
const earlierScore = runLevel(puzzle.level, earlier).score;

let mine: Mine | null = scenario === 'played' ? { best: earlierScore, firstTry: Math.max(0, earlierScore - 1), runs: 3, bestAt: 2 } : null;
let bestMoves: Move[] | null = scenario === 'played' ? earlier : null;
let streak = scenario === 'played' ? 4 : 3;
let stars = scenario === 'played' ? 12 : 11;

// Islands "other players" made, plus any posted in this session.
const islands: IslandLink[] = [
  { url: 'https://www.reddit.com/r/PushoverGame/comments/demo1', by: 'cliffhanger42', foes: 4, turns: 3, twist: 'Boulders' },
  { url: 'https://www.reddit.com/r/PushoverGame/comments/demo2', by: 'gloopy', foes: 3, turns: 2, twist: null },
];

const top = (): LeaderboardRow[] =>
  NAMES.map((username, i) => {
    const score = Math.max(0, foes - Math.floor(i / 3));
    // Points: the leaders' hardest-hitting runs, then less for each place down.
    const points = Math.round(score * (330 - (i % 3) * 45));
    // ?lbold=1: an island from before points, where one old best run couldn't be replayed.
    return { rank: i + 1, username, score, avatar: null, stars: [120, 64, 31, 14, 9, 3, 1, 0][i % 8] ?? 0, ...(q.get('lbold') === '1' && i === 4 ? {} : { points }) };
  });

// Your best run's points (the server doesn't keep points yet; the demo ranks by them).
let minePoints = scenario === 'played' ? totalOf(knocksOf(puzzle.level, earlier)) : 0;

const rankOf = (m: Mine) => {
  const better = top().filter((r) => r.score > m.best || (r.score === m.best && (r.points ?? 0) > minePoints)).length;
  return better + 1 + (m.best < foes ? 300 - m.best * 60 : 0);
};

const standing = (): Standing | null => {
  if (!mine) return null;
  const rank = rankOf(mine);
  const rows = top();
  return {
    mine,
    rank,
    players: PLAYERS + 1,
    firstTries,
    top: rows.slice(0, 3),
    rival: rank > 1 ? (rows[Math.min(rows.length - 1, rank - 2)] ?? null) : null,
  };
};

// Other dailies, for the results sheet's links.
const dailies = (): DailiesResponse => ({
  today: q.get('old') === '1' ? { url: 'https://www.reddit.com/r/PushoverGame/comments/today', number: 14, weekday: 'Fri', foes: 4, best: null } : null,
  earlier: [
    { url: 'https://www.reddit.com/r/PushoverGame/comments/d11', number: 11, weekday: 'Tue', foes: 4, best: null },
    { url: 'https://www.reddit.com/r/PushoverGame/comments/d10', number: 10, weekday: 'Mon', foes: 3, best: 2 },
  ],
});

const init = (): InitResponse => ({
  // ?guest=1: someone not logged in to Reddit.
  username: q.get('guest') === '1' ? null : 'you',
  puzzle,
  streak,
  stars,
  players: q.get('players') ? Number(q.get('players')) : PLAYERS,
  clears: Number(q.get('clears') ?? 4),
  best: top()[0]!,
  standing: standing(),
  subreddit: 'PushoverGame',
  following: false,
  newcomer: scenario === 'fresh' && !mine && q.get('newcomer') !== '0',
  // The island's things, as someone meeting them for the first time (?met=1: already met).
  unmet: q.get('met') === '1' ? [] : thingsOf(playable(pool)),
  cameo: q.get('me') === '1' ? { knockedBy: 18, players: PLAYERS } : null,
  yesterday: q.get('yesterday') === '1' ? { number: 11, knockedBy: 23, players: 41 } : null,
  maker: q.get('maker') === '1' ? { players: 41, clears: 3, firstTryClears: 1 } : null,
  hallUrl: 'https://www.reddit.com/r/PushoverGame/comments/hall',
});

// The leaderboard post: made-up players and islands.
const HALL_PLAYERS: PlayerRow[] = [
  ['moss_wrangler', 31, 96, 12, 4],
  ['jellybean_jo', 24, 88, 9, 3],
  ['cliffhanger42', 22, 71, 14, 2],
  ['gloopy', 17, 64, 6, 1],
  ['sunset_sam', 12, 40, 5, 1],
  ['puddle_duck', 9, 37, 3, 0],
  ['tumbleweed', 6, 22, 4, 0],
  ['okra_okay', 3, 15, 2, 0],
].map(([username, stars, pushed, streak, firsts], i) => ({ rank: i + 1, username: String(username), avatar: null, stars: Number(stars), pushed: Number(pushed), streak: Number(streak), firsts: Number(firsts) }));
const peekFor = (day: string) => peekOf(playable(dailyPoolLevel(day)));
const HALL_ISLANDS: IslandRow[] = [
  { url: 'https://www.reddit.com/r/PushoverGame/comments/d14', title: 'No. 14 · Friday', daily: true, foes: 4, turns: 4, players: 12, clears: 2, at: 14, peek: peekFor('2026-11-20') },
  { url: 'https://www.reddit.com/r/PushoverGame/comments/i3', title: 'by u/cliffhanger42', daily: false, foes: 4, turns: 3, players: 19, clears: 1, at: 13.5, peek: peekFor('2026-11-24') },
  { url: 'https://www.reddit.com/r/PushoverGame/comments/d13', title: 'No. 13 · Thursday', daily: true, foes: 5, turns: 4, players: 30, clears: 6, at: 13, peek: peekFor('2026-11-19') },
  { url: 'https://www.reddit.com/r/PushoverGame/comments/d12', title: 'No. 12 · Wednesday', daily: true, foes: 3, turns: 4, players: 41, clears: 22, at: 12, peek: peekFor('2026-11-18') },
  { url: 'https://www.reddit.com/r/PushoverGame/comments/i2', title: 'by u/gloopy', daily: false, foes: 3, turns: 2, players: 8, clears: 5, at: 11.5, peek: peekFor('2026-11-22') },
  { url: 'https://www.reddit.com/r/PushoverGame/comments/d11', title: 'No. 11 · Tuesday', daily: true, foes: 4, turns: 4, players: 32, clears: 4, at: 11, peek: peekFor('2026-11-17') },
].map((r) => ({ ...r, foes: r.peek.foes.length }));
const hallPlayers = (sort: string): HallPlayersResponse => {
  const key = sort === 'stars' || sort === 'streak' || sort === 'firsts' ? sort : 'pushed';
  const rows = [...HALL_PLAYERS].sort((a, b) => b[key] - a[key]).filter((r) => r[key] > 0).map((r, i) => ({ ...r, rank: i + 1 }));
  return { rows, you: { rank: 23, username: 'you', avatar: null, stars: 1, pushed: 5, streak: 2, firsts: 0 }, me: 'you' };
};
const hallIslands = (sort: string, kind: string): HallIslandsResponse => {
  const rate = (r: IslandRow) => (r.players >= 3 ? r.clears / r.players : 2);
  const rows = HALL_ISLANDS.filter((r) => kind === 'all' || (kind === 'daily') === r.daily).sort((a, b) =>
    sort === 'played' ? b.players - a.players : sort === 'hardest' ? rate(a) - rate(b) : b.at - a.at
  );
  return { rows };
};

type Reply = { status: number; body: unknown };
const ok = (body: unknown): Reply => ({ status: 200, body });
const err = (message: string): Reply => ({ status: 400, body: { status: 'error', message } });

const handle = (path: string, body: Record<string, unknown>): Reply => {
  const [name] = path.split('?');
  if (name?.startsWith('telemetry/')) return ok({ journeyId: 'demo', receipt: { status: 'OK' } });
  switch (name) {
    case 'init':
      return ok(init());
    case 'turn':
      return ok({ ok: true });
    case 'run': {
      // ?failrun=1: the server can't be reached when a run is sent.
      if (q.get('failrun') === '1') return err('Couldn’t reach the server');
      const raw = body.moves;
      if (!Array.isArray(raw) || !raw.every(isValidMove)) return err('Bad moves');
      const moves: Move[] = raw;
      const result = runLevel(puzzle.level, moves);
      if (!result.complete) return err('That run isn’t finished');
      const prev = mine;
      const runs = (prev?.runs ?? 0) + 1;
      const points = totalOf(knocksOf(puzzle.level, moves));
      const improved = !prev || result.score > prev.best || (result.score === prev.best && points > minePoints);
      if (improved) minePoints = points;
      mine = {
        best: improved ? result.score : prev.best,
        firstTry: prev ? prev.firstTry : result.score,
        runs,
        bestAt: improved ? runs : prev.bestAt,
        ...(prev?.star || result.star ? { star: true } : {}),
      };
      if (mine.star && !prev?.star) stars++;
      if (improved) bestMoves = moves;
      if (!prev) {
        streak++;
        firstTries[result.score] = (firstTries[result.score] ?? 0) + 1;
      }
      return ok({ result, standing: standing(), streak, stars, improved });
    }
    case 'replay':
      return ok({ moves: bestMoves });
    case 'levels': {
      const checked = checkLevel(body.level, body.solution);
      if (!checked.ok) return err(checked.error);
      islands.unshift({
        url: `https://www.reddit.com/r/PushoverGame/comments/demo${islands.length + 1}`,
        by: 'you',
        foes: checked.level.foes.length,
        turns: checked.level.turns,
        twist: twistOf(checked.level)?.name ?? null,
      });
      Object.assign(window, { __posted: checked.level });
      return ok({ ok: true, url: islands[0]!.url });
    }
    case 'islands':
      return ok({ islands: islands.slice(0, 3) });
    case 'dailies':
      return ok(dailies());
    case 'hall/players':
      return ok(hallPlayers(new URLSearchParams(path.split('?')[1] ?? '').get('sort') ?? 'pushed'));
    case 'hall/islands': {
      const p = new URLSearchParams(path.split('?')[1] ?? '');
      return ok(hallIslands(p.get('sort') ?? 'new', p.get('kind') ?? 'all'));
    }
    case 'leaderboard': {
      const s = standing();
      // You, in your place among the leaders.
      const order = (r: LeaderboardRow) => r.score * 1e6 + (r.points ?? r.score * 100 - 1);
      const listed = [...top(), ...(s?.rank ? [{ rank: 0, username: 'you', score: s.mine.best, avatar: null, stars, points: minePoints }] : [])]
        .sort((x, y) => order(y) - order(x))
        .map((r, i) => ({ ...r, rank: i + 1 }))
        .slice(0, NAMES.length);
      if (listed.some((r) => r.username === 'you')) return ok({ rows: listed, you: listed.find((r) => r.username === 'you') ?? null });
      return ok({ rows: listed, you: s && s.rank ? { rank: s.rank, username: 'you', score: s.mine.best, avatar: null, stars, points: minePoints } : null });
    }
    case 'share':
      return ok({ ok: true, commentUrl: null });
    case 'follow':
      return ok({ ok: true, subscribed: true });
  }
  return err(`Unknown endpoint ${name}`);
};

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const at = url.indexOf('/api/');
  if (at < 0) return realFetch(input, init);
  const raw = typeof init?.body === 'string' ? init.body : '{}';
  const parsed: unknown = JSON.parse(raw);
  const body: Record<string, unknown> = typeof parsed === 'object' && parsed !== null ? { ...parsed } : {};
  await new Promise((r) => setTimeout(r, LATENCY_MS));
  const reply = handle(url.slice(at + 5), body);
  return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } });
};

// Devvit toasts drawn as an overlay, since there's no Reddit around the post.
window.addEventListener('message', (e: MessageEvent<unknown>) => {
  const d = e.data;
  if (typeof d !== 'object' || d === null || !('showToast' in d)) return;
  const st = d.showToast;
  const text =
    typeof st === 'object' && st !== null && 'toast' in st && typeof st.toast === 'object' && st.toast !== null && 'text' in st.toast
      ? String(st.toast.text)
      : '';
  if (!text) return;
  const el = document.createElement('div');
  el.className = 'demo-toast';
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 2600);
});

/** The editor's draft island, as the client publishes it (see src/client/draft.ts). */
type Draft = {
  shape: string[];
  you: Spot;
  foes: (Spot & { kind: FoeKind })[];
  rocks: Rock[];
  bumpers: Spot[];
  fences: Fence[];
  ice: boolean;
  wind: number | null;
  turns: number;
};

/** For the recorder driving the editor: a good line through the draft island. */
const solveDraft = (draft: Draft): { moves: Move[]; outs: number } => {
  const level: Level = {
    shape: draft.shape,
    you: draft.you,
    foes: draft.foes,
    turns: draft.turns,
    par: 0,
    ...(draft.rocks.length ? { rocks: draft.rocks } : {}),
    ...(draft.bumpers.length ? { bumpers: draft.bumpers } : {}),
    ...(draft.fences.length ? { fences: draft.fences } : {}),
    ...(draft.ice ? { ice: true } : {}),
    ...(draft.wind !== null ? { wind: draft.wind } : {}),
  };
  // The maker may not fall in their own run, so take the best line that stays on the
  // island; failing that, the best line cut short just before the fall.
  const lines = [solve(level), solve(level, 32, 1), solve(level, 8, 3)].map((s) => s.moves);
  for (const moves of [...lines]) {
    for (let cut = moves.length - 1; cut >= 0; cut--) lines.push(moves.map((m, i) => (i < cut ? m : STAY)));
  }
  let best: { moves: Move[]; outs: number } = { moves: [], outs: 0 };
  for (const moves of lines) {
    const r = runLevel(level, moves);
    if (!r.fell && r.score > best.outs) best = { moves, outs: r.score };
  }
  return best;
};

/** For the recorder: a first move that ends with you down a hole in the island, if it has one. */
const holeMove = ((): Move | null => {
  const { level } = puzzle;
  const grass = (x: number, y: number) => isGround(level.shape, x, y);
  for (const m of AIM_MOVES) {
    const fall = playTurn(createState(level), level, 0, m).find((e) => e.kind === 'fall' && e.who === 0);
    if (!fall || fall.kind !== 'fall') continue;
    // A hole has grass on every side of where you went down.
    let sides = 0;
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
      for (let d = 4; d < 176; d += 4)
        if (grass(fall.x + dx * d, fall.y + dy * d)) {
          sides++;
          break;
        }
    }
    if (sides === 4) return m;
  }
  return null;
})();

/** For the recorder: a strong first push that takes you off the island. */
const fallMove: Move = [...AIM_MOVES].reverse().find((m) => runLevel(puzzle.level, [m]).fell) ?? STAY;

// For the recorder: today's stored solution, so it can autoplay a strong run.
Object.assign(window, { __demo: { level: puzzle.level, solution: Array.from({ length: pool.turns }, (_, i) => pool.solution[i] ?? STAY), par: pool.par, foes, turns: pool.turns, kinds: new Set(puzzle.level.foes.map((f) => f.kind)).size, star: puzzle.level.star ?? null, solveDraft, holeMove, fallMove } });
