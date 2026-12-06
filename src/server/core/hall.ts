import { reddit, redis } from '@devvit/web/server';
import { peekOf } from '../../shared/api';
import type { IslandKind, IslandRow, IslandSort, PlayerRow, PlayerSort } from '../../shared/api';
import type { Level } from '../../shared/sim';
import { WEEKDAY_NAMES, WEEKDAYS } from '../../shared/pool';
import { dayAfter, dayBefore, firstDay, isDailyId, todayId } from './days';
import { avatarOf } from './avatars';
import { clearCount, decode, getPuzzle, makerOf } from './game';
import { TALLIES, crown } from './tally';

/*
 * The leaderboard post: one pinned post with every player's all-time totals and every
 * island, daily or player-made, each a tap from its post.
 *
 *   hall:post   string   id of the leaderboard post
 *
 * Totals live in tally.ts. Islands are read from what the game already keeps:
 * posted:{day} for dailies, islands / island:{postId} for player islands.
 */

const SHOWN = 50;
const MAX_ISLANDS = 120;
const MAX_DAYS = 400;
/** Below this many players, a clear rate says nothing: such islands sort after the rest under "hardest". */
const HARDEST_MIN_PLAYERS = 3;

const isPostId = (id: string | null | undefined): id is `t3_${string}` => !!id && id.startsWith('t3_');
const dayName = (short: string) => WEEKDAY_NAMES[WEEKDAYS.findIndex((d) => d === short)] ?? short;

export const hallPostId = async (): Promise<`t3_${string}` | null> => {
  const id = await redis.get('hall:post');
  return isPostId(id) ? id : null;
};

/** Posts the leaderboard and pins it, or returns the one already up (pinning it again if it lost its pin). */
export const ensureHallPost = async (subredditName: string): Promise<string> => {
  const existing = await hallPostId();
  if (existing) {
    try {
      const post = await reddit.getPostById(existing);
      if (!post.removed) {
        if (!post.isStickied()) await pin(post);
        return existing;
      }
    } catch (error) {
      console.warn('leaderboard post is gone, making a new one', error);
    }
  }
  const post = await reddit.submitCustomPost({
    subredditName,
    title: 'Pushover leaderboards: top players and every island',
    entry: 'hall',
    textFallback: { text: 'The Pushover leaderboards: all-time top players, and every island to play. Comments here are for feedback.' },
  });
  await redis.set('hall:post', post.id);
  await pin(post);
  return post.id;
};

/** Pins the leaderboard in the top slot. */
const pin = async (post: { sticky: (position?: 1 | 2 | 3 | 4) => Promise<void> }) => {
  try {
    await post.sticky(1);
  } catch (error) {
    console.warn('pinning the leaderboard failed', error);
  }
};

export const forgetHallPost = async (postId: string) => {
  if ((await redis.get('hall:post')) === postId) await redis.del('hall:post');
};

const rowFor = async (username: string, rank: number): Promise<PlayerRow> => {
  const [[stars, pushed, streak, firsts], avatar] = await Promise.all([
    Promise.all(TALLIES.map((t) => redis.zScore(`all:${t}`, username))),
    avatarOf(username),
  ]);
  return { rank, username, avatar, stars: stars ?? 0, pushed: pushed ?? 0, streak: streak ?? 0, firsts: firsts ?? 0 };
};

/**
 * Everyone who has played (all:pushed holds them all), most first by `sort`; ties, and
 * players with none of it yet, go by slimes pushed off.
 */
export const playerBoard = async (sort: PlayerSort, user: string | null): Promise<{ rows: PlayerRow[]; you: PlayerRow | null; me: string | null }> => {
  const [roster, ranked] = await Promise.all([
    redis.zRange('all:pushed', 0, -1, { by: 'rank', reverse: true }),
    sort === 'pushed' ? Promise.resolve([]) : redis.zRange(`all:${sort}`, 0, -1, { by: 'rank', reverse: true }),
  ]);
  const pushed = new Map(roster.map((r) => [r.member, r.score]));
  const by = sort === 'pushed' ? pushed : new Map(ranked.map((r) => [r.member, r.score]));
  const names = [...new Set([...ranked.map((r) => r.member), ...roster.map((r) => r.member)])];
  names.sort((a, b) => (by.get(b) ?? 0) - (by.get(a) ?? 0) || (pushed.get(b) ?? 0) - (pushed.get(a) ?? 0));
  const rows = await Promise.all(names.slice(0, SHOWN).map((name, i) => rowFor(name, i + 1)));
  const at = user && !rows.some((r) => r.username === user) ? names.indexOf(user) : -1;
  const you = user && at >= 0 ? await rowFor(user, at + 1) : null;
  return { rows, you, me: user };
};

/** Run `fn` over `items`, BATCH at a time, keeping the order. */
const BATCH = 20;
const inBatches = async <T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(...(await Promise.all(items.slice(i, i + BATCH).map(fn))));
  return out;
};

/**
 * Every island, dailies and player-made, read in batches and kept for a couple of
 * minutes: the tabs and sorts all come from the one list.
 *
 *   hall:islands   string  JSON IslandRow[] (expires after ISLANDS_S)
 */
