import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { dailyPoolLevel, playable } from './pool.ts';
import { foesOff, runLevel } from './sim.ts';
import { POINTS_PER_SLIME, knocksOf, totalOf } from './points.ts';

const days = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];

test('points follow the same run as the score: one knock per foe off, each worth at least the base', () => {
  for (const day of days) {
    const pool = dailyPoolLevel(day);
    const level = playable(pool);
    const knocks = knocksOf(level, pool.solution);
    assert.equal(knocks.length, runLevel(level, pool.solution).score, day);
    assert.deepEqual([...knocks.map((k) => k.foe)].sort(), [...foesOff(level, pool.solution)].sort(), day);
    for (const k of knocks) assert.ok(k.points >= POINTS_PER_SLIME, day);
  }
});

test('points are the same every time a run is replayed', () => {
  const pool = dailyPoolLevel(days[3]!);
  const level = playable(pool);
  assert.equal(totalOf(knocksOf(level, pool.solution)), totalOf(knocksOf(level, pool.solution)));
});
