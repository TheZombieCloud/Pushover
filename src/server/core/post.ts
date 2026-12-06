import { context, reddit, redis } from '@devvit/web/server';
import type { Puzzle } from '../../shared/api';
import { WEEKDAY_NAMES, WEEKDAYS } from '../../shared/pool';
import { twistOf } from '../../shared/twist';
import { noteDailyPost } from './dailies';
import { dayBefore } from './days';
import { getPuzzle, getStars, getStreak, linkPost, randomTestPuzzle, savePuzzle, todayId } from './game';
import { updatePlayerFlair } from './social';
import { crown, crownedOn } from './tally';
import { yesterdaysDare } from './stats';

const dayName = (short: string) => WEEKDAY_NAMES[WEEKDAYS.findIndex((d) => d === short)] ?? short;

const goal = (p: Puzzle) => `push ${p.level.foes.length} slimes off in ${p.level.turns} turns`;

const fallback = (puzzle: Puzzle) => ({
  text: `Pushover: ${goal(puzzle)}. Everyone's moves are shown as arrows; plan yours and push them off the island.`,
});

const SCORES_TEXT =
  'Scores for this island go in the replies to this comment. After a run, press "Comment my score" to add yours.';

const isCommentId = (id: string | undefined): id is `t1_${string}` => !!id && id.startsWith('t1_');

/**
 * The one stickied comment on a game post that score comments are replies to.
 *
 *   sticky:{postId}   string   id of that comment
 *
 * With `check`, a stored comment is looked up first and replaced if it is gone
 * (used after a reply to it failed).
 */
export const scoreThread = async (postId: `t3_${string}`, check = false): Promise<`t1_${string}`> => {
  const key = `sticky:${postId}`;
  const stored = await redis.get(key);
  if (isCommentId(stored)) {
    if (!check) return stored;
    try {
      const existing = await reddit.getCommentById(stored);
      if (!existing.removed) return stored;
    } catch (error) {
      console.warn('scores comment is gone, making a new one', error);
    }
  }
  const comment = await reddit.submitComment({ id: postId, text: SCORES_TEXT, runAs: 'APP' });
  await comment.distinguish(true);
  await redis.set(key, comment.id);
  return comment.id;
};

const DAILY_FLAIR = 'Daily';
const DAILY_TITLE = 'Pushover No. ';
const isPostId = (id: string | undefined): id is `t3_${string}` => !!id && id.startsWith('t3_');

/**
 * Gives a daily post the "Daily" post flair, creating the flair template the first time.
 * The in-app catalog can then be told to surface only posts with this flair, which keeps
 * test islands and player-made islands out of featured placements. Never throws: a post
 * without flair still works. Returns whether the post has the flair afterwards.
 *
 *   flair:daily        string   id of the "Daily" post flair template
 *   flaired:{postId}   string   '1' once that post has the flair
 */
const flairDailyPost = async (postId: `t3_${string}`): Promise<boolean> => {
  const subredditName = context.subredditName;
  if (!subredditName) {
    console.warn('daily flair skipped: no subreddit in context');
    return false;
  }
  try {
    if (await redis.get(`flaired:${postId}`)) return true;
    let flairTemplateId = await redis.get('flair:daily');
    if (!flairTemplateId) {
      const templates = await reddit.getPostFlairTemplates(subredditName);
      const template =
        templates.find((t) => t.text === DAILY_FLAIR) ??
        (await reddit.createPostFlairTemplate({
          subredditName,
          text: DAILY_FLAIR,
          backgroundColor: '#542662',
          textColor: 'light',
          modOnly: true,
        }));
      flairTemplateId = template.id;
      await redis.set('flair:daily', flairTemplateId);
    }
    try {
      await reddit.setPostFlair({ subredditName, postId, flairTemplateId });
    } catch (error) {
      await redis.del('flair:daily'); // the template may have been deleted; look it up again next time
      throw error;
    }
    await redis.set(`flaired:${postId}`, '1');
    return true;
  } catch (error) {
    console.warn('daily flair failed', error);
    return false;
  }
};

const BACKFILL_SCAN = 300;
const BACKFILL_BATCH = 25;

/**
 * For posts made before the scores comment and the "Daily" flair existed: go through
 * the community's newest posts, give every Pushover post that has no scores comment
 * its stickied one, and every daily post its flair and its link from the other
 * dailies. Does a batch at a time so a
 * request can't run long; `more` says to run it again.
 */
