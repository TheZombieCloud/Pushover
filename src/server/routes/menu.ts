import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context, reddit, redis } from '@devvit/web/server';
import { boardKeys } from '../core/board';
import { getPuzzle, puzzleIdForPost, resetMine, todayId } from '../core/game';
import { islandReport, returnReport, statKeys } from '../core/stats';
import { dailyNumber, dayBefore, firstDay } from '../core/days';
import { ensureHallPost, rebuildHall } from '../core/hall';
import { backfillScoreThreads, createDailyPost, createTestPost } from '../core/post';

export const menu = new Hono();

const go = async (create: typeof createDailyPost) => {
  const post = await create();
  return `https://reddit.com/r/${context.subredditName}/comments/${post.id}`;
};

menu.post('/post-daily', async (c) => {
  try {
    return c.json<UiResponse>({ navigateTo: await go(createDailyPost) });
  } catch (error) {
    console.error('post-daily failed', error);
    return c.json<UiResponse>({ showToast: 'Failed to create post' }, 400);
  }
});

menu.post('/post-test', async (c) => {
  try {
    return c.json<UiResponse>({ navigateTo: await go(createTestPost) });
  } catch (error) {
    console.error('post-test failed', error);
    return c.json<UiResponse>({ showToast: 'Failed to create post' }, 400);
  }
});

// Mods only: give older Pushover posts the stickied scores comment, and older daily
// posts the "Daily" flair, that new posts get when they are made. Safe to run more than once.
menu.post('/backfill-scores', async (c) => {
  const subredditName = context.subredditName;
  if (!subredditName) return c.json<UiResponse>({ showToast: 'Open this from the community menu' }, 400);
  try {
    const { added, had, flaired, more } = await backfillScoreThreads(subredditName);
    const done = `Scores comment added to ${added} ${added === 1 ? 'post' : 'posts'}, Daily flair to ${flaired}.`;
    const text = more ? `${done} There are more: run this again.` : `${done} ${had} already had the comment.`;
    return c.json<UiResponse>({ showToast: { text, appearance: 'success' } });
  } catch (error) {
    console.error('backfill-scores failed', error);
    return c.json<UiResponse>({ showToast: 'Couldn’t finish. Run it again' }, 400);
  }
});

// Mods only: throw away today's island and post a fresh one from the current pool.
// Today's leaderboard and first-try counts go with it, and so does the mod's own
// record. Other players' records can't be listed (Redis can't enumerate keys), so
// this is meant for a day few people have played yet.
menu.post('/reroll-today', async (c) => {
  try {
    const pid = todayId();
    const username = await reddit.getCurrentUsername();
    if (username) await resetMine(pid, username);
    await redis.del(`puzzle:${pid}`, ...boardKeys(pid), `first:${pid}`, ...statKeys(pid));
    // The pool gives the same island for the same day: move on to the next one.
    await redis.incrBy(`reroll:${pid}`, 1);
    await redis.expire(`reroll:${pid}`, 3 * 24 * 60 * 60);
    return c.json<UiResponse>({ navigateTo: await go(createDailyPost) });
  } catch (error) {
    console.error('reroll-today failed', error);
    return c.json<UiResponse>({ showToast: 'Failed to re-roll today’s island' }, 400);
  }
});

// Testing aid (mods only, on a Pushover post): forget your record so the island plays fresh.
menu.post('/reset-me', async (c) => {
  const username = await reddit.getCurrentUsername();
  if (!username || !context.postId) return c.json<UiResponse>({ showToast: 'Open this from a Pushover post' }, 400);
  if (!(await redis.get(`post:${context.postId}`))) return c.json<UiResponse>({ showToast: 'This isn’t a Pushover post' });
  const had = await resetMine(await puzzleIdForPost(context.postId), username);
  return c.json<UiResponse>({
    showToast: { text: had ? 'Reset. Reload the post to play fresh.' : 'Nothing to reset on this post.', appearance: 'success' },
  });
});

// Mods only, on a Pushover post: how that island is going (views, runs, falls, clears).
menu.post('/island-stats', async (c) => {
  if (!context.postId || !(await redis.get(`post:${context.postId}`))) {
    return c.json<UiResponse>({ showToast: 'Open this from a Pushover post' });
  }
  const puzzle = await getPuzzle(await puzzleIdForPost(context.postId));
  const name = puzzle.number > 0 ? `No. ${puzzle.number}` : puzzle.by ? `u/${puzzle.by}'s island` : 'this test island';
  return c.json<UiResponse>({
    showForm: {
      name: 'islandStats',
      form: { title: `Stats for ${name}`, description: await islandReport(puzzle), acceptLabel: 'Close', fields: [] },
    },
  });
});

// Mods only: post the pinned leaderboard (or go to the one already up).
menu.post('/post-hall', async (c) => {
  const sub = context.subredditName;
  if (!sub) return c.json<UiResponse>({ showToast: 'No subreddit here' }, 400);
  try {
    const id = await ensureHallPost(sub);
    return c.json<UiResponse>({ navigateTo: `https://reddit.com/r/${sub}/comments/${id}` });
  } catch (error) {
    console.error('post-hall failed', error);
    return c.json<UiResponse>({ showToast: 'Couldn’t post the leaderboard' }, 400);
  }
});

// Mods only: recompute the all-time totals from every island's records.
menu.post('/rebuild-hall', async (c) => {
  try {
    const { players, islands } = await rebuildHall();
    return c.json<UiResponse>({ showToast: { text: `Leaderboards rebuilt: ${players} players from ${islands} islands`, appearance: 'success' } });
  } catch (error) {
    console.error('rebuild-hall failed', error);
    return c.json<UiResponse>({ showToast: 'Couldn’t rebuild the leaderboards' }, 400);
  }
});

// Mods only: do players come back from one daily to the next?
menu.post('/return-report', async (c) => {
  try {
    const description = await returnReport(await firstDay(), todayId(), dayBefore, dailyNumber);
    return c.json<UiResponse>({ showForm: { name: 'islandStats', form: { title: 'Do players come back?', description, acceptLabel: 'Close', fields: [] } } });
  } catch (error) {
    console.error('return-report failed', error);
    return c.json<UiResponse>({ showToast: 'Couldn’t build the report' }, 400);
  }
});

// Anyone: delete everything Pushover stores about you here. Asks first; the form deletes.
menu.post('/delete-my-data', async (c) => {
  const username = await reddit.getCurrentUsername();
  if (!username) return c.json<UiResponse>({ showToast: 'Log in first' }, 400);
  return c.json<UiResponse>({
    showForm: {
      name: 'deleteMyData',
      form: {
        title: 'Delete your Pushover data?',
        description: `This removes u/${username}'s runs, scores, streak and streak flair in r/${context.subredditName}. It can't be undone. Your comments stay; delete them yourself if you want.`,
        acceptLabel: 'Delete my data',
        fields: [],
      },
    },
  });
});
