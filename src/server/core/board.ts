import { redis } from '@devvit/web/server';
import { knocksOf, totalOf } from '../../shared/points';
import { isLegacyRank, decodeRank, rankScore } from '../../shared/rank';
import { isValidMove } from '../../shared/sim';
import type { Level } from '../../shared/sim';

/*
 * Boards saved before points were kept rank by slimes, then fewest runs. The first time
 * one is read now, every old row is rewritten to rank by slimes, then points: each
 * player's saved best run is played again to find what it scored. A best run that can't
 * be played back keeps its slimes with no points, last among those who pushed off as many.
 *
 *   lbv:{pid}   string  '2' once lb:{pid} is in the new form
 */

const done = new Set<string>();

export const upgradeBoard = async (pid: string): Promise<void> => {
  if (done.has(pid)) return;
  if ((await redis.get(`lbv:${pid}`)) === '2') {
    done.add(pid);
    return;
  }
  const rows = await redis.zRange(`lb:${pid}`, 0, -1, { by: 'rank' });
  const old = rows.filter((r) => isLegacyRank(r.score));
  if (old.length > 0) {
    const stored = await redis.hGet(`puzzle:${pid}`, 'level');
    let level: Level | null;
    try {
      level = stored ? JSON.parse(stored) : null;
    } catch {
      level = null;
    }
    for (const r of old) {
      const { score } = decodeRank(r.score);
      const points = level ? await replayPoints(pid, r.member, level, score) : 0;
      await redis.zAdd(`lb:${pid}`, { member: r.member, score: rankScore(score, points, 0) });
      if (points > 0) await redis.hSet(`me:${pid}:${r.member}`, { points: String(points) });
    }
  }
  await redis.set(`lbv:${pid}`, '2');
  done.add(pid);
};

/** What a player's saved best run scored, if it still pushes off `score` slimes; else 0. */
const replayPoints = async (pid: string, user: string, level: Level, score: number): Promise<number> => {
  const raw = await redis.hGet(`me:${pid}:${user}`, 'bestMoves');
  if (!raw) return 0;
  try {
    const moves: unknown = JSON.parse(raw);
    if (!Array.isArray(moves) || !moves.every(isValidMove)) return 0;
    const knocks = knocksOf(level, moves);
    return knocks.length === score ? totalOf(knocks) : 0;
  } catch {
    return 0;
  }
};

/** Forget an island's board version along with its board. */
export const boardKeys = (pid: string) => [`lb:${pid}`, `lbv:${pid}`];
