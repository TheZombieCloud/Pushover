import { redis } from '@devvit/web/server';
import type { Cameo } from '../../shared/api';
import { upgradeBoard } from './board';

/*
 * Players as slimes. A daily's top players are the foes on the next daily, with their
 * usernames on them, and everyone who plays that island tries to push them off. The
 * results sheet says so; "Delete my data" takes a player off for good.
 *
 *   cameo:off           hash   username -> '1' once they deleted their data (never put on again)
 *   cameo:days:{user}   hash   day id -> '1' for every daily they were put on (so their
 *                              name can be taken off again if they delete their data)
 *   knocked:{pid}       hash   username -> players who have pushed that slime off
 */

/** How far down yesterday's leaderboard to look for players to put on. */
const LOOK_DOWN = 50;

const isOff = async (user: string): Promise<boolean> => (await redis.hGet('cameo:off', user)) === '1';

/** Never put this player on an island again (they deleted their data). */
export const keepOff = async (user: string): Promise<void> => {
  await redis.hSet('cameo:off', { [user]: '1' });
};

/**
 * Names for a new daily's foes: the previous daily's best players, best first, one per
 * foe, leaving out anyone who deleted their data. Undefined if nobody played.
 */
export const pickNames = async (pid: string, previous: string, foes: number): Promise<(string | null)[] | undefined> => {
  await upgradeBoard(previous);
  const rows = await redis.zRange(`lb:${previous}`, 0, LOOK_DOWN - 1, { by: 'rank' });
  const names: string[] = [];
  for (const row of rows) {
    if (names.length >= foes) break;
    if (!(await isOff(row.member))) names.push(row.member);
  }
  if (names.length === 0) return undefined;
  for (const name of names) await redis.hSet(`cameo:days:${name}`, { [pid]: '1' });
  return Array.from({ length: foes }, (_, i) => names[i] ?? null);
};

/** Read a stored names list, keeping only what it should hold. */
export const parseNames = (raw: string | undefined): (string | null)[] | undefined => {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return undefined;
    const names = value.map((v: unknown) => (typeof v === 'string' && v ? v : null));
    return names.some((n) => n) ? names : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A finished run pushed these foes off. Each named slime counts every player once: a
 * player's own record keeps which foes they have ever pushed off (`off`, a bit mask).
 */
export const countKnocks = async (
  pid: string,
  names: (string | null)[] | undefined,
  off: number[],
  before: number
): Promise<number> => {
  let mask = before;
  for (const i of off) {
    const bit = 1 << i;
    if (mask & bit) continue;
    mask |= bit;
    const name = names?.[i];
    if (name) await redis.hIncrBy(`knocked:${pid}`, name, 1);
  }
  return mask;
};

export const cameoFor = async (pid: string, names: (string | null)[] | undefined, user: string): Promise<Cameo | null> => {
  if (!names?.includes(user)) return null;
  const [knocked, players] = await Promise.all([redis.hGet(`knocked:${pid}`, user), redis.zCard(`lb:${pid}`)]);
  return { knockedBy: Math.max(0, Number(knocked ?? 0) || 0), players };
};

/** The days this player was put on, for taking their name off again. */
export const cameoDays = async (user: string): Promise<string[]> => Object.keys(await redis.hGetAll(`cameo:days:${user}`));
