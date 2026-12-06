const DAYS: Record<string, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
};

export const dayName = (short: string): string => DAYS[short] ?? short;

export const scoreLine = (score: number, foes: number): string =>
  score === foes ? `All ${foes} pushed off` : `${score} of ${foes} pushed off`;

/** The row's class for its place. */
export const placeClass = (rank: number): string =>
  rank === 1 ? 'place place-1' : rank === 2 ? 'place place-2' : rank === 3 ? 'place place-3' : rank <= 10 ? 'place-top' : '';