const ISLANDS_S = 120;
const allIslands = async (subredditName: string): Promise<IslandRow[]> => {
  const kept = await redis.get('hall:islands');
  if (kept) {
    try {
      const rows: IslandRow[] = JSON.parse(kept);
      return rows;
    } catch {
      // Rebuilt below.
    }
  }
  const urlOf = (postId: string) => `https://reddit.com/r/${subredditName}/comments/${postId}`;
  const days: string[] = [];
  const first = await firstDay();
  for (let day = todayId(), i = 0; day >= first && i < MAX_DAYS; day = dayBefore(day), i++) days.push(day);
  const dailies = await inBatches(days, async (day): Promise<IslandRow | null> => {
    const postId = await redis.get(`posted:${day}`);
    if (!isPostId(postId)) return null;
    const puzzle = await getPuzzle(day);
    const foes = puzzle.level.foes.length;
    const [players, clears] = await Promise.all([redis.zCard(`lb:${day}`), clearCount(day, foes)]);
    return { url: urlOf(postId), title: `No. ${puzzle.number} · ${dayName(puzzle.weekday)}`, daily: true, foes, turns: puzzle.level.turns, players, clears, at: Date.parse(day), peek: peekOf(puzzle.level) };
  });
  const islands = await redis.zRange('islands', 0, MAX_ISLANDS - 1, { by: 'rank', reverse: true });
  const made = await inBatches(islands, async ({ member: postId, score: at }): Promise<IslandRow | null> => {
    const [h, pid] = await Promise.all([redis.hGetAll(`island:${postId}`), redis.get(`post:${postId}`)]);
    if (!h.url || !h.by || !pid) return null;
    const stored = await redis.hGet(`puzzle:${pid}`, 'level');
    if (!stored) return null;
    const level: Level = JSON.parse(stored);
    const foes = Number(h.foes ?? 0);
    const [players, clears] = await Promise.all([redis.zCard(`lb:${pid}`), clearCount(pid, foes)]);
    return { url: h.url, title: `by u/${h.by}`, daily: false, foes, turns: Number(h.turns ?? 0), players, clears, at, peek: peekOf(level) };
  });
  const rows = [...dailies, ...made].filter((r): r is IslandRow => r !== null);
  await redis.set('hall:islands', JSON.stringify(rows));
  await redis.expire('hall:islands', ISLANDS_S);
  return rows;
};

/** Every island: dailies (with posts) and player islands, with players and clears. */
export const islandBoard = async (sort: IslandSort, kind: IslandKind, subredditName: string): Promise<IslandRow[]> => {
  const rows = (await allIslands(subredditName)).filter((r) => (kind === 'all' ? true : kind === 'daily' ? r.daily : !r.daily));
  const rate = (r: IslandRow) => (r.players >= HARDEST_MIN_PLAYERS ? r.clears / r.players : 2);
  rows.sort((a, b) =>
    sort === 'played' ? b.players - a.players || b.at - a.at : sort === 'hardest' ? rate(a) - rate(b) || b.players - a.players : b.at - a.at
  );
  return rows.slice(0, SHOWN);
};

/**
 * Recompute every all-time total from the islands' own records: each daily's and each
 * player island's leaderboard, every player's stars and streak, and each finished
 * daily's #1 (days already crowned keep their crown). Safe to run again.
 */
export const rebuildHall = async (): Promise<{ players: number; islands: number }> => {
  const pids: string[] = [];
  const today = todayId();
  const first = await firstDay();
  for (let day = first, i = 0; day <= today && i < MAX_DAYS; day = dayAfter(day), i++) pids.push(day);
  for (const { member: postId } of await redis.zRange('islands', 0, -1, { by: 'rank' })) {
    const pid = await redis.get(`post:${postId}`);
    if (pid) pids.push(pid);
  }
  const pushed = new Map<string, number>();
  let islands = 0;
  for (const pid of pids) {
    const rows = await redis.zRange(`lb:${pid}`, 0, -1, { by: 'rank' });
    if (rows.length) islands++;
    // Everyone who played is on the board; slimes on an island you made yourself don't count.
    const maker = isDailyId(pid) ? null : await makerOf(pid);
    for (const r of rows) pushed.set(r.member, (pushed.get(r.member) ?? 0) + (r.member === maker ? 0 : decode(r.score).score));
  }
  // Longest streaks: what the board had, and what each player's record says, whichever is longer.
  const longest = new Map<string, number>();
  for (const user of pushed.keys()) {
    const [had, kept] = await Promise.all([redis.zScore('all:streak', user), redis.hGetAll(`streak:${user}`)]);
    longest.set(user, Math.max(had ?? 0, Number(kept.best ?? 0) || 0, Number(kept.count ?? 0) || 0));
  }
  for (const t of TALLIES) await redis.del(`all:${t}`);
  // A day's crown was given at the end of that day and stays with who had it then, even
  // if someone passed them on that island later: count the kept crowns again.
  const crowned = await redis.hGetAll('crowned');
  for (const who of Object.values(crowned)) if (who && who !== '-') await redis.zIncrBy('all:firsts', who, 1);
  for (const [user, n] of pushed) {
    const stars = await redis.get(`stars:${user}`);
    const streak = longest.get(user) ?? 0;
    await redis.zAdd('all:pushed', { member: user, score: n }); // everyone who played, even at 0
    if (Number(stars) > 0) await redis.zAdd('all:stars', { member: user, score: Number(stars) });
    if (Number(streak) > 0) await redis.zAdd('all:streak', { member: user, score: Number(streak) });
  }
  for (const pid of pids) if (isDailyId(pid) && pid < today) await crown(pid);
  return { players: pushed.size, islands };
};
