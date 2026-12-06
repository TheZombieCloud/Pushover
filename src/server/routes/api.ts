import { Hono, type Context } from 'hono';
import { context, reddit } from '@devvit/web/server';
import type {
  Cameo,
  DailiesResponse,
  HallIslandsResponse,
  HallPlayersResponse,
  IslandKind,
  IslandSort,
  MakerStats,
  PlayerSort,
  ErrorResponse,
  FollowResponse,
  InitResponse,
  IslandsResponse,
  LeaderboardResponse,
  MakeResponse,
  ReplayResponse,
  RunResponse,
  ShareResponse,
} from '../../shared/api';
import { WEEKDAY_NAMES, WEEKDAYS } from '../../shared/pool';
import { runLevel } from '../../shared/sim';
import { checkLevel } from '../../shared/validate';
import {
  MADE_PER_DAY,
  claimMade,
  releaseMade,
  clearCount,
  createIsland,
  getBestMoves,
  getMine,
  getPuzzle,
  getStars,
  getStreak,
  isNewcomer,
  unmetThings,
  markMet,
  markPushed,
  islandCounts,
  latestIslands,
  leaderboard,
  listIsland,
  myRow,
  parseMoves,
  playerCount,
  puzzleIdForPost,
  noteTurn,
  recordRun,
  settleLeftRun,
  standing,
} from '../core/game';
import { journeyRoutes, trackEnd, trackTurn } from '../core/journey';
import { createIslandPost, scoreThread } from '../core/post';
import { count, countRun } from '../core/stats';
import { noteDailyPost, recentDailies } from '../core/dailies';
import { cameoFor, parseNames } from '../core/cameo';
import { dailyNumber, dayBefore, todayId } from '../core/days';
import { hallPostId, islandBoard, playerBoard } from '../core/hall';
import { redis } from '@devvit/web/server';
import { follow, isFollowing, updatePlayerFlair } from '../core/social';

export const api = new Hono();

api.route('/telemetry', journeyRoutes);

const fail = (c: Context, message: string, code: 400 | 401 | 404 = 400) =>
  c.json<ErrorResponse>({ status: 'error', message }, code);

const current = async () => {
  const [username, pid] = await Promise.all([reddit.getCurrentUsername(), puzzleIdForPost(context.postId)]);
  return { username: username ?? null, puzzle: await getPuzzle(pid) };
};

/** On today's daily: how it went for a player who was a slime on yesterday's. */
const yesterdayFor = async (pid: string, user: string): Promise<(Cameo & { number: number }) | null> => {
  if (pid !== todayId()) return null;
  const day = dayBefore(pid);
  const cameo = await cameoFor(day, parseNames((await redis.hGet(`puzzle:${day}`, 'names')) ?? undefined), user);
  return cameo ? { ...cameo, number: await dailyNumber(day) } : null;
};

/** On an island this player made: how it's going. */
const makerFor = async (puzzle: Awaited<ReturnType<typeof getPuzzle>>, user: string): Promise<MakerStats | null> => {
  if (puzzle.by !== user) return null;
  const foes = puzzle.level.foes.length;
  const [players, clears, firstTry] = await Promise.all([
    playerCount(puzzle.id),
    clearCount(puzzle.id, foes),
    redis.hGet(`first:${puzzle.id}`, String(foes)),
  ]);
  return { players, clears, firstTryClears: Math.max(0, Number(firstTry ?? 0) || 0) };
};

