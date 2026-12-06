import { redis } from '@devvit/web/server';
import { upgradeBoard } from './board';

/*
 * All-time player totals, for the leaderboard post (see hall.ts). Kept up to date as
 * runs are recorded; "Pushover: rebuild the leaderboards" recomputes them from the
 * islands' own records.
 *
 *   all:stars    zset   user -> bonus stars earned
 *   all:pushed   zset   user -> slimes pushed off: their best on every island, added up.
 *                       Everyone who has played is in it, at 0 until they push one off.
 *   all:streak   zset   user -> longest daily streak
 *   all:firsts   zset   user -> dailies they finished #1 on
 *   crowned      hash   day id -> who finished #1 that day (set once, when the next daily is posted)
 */

export const TALLIES = ['stars', 'pushed', 'streak', 'firsts'] as const;
export type Tally = (typeof TALLIES)[number];

const quietly = async (what: string, fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (error) {
    console.warn(`tally ${what} failed`, error);
  }
};

/** Add to (or, for a record that's gone, take from) a player's slimes pushed off. */
export const addPushed = (user: string, by: number) => (by !== 0 ? quietly('pushed', () => redis.zIncrBy('all:pushed', user, by)) : Promise.resolve());

/** Puts a player on the all-time board the first time they play, before they've pushed anyone off. */
export const notePlayer = (user: string) => quietly('player', () => redis.zIncrBy('all:pushed', user, 0));

export const addStar = (user: string, by = 1) => quietly('stars', () => redis.zIncrBy('all:stars', user, by));

export const noteStreak = (user: string, count: number) =>
  quietly('streak', async () => {
    const best = (await redis.zScore('all:streak', user)) ?? 0;
    if (count > best) await redis.zAdd('all:streak', { member: user, score: count });
  });

/** The day's #1, crowned once. Returns who, if this call crowned them. */
export const crown = async (day: string): Promise<string | null> => {
  if (await redis.hGet('crowned', day)) return null;
  await upgradeBoard(day);
  const top = (await redis.zRange(`lb:${day}`, 0, 0, { by: 'rank' }))[0]?.member;
  if (!top) return null;
  await redis.hSet('crowned', { [day]: top });
  await redis.zIncrBy('all:firsts', top, 1);
  return top;
};

export const crownedOn = async (day: string): Promise<string | null> => (await redis.hGet('crowned', day)) ?? null;

/** A player deleted their data: off every all-time board. */
export const forgetTallies = async (user: string) => {
  for (const t of TALLIES) await redis.zRem(`all:${t}`, [user]);
};