export const backfillScoreThreads = async (
  subredditName: string
): Promise<{ added: number; had: number; flaired: number; more: boolean }> => {
  const posts = await reddit.getNewPosts({ subredditName, limit: BACKFILL_SCAN, pageSize: 100 }).all();
  let added = 0;
  let had = 0;
  let flaired = 0;
  for (const post of posts) {
    const pid = await redis.get(`post:${post.id}`);
    if (!pid) continue; // not a Pushover post
    await noteDailyPost(post.id, pid); // so other dailies can link to it
    if (post.title.startsWith(DAILY_TITLE) && !(await redis.get(`flaired:${post.id}`))) {
      if (flaired >= BACKFILL_BATCH) return { added, had, flaired, more: true };
      if (await flairDailyPost(post.id)) flaired++;
    }
    if (await redis.get(`sticky:${post.id}`)) {
      had++;
      continue;
    }
    if (added >= BACKFILL_BATCH) return { added, had, flaired, more: true };
    await scoreThread(post.id);
    added++;
  }
  return { added, had, flaired, more: false };
};

/**
 * Daily and test islands are posted by the app. An island a player built is posted
 * from that player's own account (`asPlayer`), so it is theirs to delete and can be
 * reported like any other post.
 */
const createPuzzlePost = async (puzzle: Puzzle, title: string, asPlayer = false) => {
  const post = asPlayer
    ? await reddit.submitCustomPost({ title, textFallback: fallback(puzzle), runAs: 'USER', userGeneratedContent: { text: title } })
    : await reddit.submitCustomPost({ title, textFallback: fallback(puzzle) });
  await linkPost(post.id, puzzle.id);
  try {
    await scoreThread(post.id);
  } catch (error) {
    // Made again the first time someone comments their score.
    console.warn('scores comment failed', error);
  }
  return post;
};

/** Today's daily island (used by the scheduler, install trigger and mod menu). */
export const createDailyPost = async () => {
  const puzzle = await getPuzzle(todayId());
  const twist = twistOf(puzzle.level);
  // The title starts with DAILY_TITLE (that's how daily posts are found for their flair).
  const dare = await yesterdaysDare(dayBefore(puzzle.id)).catch(() => null);
  const post = await createPuzzlePost(
    puzzle,
    `${DAILY_TITLE}${puzzle.number} · ${dayName(puzzle.weekday)}${twist ? ` · ${twist.name}` : ''}: ${goal(puzzle)}${dare ? ` · ${dare}` : ''}`
  );
  await redis.set(`posted:${puzzle.id}`, post.id);
  await flairDailyPost(post.id);
  // Yesterday's #1 is crowned. Flairs change for the day: yesterday's #1 and today's
  // slimes get their highlight; the day before's #1 and yesterday's slimes lose theirs.
  const day = dayBefore(puzzle.id);
  const [yesterday, top, lastTop] = await Promise.all([
    getPuzzle(day).catch(() => null),
    crown(day).then((c) => c ?? crownedOn(day)).catch(() => null),
    crownedOn(dayBefore(day)).catch(() => null),
  ]);
  const named = new Set([...(puzzle.names ?? []), ...(yesterday?.names ?? []), top, lastTop].filter((n): n is string => !!n));
  for (const name of named) await updatePlayerFlair(name, await getStreak(name), await getStars(name));
  return post;
};

/**
 * Posts today's island unless it is already up. The scheduler calls this at midnight
 * UTC and again every 15 minutes, so a missed or failed run is caught up the same day.
 *
 *   posted:{day}   string   id of the daily post made for that day ("pending:…" while
 *                           one is being made, so two runs at once can't both post)
 */
export const ensureDailyPost = async (): Promise<string | null> => {
  const day = todayId();
  const key = `posted:${day}`;
  const existing = await redis.get(key);
  if (existing) {
    if (isPostId(existing)) await flairDailyPost(existing); // makes up for a failed or missing flair
    return null;
  }
  // (Today's island may already be frozen without a post: anything that asks for today's
  // island freezes it. Only posted:{day} says the post is up.)
  const claim = `pending:${Date.now()}:${Math.random()}`;
  await redis.set(key, claim, { nx: true });
  if ((await redis.get(key)) !== claim) return null;
  try {
    return (await createDailyPost()).id;
  } catch (error) {
    // Let the next check try again.
    await redis.del(key);
    throw error;
  }
};

/** An island a player made in the editor, as a post of its own. */
export const createIslandPost = async (puzzle: Puzzle) => {
  const twist = twistOf(puzzle.level);
  return createPuzzlePost(puzzle, `Pushover island by u/${puzzle.by ?? 'someone'}${twist ? ` (${twist.name})` : ''}: ${goal(puzzle)}`, true);
};

/** A random island with its own fresh leaderboard, for playtesting. */
export const createTestPost = async () => {
  const puzzle = randomTestPuzzle();
  await savePuzzle(puzzle);
  return createPuzzlePost(puzzle, `Pushover (test, ${dayName(puzzle.weekday)} difficulty): ${goal(puzzle)}`);
};
