import { redis } from '@devvit/web/server';
import type { IslandLink, LeaderboardRow, Mine, Puzzle, Standing } from '../../shared/api';
import { WEEKDAYS, dailyPoolLevel, playable, randomPoolLevel, tierOf } from '../../shared/pool';
import { MAX_POWER, foesOff, isValidMove, runLevel } from '../../shared/sim';
import type { Level, Move, RunResult } from '../../shared/sim';
import { thingsOf, twistOf } from '../../shared/twist';
import type { ThingKind } from '../../shared/props';
import { atLeastRank, decodeRank, rankScore } from '../../shared/rank';
import { knocksOf, totalOf } from '../../shared/points';
import { boardKeys, upgradeBoard } from './board';
import { avatarOf } from './avatars';
import { countKnocks, parseNames, pickNames } from './cameo';
import { addPushed, addStar, notePlayer, noteStreak } from './tally';
import { DAY_MS, dailyNumber, dayBefore, isDailyId, todayId } from './days';

/*
 * Redis schema. Devvit Redis can't enumerate keys, so every key is derivable from the
 * puzzle id (YYYY-MM-DD for dailies, test-<ts> for tests), the post id, or the username.
 *
 *   reroll:{pid}       string  how many times mods re-rolled this day: each moves it one island on
 *   puzzle:{pid}       hash    level (JSON Level), number, weekday, by, names (JSON, dailies; see cameo.ts)
 *   post:{postId}      string  pid this post plays
 *   me:{pid}:{user}    hash    best, points (on the best run), firstTry, runs, bestAt, bestMoves (JSON), star ('1' once earned),
 *                              open (JSON moves of a run under way, until it's finished or counted as left),
 *                              off (bit mask of the foes they have ever pushed off)
 *   lb:{pid}           zset    user -> best, then most points, then earliest (see shared/rank.ts; ascending = best)
 *   lbv:{pid}          string  '2' once lb:{pid} ranks by points (see board.ts)
 *   first:{pid}        hash    score -> players whose first finished run scored that
 *   streak:{user}      hash    last (day id), count, best (the longest it has been)
 *   pushed:{user}      string  when this player last started a run on any island (ms)
 *   met:{user}         hash    things this player has met (kind -> '1'), for the name tags shown the first time
 *   stars:{user}       string  how many islands' bonus stars this player has earned
 *
 * Player-made islands (pid = u-<time>-<random>, stored as a puzzle like any other):
 *
 *   islands            zset    postId -> when it was posted (newest listed first)
 *   island:{postId}    hash    url, by, foes, turns, twist
 *   made:{day}:{user}  string  islands this player has posted today
 *
 * When a post is deleted or removed, forgetPost drops what was stored for it.
 *
 * A "run" is one finished attempt: every turn played, or you fell, or no foes left. A run
 * left part way (reload, start again) counts too, as it stood when it was left.
 * Runs are replayed here with the shared simulation, so a score can't be made up.
 */

export { dailyNumber, todayId } from './days';


const weekdayOf = (pid: string) => (isDailyId(pid) ? WEEKDAYS[tierOf(pid)]! : 'Wed');

/** A stored level. It was checked before it was stored. */
const parseLevel = (raw: string): Level => JSON.parse(raw);

export const savePuzzle = async (p: Puzzle): Promise<void> => {
  await redis.hSet(`puzzle:${p.id}`, {
    level: JSON.stringify(p.level),
    number: String(p.number),
    weekday: p.weekday,
    by: p.by ?? '',
    ...(p.names ? { names: JSON.stringify(p.names) } : {}),
  });
};

export const getPuzzle = async (pid: string): Promise<Puzzle> => {
  const stored = await redis.hGetAll(`puzzle:${pid}`);
  if (stored.level) {
    const names = parseNames(stored.names);
    return {
      id: pid,
      number: isDailyId(pid) ? await dailyNumber(pid) : Number(stored.number ?? 0),
      weekday: stored.weekday || weekdayOf(pid),
      level: parseLevel(stored.level),
      by: stored.by || null,
      ...(names ? { names } : {}),
    };
  }
  // First time anyone asks for this day: take it from the pool and freeze it, so a
  // later pool rebuild can't change an island people already played. A daily's foes
  // are the previous daily's top players who asked to be put on an island.
  const skip = Number(await redis.get(`reroll:${pid}`)) || 0;
  const level = playable(dailyPoolLevel(isDailyId(pid) ? pid : todayId(), skip));
  const names = isDailyId(pid) ? await pickNames(pid, dayBefore(pid), level.foes.length).catch(() => undefined) : undefined;
  const puzzle: Puzzle = {
    id: pid,
    number: isDailyId(pid) ? await dailyNumber(pid) : 0,
    weekday: weekdayOf(pid),
    level,
    by: null,
    ...(names ? { names } : {}),
  };
  await savePuzzle(puzzle);
  return puzzle;
};

