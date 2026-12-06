import { redis } from '@devvit/web/server';
import { dayAfter, firstDay, todayId } from './days';
import { cameoDays, keepOff, parseNames } from './cameo';
import { resetMine } from './game';
import { forgetTallies } from './tally';
import { removeStreakFlair } from './social';

/*
 * "Delete my data": everything this subreddit's Pushover stores about one player.
 *
 *   me:{day}:{user} and their leaderboard place      every daily since the first
 *   streak:{user}, avatar:{user}, pushed:{user}, stars:{user}, met:{user}
 *   followers, flair:ours                             their entry
 *   cameo:days:{user}, knocked:{day}                  their name comes off every island it
 *                                                     was on, and cameo:off keeps it off
 *   me:{pid}:{user} and their place on every listed player-made island
 *   crowned                                           a day they were #1 keeps a blank
 *                                                     in place of their name
 *   their user flair, only if it's the streak flair Pushover set
 *
 * Left alone: records on test posts (their ids can't be listed). Islands the player posted and their score comments are their own posts and
 * comments on Reddit, which they delete there; deleting an island post also deletes
 * the island and its records here (forgetPost in game.ts).
 */

const MAX_DAYS = 1000;

export const deleteUserData = async (user: string): Promise<void> => {
  const end = dayAfter(todayId());
  for (let day = await firstDay(), i = 0; day <= end && i < MAX_DAYS; day = dayAfter(day), i++) {
    await resetMine(day, user);
  }
  for (const { member: postId } of await redis.zRange('islands', 0, -1, { by: 'rank' })) {
    const pid = await redis.get(`post:${postId}`);
    if (pid) await resetMine(pid, user);
  }
  // Their #1 days stay taken (nobody else is crowned for them), with no name.
  const crowned = await redis.hGetAll('crowned');
  const theirs = Object.keys(crowned).filter((day) => crowned[day] === user);
  if (theirs.length > 0) await redis.hSet('crowned', Object.fromEntries(theirs.map((day) => [day, '-'])));

  for (const day of await cameoDays(user)) {
    const names = parseNames((await redis.hGet(`puzzle:${day}`, 'names')) ?? undefined);
    if (names) await redis.hSet(`puzzle:${day}`, { names: JSON.stringify(names.map((n) => (n === user ? null : n))) });
    await redis.hDel(`knocked:${day}`, [user]);
  }
  await keepOff(user);
  await forgetTallies(user);
  await redis.del(`cameo:days:${user}`);

  await removeStreakFlair(user);
  await redis.del(`streak:${user}`, `avatar:${user}`, `pushed:${user}`, `stars:${user}`, `met:${user}`);
  await redis.hDel('followers', [user]);
};