api.get('/init', async (c) => {
  const { username, puzzle } = await current();
  // The feed card is seen far more than the post is opened: it gets only what it shows,
  // with the island's player counts from a short-lived copy.
  const card = c.req.query('from') === 'card';
  const [{ players, clears }, leaders, hall] = await Promise.all([
    islandCounts(puzzle.id, puzzle.level.foes.length),
    card ? Promise.resolve([]) : leaderboard(puzzle.id, 0, 0),
    card ? Promise.resolve(null) : hallPostId().catch(() => null),
    count(puzzle.id, card ? 'views' : 'opens'),
    noteDailyPost(context.postId, puzzle.id).catch((error: unknown) => console.warn('noting the daily post failed', error)),
  ]);
  const base = { username, puzzle, players, clears, best: leaders[0] ?? null, subreddit: context.subredditName ?? '' };
  const hallUrl = hall && context.subredditName ? `https://reddit.com/r/${context.subredditName}/comments/${hall}` : null;
  const none = { cameo: null, yesterday: null, maker: null, hallUrl };
  if (!username) return c.json<InitResponse>({ ...base, ...none, streak: 0, stars: 0, standing: null, following: false, newcomer: true, unmet: card ? [] : await unmetThings(null, puzzle.level) });
  if (card) {
    const [mine, streak, stars, cameo] = await Promise.all([getMine(puzzle.id, username), getStreak(username), getStars(username), cameoFor(puzzle.id, puzzle.names, username)]);
    // The card shows only your best: no rank, rival or spread.
    const standing = mine ? { mine, rank: null, players, firstTries: [], top: [], rival: null } : null;
    return c.json<InitResponse>({ ...base, ...none, cameo, streak, stars, standing, following: false, newcomer: false, unmet: [] });
  }
  // A run left part way last time (the post was reloaded) counts as it stood.
  await settleLeftRun(puzzle, username).catch((error: unknown) => console.warn('settling a left run failed', error));
  const [mine, streak, stars, following, cameo, yesterday, maker] = await Promise.all([
    getMine(puzzle.id, username),
    getStreak(username),
    getStars(username),
    isFollowing(username),
    cameoFor(puzzle.id, puzzle.names, username),
    yesterdayFor(puzzle.id, username),
    makerFor(puzzle, username),
  ]);
  return c.json<InitResponse>({
    ...base,
    streak,
    stars,
    following,
    cameo,
    yesterday,
    maker,
    hallUrl,
    standing: mine ? await standing(puzzle, username, mine) : null,
    newcomer: await isNewcomer(username, mine),
    unmet: await unmetThings(username, puzzle.level),
  });
});

// After each turn: replay what's been played so far and report journey progress.
api.post('/turn', async (c) => {
  const { username, puzzle } = await current();
  const body = await c.req.json<{ moves?: unknown }>().catch(() => ({ moves: null }));
  const moves = parseMoves(body.moves, puzzle.level);
  if (!moves) return fail(c, 'Bad moves');
  const r = runLevel(puzzle.level, moves);
  if (moves.length === 1) {
    await count(puzzle.id, 'started');
    if (username) await Promise.all([markPushed(username), markMet(username, puzzle.level)]);
  }
  if (username) await noteTurn(puzzle, username, moves);
  await trackTurn(c, puzzle, r.turnsPlayed, r.outs);
  return c.json({ ok: true });
});

// A finished run: replay it, score it, keep the best.
api.post('/run', async (c) => {
  const { username, puzzle } = await current();
  if (!username) return fail(c, 'Log in to play', 401);
  const body = await c.req.json<{ moves?: unknown }>().catch(() => ({ moves: null }));
  const moves = parseMoves(body.moves, puzzle.level);
  if (!moves) return fail(c, 'Bad moves');
  const out = await recordRun(puzzle, username, moves);
  if (!out.ok) return fail(c, out.error);
  await trackEnd(c, puzzle, out.result);
  // A player's best only improves to a full clear once: that run is their first clear.
  await countRun(puzzle, out.result, out.improved && out.result.score === puzzle.level.foes.length ? out.mine.runs : null);
  const [streak, stars] = await Promise.all([getStreak(username), getStars(username)]);
  if ((out.first && puzzle.number > 0) || out.newStar) await updatePlayerFlair(username, streak, stars);
  return c.json<RunResponse>({
    result: out.result,
    standing: await standing(puzzle, username, out.mine),
    streak,
    stars,
    improved: out.improved,
  });
});

api.get('/leaderboard', async (c) => {
  const { username, puzzle } = await current();
  const [rows, you] = await Promise.all([
    leaderboard(puzzle.id, 0, 49),
    username ? myRow(puzzle.id, username) : Promise.resolve(null),
  ]);
  return c.json<LeaderboardResponse>({ rows, you });
});

// Your best run on this island, to watch again.
api.get('/replay', async (c) => {
  const { username, puzzle } = await current();
  return c.json<ReplayResponse>({ moves: username ? await getBestMoves(puzzle.id, username) : null });
});

// A player posts an island they made. It arrives with the maker's own line of moves:
// replayed here, that proves the island can be beaten.
api.post('/levels', async (c) => {
  const username = await reddit.getCurrentUsername();
  if (!username) return fail(c, 'Log in to post an island', 401);
  const body = await c.req.json<{ level?: unknown; solution?: unknown }>().catch(() => ({ level: null, solution: null }));
  const checked = checkLevel(body.level, body.solution);
  if (!checked.ok) return fail(c, checked.error);
  if (!(await claimMade(username))) return fail(c, `That’s ${MADE_PER_DAY} islands today. Post more tomorrow`);
  try {
    const puzzle = await createIsland(checked.level, username);
    const post = await createIslandPost(puzzle);
    const url = `https://reddit.com/r/${context.subredditName}/comments/${post.id}`;
    await listIsland(post.id, puzzle, url);
    return c.json<MakeResponse>({ ok: true, url });
  } catch (error) {
    console.error('posting an island failed', error);
    await releaseMade(username).catch(() => undefined);
    return fail(c, 'Couldn’t post the island. Try again');
  }
});