export const randomTestPuzzle = (): Puzzle => {
  const l = randomPoolLevel(Math.random);
  return { id: `test-${Date.now()}`, number: 0, weekday: WEEKDAYS[l.tier]!, level: playable(l), by: null };
};

export const puzzleIdForPost = async (postId: string | undefined): Promise<string> => {
  if (postId) {
    const pid = await redis.get(`post:${postId}`);
    if (pid) return pid;
  }
  return todayId();
};

export const linkPost = async (postId: string, pid: string): Promise<void> => {
  await redis.set(`post:${postId}`, pid);
};

// ---- your record ----
const meKey = (pid: string, user: string) => `me:${pid}:${user}`;

export const getMine = async (pid: string, user: string): Promise<Mine | null> => {
  const h = await redis.hGetAll(meKey(pid, user));
  if (!h.runs) return null;
  return { best: Number(h.best), firstTry: Number(h.firstTry), runs: Number(h.runs), bestAt: Number(h.bestAt), ...(h.star === '1' ? { star: true } : {}) };
};

export const parseMoves = (raw: unknown, level: Level): Move[] | null => {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > level.turns) return null;
  if (!raw.every(isValidMove)) return null;
  return raw.map((m: Move) => ({ d: m.d, p: Math.min(MAX_POWER, m.p) }));
};

export type RecordOutcome =
  | { ok: true; result: RunResult; mine: Mine; improved: boolean; first: boolean; newStar: boolean }
  | { ok: false; error: string };

/**
 * Keep a finished run. `left`: a run the player walked away from part way (reloaded, or
 * started again); it counts as it stood, so starting over can't hide a bad first try.
 */
export const recordRun = (puzzle: Puzzle, user: string, moves: Move[], left = false): Promise<RecordOutcome> =>
  oneAtATime(`lock:${puzzle.id}:${user}`, () => keepRun(puzzle, user, moves, left));

/**
 * Run `fn` while holding a short lock, so two of a player's runs sent at once (two
 * tabs) are kept one after the other, not both read before either is written.
 */
