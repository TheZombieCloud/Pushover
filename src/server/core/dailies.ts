import { redis } from '@devvit/web/server';
import type { DailiesResponse, DailyLink } from '../../shared/api';
import { dayBefore, firstDay, isDailyId, todayId } from './days';
import { getMine, getPuzzle } from './game';

/*
 * Links between the daily posts, so a player who is done with one can go on to another.
 *
 *   posted:{day}   string   the daily post made for that day (written when it is posted,
 *                           see ensureDailyPost; posts from before that are noted the
 *                           first time someone opens them)
 */

const LOOKBACK_DAYS = 14;
const SHOWN = 3;

const isPostId = (id: string | null | undefined): id is `t3_${string}` => !!id && id.startsWith('t3_');

/** A daily post opened that has no posted:{day} record yet: remember it, so other dailies can link to it. */
export const noteDailyPost = async (postId: string | undefined, pid: string): Promise<void> => {
  if (!postId || !isDailyId(pid)) return;
  if ((await redis.get(`post:${postId}`)) !== pid) return;
  if (isPostId(await redis.get(`posted:${pid}`))) return;
  await redis.set(`posted:${pid}`, postId);
};

/**
 * Today's daily, unless that's the post being viewed, and the newest earlier dailies
 * this player hasn't cleared (not played first, then not cleared, newest first).
 */
export const recentDailies = async (
  here: string | undefined,
  user: string | null,
  urlOf: (postId: string) => string
): Promise<DailiesResponse> => {
  const [first, today] = [await firstDay(), todayId()];
  let todayLink: DailyLink | null = null;
  const unplayed: DailyLink[] = [];
  const unfinished: DailyLink[] = [];
  let day = today;
  for (let i = 0; i < LOOKBACK_DAYS && day >= first; i++, day = dayBefore(day)) {
    const postId = await redis.get(`posted:${day}`);
    if (!isPostId(postId) || postId === here) continue;
    const [puzzle, mine] = await Promise.all([getPuzzle(day), user ? getMine(day, user) : Promise.resolve(null)]);
    const foes = puzzle.level.foes.length;
    const link: DailyLink = { url: urlOf(postId), number: puzzle.number, weekday: puzzle.weekday, foes, best: mine ? mine.best : null };
    if (day === today) todayLink = link;
    else if (link.best === null) unplayed.push(link);
    else if (link.best < foes) unfinished.push(link);
  }
  return { today: todayLink, earlier: [...unplayed, ...unfinished].slice(0, SHOWN) };
};
