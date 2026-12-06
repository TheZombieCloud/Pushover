/*
 * An island's leaderboard sorts its players by one number, smallest first:
 *
 *   (SCORE_CAP - best) * POINTS_STEP + (POINTS_CAP - points) + when
 *
 * Most slimes pushed off, then most points (see points.ts), then who got there first.
 * `when` is a fraction below 1 that grows with the moment the best was reached; at the
 * size these numbers are, a double tells apart moments about a second apart.
 *
 * Boards saved before points were kept used another number, (SCORE_CAP - best) * 1e6 +
 * the run it took + when. Those values are all far bigger than any new one, so they
 * can be told apart, read back, and rewritten in the new form (see upgradeBoard).
 */

export const SCORE_CAP = 100;
export const POINTS_CAP = 99_999;
const POINTS_STEP = POINTS_CAP + 1;

/** Old values (best of at most 50 slimes) are all at least this; new ones stay far below. */
const LEGACY_FROM = 5e7;
const LEGACY_STEP = 1e6;

const EPOCH_MS = Date.UTC(2026, 0, 1);
/** Seconds that `when` spreads over: about 8.5 years from EPOCH_MS. */
const WHEN_SPAN = 2 ** 28;
const WHEN_MAX = 1 - 1e-6;

/** The sort value for a best of `best` slimes and `points` points, reached at `at` (ms). */
export const rankScore = (best: number, points: number, at: number): number => {
  const when = Math.min(WHEN_MAX, Math.max(0, (at - EPOCH_MS) / 1000 / WHEN_SPAN));
  const p = Math.min(POINTS_CAP, Math.max(0, Math.round(points)));
  return (SCORE_CAP - best) * POINTS_STEP + (POINTS_CAP - p) + when;
};

/** Is this a value from before points were kept? */
export const isLegacyRank = (value: number): boolean => value >= LEGACY_FROM;

/**
 * The best and points a sort value holds. Points are undefined for a value from before
 * points were kept, and for a best run saved with none (a score of 0 has no points).
 */
export const decodeRank = (value: number): { score: number; points: number | undefined } => {
  if (isLegacyRank(value)) return { score: SCORE_CAP - Math.floor(value / LEGACY_STEP), points: undefined };
  const score = SCORE_CAP - Math.floor(value / POINTS_STEP);
  const points = POINTS_CAP - Math.floor(value % POINTS_STEP);
  return { score, points: score > 0 && points === 0 ? undefined : points };
};

/** Every new-form sort value at or below this is a best of at least `foes`. */
export const atLeastRank = (foes: number) => (SCORE_CAP - foes + 1) * POINTS_STEP - 1e-7;