const oneAtATime = async <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
  for (let tries = 0; tries < 20; tries++) {
    const n = await redis.incrBy(key, 1);
    // Always give the lock an end, so one left behind by a crash clears itself.
    await redis.expire(key, 10);
    if (n === 1) {
      try {
        return await fn();
      } finally {
        await redis.del(key);
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  // Held too long (a crash mid-write): go ahead rather than lose the run.
  return fn();
};

const keepRun = async (puzzle: Puzzle, user: string, moves: Move[], left: boolean): Promise<RecordOutcome> => {
  const result = runLevel(puzzle.level, moves);
  if (!left && !result.complete) return { ok: false, error: 'That run isn’t finished yet' };
  if (result.turnsPlayed !== moves.length) return { ok: false, error: 'Extra moves after the run ended' };
  await redis.hDel(meKey(puzzle.id, user), ['open']);

  const prev = await getMine(puzzle.id, user);
  const off = await countKnocks(puzzle.id, puzzle.names, foesOff(puzzle.level, moves), Number(await redis.hGet(meKey(puzzle.id, user), 'off')) || 0);
  const runs = (prev?.runs ?? 0) + 1;
  // Points break ties: the same slimes pushed off with harder hits is a better run.
  const points = totalOf(knocksOf(puzzle.level, moves));
  const prevPoints = Number(await redis.hGet(meKey(puzzle.id, user), 'points')) || 0;
  const improved = !prev || result.score > prev.best || (result.score === prev.best && points > prevPoints);
  const mine: Mine = {
    best: improved ? result.score : prev.best,
    firstTry: prev ? prev.firstTry : result.score,
    runs,
    bestAt: improved ? runs : prev.bestAt,
    ...(prev?.star || result.star ? { star: true } : {}),
  };
  await redis.hSet(meKey(puzzle.id, user), {
    best: String(mine.best),
    firstTry: String(mine.firstTry),
    runs: String(mine.runs),
    bestAt: String(mine.bestAt),
    off: String(off),
    ...(mine.star ? { star: '1' } : {}),
    ...(improved ? { bestMoves: JSON.stringify(moves), points: String(points) } : {}),
  });
  if (improved) {
    await upgradeBoard(puzzle.id);
    await redis.zAdd(`lb:${puzzle.id}`, { member: user, score: rankScore(mine.best, points, Date.now()) });
  }
  // Test islands don't count toward all-time totals (a rebuild couldn't find them).
  const counts = !puzzle.id.startsWith('test-');
  // Slimes pushed off on an island you made yourself don't count toward your all-time total.
  if (counts && puzzle.by !== user && improved && mine.best > (prev?.best ?? 0)) await addPushed(user, mine.best - (prev?.best ?? 0));
  if (!prev) {
    if (counts) await notePlayer(user);
    await redis.hIncrBy(`first:${puzzle.id}`, String(result.score), 1);
    if (isDailyId(puzzle.id)) await bumpStreak(user, puzzle.id);
  }
  // Each island's star counts once toward the player's total.
  const newStar = !!mine.star && !prev?.star;
  if (newStar && counts) {
    await redis.incrBy(`stars:${user}`, 1);
    await addStar(user);
  }
  return { ok: true, result, mine, improved, first: !prev, newStar };
};

/**
 * After each turn of a run: remember the moves so far. If the run is never finished, the
 * next time the player starts one (or opens the post) it is counted as it stood.
 */
export const noteTurn = async (puzzle: Puzzle, user: string, moves: Move[]): Promise<void> => {
  if (moves.length === 1) await settleLeftRun(puzzle, user);
  // The last turn: the finished run is on its way, and will be kept whole.
  if (runLevel(puzzle.level, moves).complete) return;
  await redis.hSet(meKey(puzzle.id, user), { open: JSON.stringify(moves) });
};

/** Count a run the player left unfinished, if there is one. */
export const settleLeftRun = async (puzzle: Puzzle, user: string): Promise<void> => {
  const raw = await redis.hGet(meKey(puzzle.id, user), 'open');
  if (!raw) return;
  await redis.hDel(meKey(puzzle.id, user), ['open']);
  let moves: Move[] | null;
  try {
    moves = parseMoves(JSON.parse(raw), puzzle.level);
  } catch {
    moves = null;
  }
  if (moves) await recordRun(puzzle, user, moves, true);
};

/** How many islands' bonus stars this player has earned. */
export const getStars = async (user: string): Promise<number> => Number((await redis.get(`stars:${user}`)) ?? 0) || 0;

/** The moves of your best run, to watch again. */
export const getBestMoves = async (pid: string, user: string): Promise<Move[] | null> => {
  const raw = await redis.hGet(meKey(pid, user), 'bestMoves');
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(isValidMove) ? parsed : null;
  } catch {
    return null;
  }
};

// ---- player-made islands ----
export const MADE_PER_DAY = 5;

const madeKey = (user: string) => `made:${todayId()}:${user}`;

/**
 * Take one of today's island posts, counting it straight away so two posts sent at
 * once can't both slip under the limit. False if none are left.
 */
export const claimMade = async (user: string): Promise<boolean> => {
  const n = await redis.incrBy(madeKey(user), 1);
  await redis.expire(madeKey(user), 2 * 24 * 60 * 60);
  if (n <= MADE_PER_DAY) return true;
  await redis.incrBy(madeKey(user), -1);
  return false;
};

/** The post didn't happen: give the claimed one back. */
export const releaseMade = async (user: string): Promise<void> => {
  await redis.incrBy(madeKey(user), -1);
};

/** Store a checked, player-made island as a puzzle of its own. */
export const createIsland = async (level: Level, by: string): Promise<Puzzle> => {
  const id = `u-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const puzzle: Puzzle = { id, number: 0, weekday: '', level, by };
  await savePuzzle(puzzle);
  return puzzle;
};

/** Add a posted island to the list shown on results sheets. */
export const listIsland = async (postId: string, puzzle: Puzzle, url: string): Promise<void> => {
  await redis.hSet(`island:${postId}`, {
    url,
    by: puzzle.by ?? '',
    foes: String(puzzle.level.foes.length),
    turns: String(puzzle.level.turns),
    twist: twistOf(puzzle.level)?.name ?? '',
  });
  await redis.zAdd('islands', { member: postId, score: Date.now() });
};

/** The newest player-made islands, leaving out the post being viewed. */
export const latestIslands = async (exceptPostId: string | undefined, count = 3): Promise<IslandLink[]> => {
  const rows = await redis.zRange('islands', 0, count, { by: 'rank', reverse: true });
  const links: IslandLink[] = [];
  for (const row of rows) {
    if (row.member === exceptPostId || links.length >= count) continue;
    const h = await redis.hGetAll(`island:${row.member}`);
    if (!h.url || !h.by) continue;
    links.push({ url: h.url, by: h.by, foes: Number(h.foes ?? 0), turns: Number(h.turns ?? 0), twist: h.twist || null });
  }
  return links;
};

/**
 * A post was deleted or removed: drop what is stored for it. A player-made island is
 * that player's content, so the island, its leaderboard and every run on it go too.
 * Daily and test islands are the app's own and keep their records.
 */
export const forgetPost = async (postId: string): Promise<void> => {
  const pid = await redis.get(`post:${postId}`);
  await redis.zRem('islands', [postId]);
  await redis.del(`island:${postId}`, `sticky:${postId}`);
  if (!pid || !pid.startsWith('u-')) return;
  const players = await redis.zRange(`lb:${pid}`, 0, -1, { by: 'rank' });
  const maker = await makerOf(pid);
  for (const p of players) {
    const mine = await getMine(pid, p.member);
    if (mine) await dropFromTotals(p.member, mine, p.member === maker);
    await redis.del(meKey(pid, p.member));
  }
  await redis.del(`puzzle:${pid}`, ...boardKeys(pid), `first:${pid}`, `stats:${pid}`, `post:${postId}`);
};

/** Who made a player island (null for dailies and test islands). */
export const makerOf = async (pid: string): Promise<string | null> => (await redis.hGet(`puzzle:${pid}`, 'by')) || null;

/** An island's record is going: take it back out of the player's all-time totals (`own`: they made it, so its slimes never counted). */
const dropFromTotals = async (user: string, mine: Mine, own: boolean): Promise<void> => {
  if (mine.best > 0 && !own) await addPushed(user, -mine.best);
  if (mine.star) {
    await redis.incrBy(`stars:${user}`, -1);
    await addStar(user, -1);
  }
};

/** Testing aid for mods: forget a user's record on a puzzle. */
export const resetMine = async (pid: string, user: string): Promise<boolean> => {
  const mine = await getMine(pid, user);
  if (!mine) return false;
  if (!pid.startsWith('test-')) await dropFromTotals(user, mine, (await makerOf(pid)) === user);
  await redis.zRem(`lb:${pid}`, [user]);
  await redis.hIncrBy(`first:${pid}`, String(mine.firstTry), -1);
  await redis.del(meKey(pid, user));
  return true;
};

// ---- newcomers ----
// The hand and the first-turn preview are for someone's very first push, on whichever
// post that is, and again for someone who has not played for LAPSE_DAYS. Players from
// before this was recorded are placed by their streak's last day, or a run on this island.
const LAPSE_DAYS = 30;

export const isNewcomer = async (user: string, mine: Mine | null): Promise<boolean> => {
  const [pushed, last] = await Promise.all([redis.get(`pushed:${user}`), redis.hGet(`streak:${user}`, 'last')]);
  const seen = Math.max(Number(pushed) || 0, (last && Date.parse(last)) || 0);
  if (seen > 0) return Date.now() - seen > LAPSE_DAYS * DAY_MS;
  return !mine;
};

export const markPushed = async (user: string): Promise<void> => {
  await redis.set(`pushed:${user}`, String(Date.now()));
};

// ---- things met ----
// The first time someone plays an island with a thing they haven't met, its name and a
// few words float over it on turn 1. Kept per account, so it works in the app too.

/** The things on this level the player hasn't met yet. */
export const unmetThings = async (user: string | null, level: Level): Promise<ThingKind[]> => {
  const kinds = thingsOf(level);
  if (!kinds.length || !user) return kinds;
  const met = await redis.hGetAll(`met:${user}`);
  return kinds.filter((k) => !met[k]);
};

/** After their first push on a level: its things are met. */
export const markMet = async (user: string, level: Level): Promise<void> => {
  const kinds = thingsOf(level);
  if (kinds.length) await redis.hSet(`met:${user}`, Object.fromEntries(kinds.map((k) => [k, '1'])));
};

// ---- streaks ----
// A daily counts toward your streak only when you finish a run on its own day.
const bumpStreak = async (user: string, pid: string) => {
  if (todayId() !== pid) return;
  const s = await redis.hGetAll(`streak:${user}`);
  if (s.last && s.last >= pid) return;
  const yesterday = todayId(Date.parse(pid) - DAY_MS);
  const count = s.last === yesterday ? Number(s.count ?? 0) + 1 : 1;
  const best = Math.max(count, Number(s.best ?? 0) || 0);
  await redis.hSet(`streak:${user}`, { last: pid, count: String(count), best: String(best) });
  await noteStreak(user, count);
};

export const getStreak = async (user: string): Promise<number> => {
  const s = await redis.hGetAll(`streak:${user}`);
  if (!s.last) return 0;
  const today = todayId();
  const yesterday = todayId(Date.now() - DAY_MS);
  return s.last === today || s.last === yesterday ? Number(s.count ?? 0) : 0;
};

// ---- leaderboard & standing ----
export const decode = decodeRank;

export const playerCount = (pid: string) => redis.zCard(`lb:${pid}`);

/**
 * Players and clears on an island, kept for half a minute: feed cards ask on every
 * view, and counting clears reads every clearer's entry.
 *
 *   counts:{pid}   hash  players, clears (expires after COUNTS_S)
 */
const COUNTS_S = 30;
export const islandCounts = async (pid: string, foes: number): Promise<{ players: number; clears: number }> => {
  const kept = await redis.hGetAll(`counts:${pid}`);
  if (kept.players !== undefined && kept.clears !== undefined) return { players: Number(kept.players), clears: Number(kept.clears) };
  const [players, clears] = await Promise.all([playerCount(pid), clearCount(pid, foes)]);
  await redis.hSet(`counts:${pid}`, { players: String(players), clears: String(clears) });
  await redis.expire(`counts:${pid}`, COUNTS_S);
  return { players, clears };
};

/** Players whose best is every foe pushed off, read from the leaderboard (so it counts every player there ever was). */
export const clearCount = async (pid: string, foes: number): Promise<number> => {
  await upgradeBoard(pid);
  return (await redis.zRange(`lb:${pid}`, 0, atLeastRank(foes), { by: 'score' })).length;
};

export const leaderboard = async (pid: string, start: number, stop: number): Promise<LeaderboardRow[]> => {
  await upgradeBoard(pid);
  const rows = await redis.zRange(`lb:${pid}`, start, stop, { by: 'rank' });
  return Promise.all(
    rows.map(async (r, i) => {
      const [avatar, stars] = await Promise.all([avatarOf(r.member), getStars(r.member)]);
      return { rank: start + i + 1, username: r.member, ...decode(r.score), avatar, stars };
    })
  );
};

export const myRow = async (pid: string, user: string): Promise<LeaderboardRow | null> => {
  await upgradeBoard(pid);
  const [rank, score] = await Promise.all([redis.zRank(`lb:${pid}`, user), redis.zScore(`lb:${pid}`, user)]);
  if (rank === undefined || score === undefined) return null;
  const [avatar, stars] = await Promise.all([avatarOf(user), getStars(user)]);
  return { rank: rank + 1, username: user, ...decode(score), avatar, stars };
};

export const standing = async (puzzle: Puzzle, user: string, mine: Mine): Promise<Standing> => {
  const [me, players, firstRaw, top] = await Promise.all([
    myRow(puzzle.id, user),
    playerCount(puzzle.id),
    redis.hGetAll(`first:${puzzle.id}`),
    leaderboard(puzzle.id, 0, 2),
  ]);
  const rank = me?.rank ?? null;
  const rival = rank && rank > 1 ? ((await leaderboard(puzzle.id, rank - 2, rank - 2))[0] ?? null) : null;
  const firstTries = Array.from({ length: puzzle.level.foes.length + 1 }, (_, s) => Math.max(0, Number(firstRaw[String(s)] ?? 0)));
  return { mine, rank, players, firstTries, top, rival };
};
