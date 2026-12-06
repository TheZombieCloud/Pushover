import { redis } from '@devvit/web/server';
import type { Puzzle } from '../../shared/api';
import type { RunResult } from '../../shared/sim';
import { clearCount, getPuzzle } from './game';

/*
 * Per-island counters, so a mod can see how an island is going: is it too hard, do
 * people open it and leave. Anonymous tallies only: no usernames.
 *
 *   stats:{pid}   hash   views      feed card loads
 *                        opens      game screen loads
 *                        started    runs begun (first push made)
 *                        runs       runs finished
 *                        fell       finished runs that ended with the player falling off
 *                        clears     players who have pushed every foe off (since these
 *                                   counters began; the full count comes from lb:{pid})
 *                        clearRuns  runs those players needed, added up
 *
 * Players and first-try scores are already kept by lb:{pid} and first:{pid} (game.ts).
 * Counting must never break play, so every write swallows its own errors.
 */

export type StatField = 'views' | 'opens' | 'started' | 'runs' | 'fell' | 'clears' | 'clearRuns';

const quietly = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (error) {
    console.warn('stats write failed', error);
  }
};

export const count = (pid: string, field: StatField, by = 1) => quietly(() => redis.hIncrBy(`stats:${pid}`, field, by));

/** A finished run. `clearedAt` is the run number if this run is the player's first clear. */
export const countRun = async (puzzle: Puzzle, result: RunResult, clearedAt: number | null) => {
  await count(puzzle.id, 'runs');
  if (result.fell) await count(puzzle.id, 'fell');
  if (clearedAt !== null) {
    await count(puzzle.id, 'clears');
    await count(puzzle.id, 'clearRuns', clearedAt);
  }
};

export const statKeys = (pid: string): string[] => [`stats:${pid}`];

/** A plain-text report for the mod menu. */
export const islandReport = async (puzzle: Puzzle): Promise<string> => {
  const [stats, first, players, clears] = await Promise.all([
    redis.hGetAll(`stats:${puzzle.id}`),
    redis.hGetAll(`first:${puzzle.id}`),
    redis.zCard(`lb:${puzzle.id}`),
    clearCount(puzzle.id, puzzle.level.foes.length),
  ]);
  const n = (k: StatField) => Math.max(0, Number(stats[k] ?? 0));
  const foes = puzzle.level.foes.length;
  const share = (part: number, whole: number) => (whole > 0 ? ` (${Math.round((part / whole) * 100)}%)` : '');
  const lines = [
    `Feed card loads: ${n('views')}`,
    `Game opens: ${n('opens')}`,
    `Players who finished a run: ${players}`,
    `Players who pushed all ${puzzle.level.foes.length} off: ${clears}${share(clears, players)}`,
  ];
  const firsts = Array.from({ length: foes + 1 }, (_, s) => Math.max(0, Number(first[String(s)] ?? 0)));
  const firstTotal = firsts.reduce((a, b) => a + b, 0);
  if (firstTotal > 0) lines.push(`First try: ${firsts.map((c, s) => `${s} of ${foes} × ${c}${share(c, firstTotal)}`).join(', ')}`);
  // Runs from before these counters existed were never counted.
  if (n('runs') > 0) {
    lines.push(
      `Runs started: ${n('started')}`,
      `Runs finished: ${n('runs')}`,
      `Left mid-run: ${Math.max(0, n('started') - n('runs'))}`,
      `Runs that ended in a fall: ${n('fell')}${share(n('fell'), n('runs'))}`
    );
    // Counted from when these counters began, so it can cover fewer players than the clears above.
    if (n('clears') > 0) lines.push(`Runs a clear took, on average: ${(n('clearRuns') / n('clears')).toFixed(1)} (from ${n('clears')} counted)`);
  } else {
    lines.push('Runs, falls and clears: nothing counted yet (only runs played after this report was added count)');
  }
  return lines.join('\n');
};

const DARE_MIN_PLAYERS = 10;
const DARE_MAX_SHARE = 0.3;

/**
 * For the next daily's title: "only 4 of 32 cleared yesterday's", when enough people
 * played yesterday's island and few enough cleared it to make that a dare.
 */
export const yesterdaysDare = async (pid: string): Promise<string | null> => {
  const players = await redis.zCard(`lb:${pid}`);
  if (players < DARE_MIN_PLAYERS) return null;
  const clears = await clearCount(pid, (await getPuzzle(pid)).level.foes.length);
  if (clears / players > DARE_MAX_SHARE) return null;
  return clears === 0 ? `none of ${players} cleared yesterday's` : `only ${clears} of ${players} cleared yesterday's`;
};

const RETURN_DAYS = 60;

/**
 * For the mod menu: do players come back? Read from the dailies' leaderboards, so it
 * covers every daily since the first. Counts only: no usernames.
 */
export const returnReport = async (first: string, today: string, dayBefore: (id: string) => string, numberOf: (id: string) => Promise<number>): Promise<string> => {
  const days: string[] = [];
  for (let d = today; d >= first && days.length < RETURN_DAYS; d = dayBefore(d)) days.unshift(d);
  const playersOf = new Map<string, Set<string>>();
  for (const d of days) playersOf.set(d, new Set((await redis.zRange(`lb:${d}`, 0, -1, { by: 'rank' })).map((r) => r.member)));
  const daysPlayed = new Map<string, number>();
  for (const set of playersOf.values()) for (const u of set) daysPlayed.set(u, (daysPlayed.get(u) ?? 0) + 1);
  const total = daysPlayed.size;
  const by = (n: number) => [...daysPlayed.values()].filter((k) => (n >= 3 ? k >= 3 : k === n)).length;
  const share = (part: number, whole: number) => (whole > 0 ? ` (${Math.round((part / whole) * 100)}%)` : '');
  const lines = [
    `Players on any daily: ${total}`,
    `Played 1 day: ${by(1)}${share(by(1), total)} · 2 days: ${by(2)}${share(by(2), total)} · 3 or more: ${by(3)}${share(by(3), total)}`,
  ];
  // Each of the last 7 days: players, and how many had played an earlier daily.
  const seen = new Set<string>();
  const rows: string[] = [];
  for (const d of days) {
    const set = playersOf.get(d) ?? new Set<string>();
    const back = [...set].filter((u) => seen.has(u)).length;
    const yesterday = playersOf.get(dayBefore(d));
    const fromYesterday = yesterday ? [...yesterday].filter((u) => set.has(u)).length : 0;
    rows.push(`No. ${await numberOf(d)}: ${set.size} played · ${back} had played before · ${fromYesterday}${yesterday ? ` of ${yesterday.size}` : ''} from the day before`);
    for (const u of set) seen.add(u);
  }
  lines.push('', 'Last 7 dailies:', ...rows.slice(-7));
  return lines.join('\n');
};