// Other dailies, for the results sheet: today's (from an older post) and earlier ones not cleared yet.
api.get('/dailies', async (c) => {
  const username = await reddit.getCurrentUsername();
  const sub = context.subredditName;
  if (!sub) return c.json<DailiesResponse>({ today: null, earlier: [] });
  return c.json<DailiesResponse>(
    await recentDailies(context.postId, username ?? null, (postId) => `https://reddit.com/r/${sub}/comments/${postId}`)
  );
});

// The leaderboard post.
const PLAYER_SORTS: PlayerSort[] = ['pushed', 'stars', 'streak', 'firsts'];
const ISLAND_SORTS: IslandSort[] = ['new', 'played', 'hardest'];
const ISLAND_KINDS: IslandKind[] = ['all', 'daily', 'player'];
const pick = <T extends string>(options: T[], value: string | undefined): T => options.find((o) => o === value) ?? options[0]!;

api.get('/hall/players', async (c) => {
  const username = await reddit.getCurrentUsername();
  return c.json<HallPlayersResponse>(await playerBoard(pick(PLAYER_SORTS, c.req.query('sort')), username ?? null));
});

api.get('/hall/islands', async (c) => {
  const sub = context.subredditName;
  if (!sub) return c.json<HallIslandsResponse>({ rows: [] });
  return c.json<HallIslandsResponse>({
    rows: await islandBoard(pick(ISLAND_SORTS, c.req.query('sort')), pick(ISLAND_KINDS, c.req.query('kind')), sub),
  });
});

// The newest player-made islands, for the results sheet.
api.get('/islands', async (c) => c.json<IslandsResponse>({ islands: await latestIslands(context.postId) }));

const dayName = (short: string) => WEEKDAY_NAMES[WEEKDAYS.findIndex((d) => d === short)] ?? short;

api.post('/share', async (c) => {
  const { username, puzzle } = await current();
  if (!username) return fail(c, 'Log in to share', 401);
  const mine = await getMine(puzzle.id, username);
  if (!mine) return fail(c, 'Finish a run first');
  const postId = context.postId;
  if (!postId) return fail(c, 'No post to comment on', 404);
  const foes = puzzle.level.foes.length;
  const me = await myRow(puzzle.id, username);
  const players = await playerCount(puzzle.id);
  const label = puzzle.number > 0 ? `Pushover No. ${puzzle.number} · ${dayName(puzzle.weekday)}` : 'Pushover';
  const pips = '🟨'.repeat(mine.best) + '⬛'.repeat(Math.max(0, foes - mine.best));
  const top = me && players > 1 ? ` · top ${Math.max(1, Math.ceil((me.rank / players) * 100))}%` : '';
  // Three short lines; no moves, so nothing is spoiled.
  const text =
    `**${label}**  \n` +
    `${pips} **${mine.best}/${foes}** pushed off${top}  \n` +
    `First try: ${mine.firstTry}/${foes} · best on ${mine.bestAt === 1 ? 'the first run' : `run ${mine.bestAt}`}`;
  // Always from the player's own account, as a reply to the post's one stickied
  // scores comment. Never from the app account.
  let comment;
  try {
    try {
      comment = await reddit.submitComment({ id: await scoreThread(postId), text, runAs: 'USER' });
    } catch (error) {
      // The scores comment may have been deleted: check it, replace it if so, try once more.
      console.warn('score comment failed, checking the scores comment', error);
      comment = await reddit.submitComment({ id: await scoreThread(postId, true), text, runAs: 'USER' });
    }
  } catch (error) {
    console.error('score comment failed', error);
    return fail(c, 'Couldn’t post your comment right now');
  }
  return c.json<ShareResponse>({ ok: true, commentUrl: comment?.permalink ? `https://reddit.com${comment.permalink}` : null });
});

api.post('/follow', async (c) => {
  const username = await reddit.getCurrentUsername();
  if (!username) return fail(c, 'Log in to follow', 401);
  try {
    return c.json<FollowResponse>({ ok: true, subscribed: await follow(username) });
  } catch (error) {
    console.error('follow failed', error);
    return fail(c, 'Couldn’t follow right now');
  }
});
