import { test } from 'node:test';
import assert from 'node:assert/strict';
import poolJson from './levels.json' with { type: 'json' };
import type { PoolLevel } from './pool.ts';
import { CELL, COLS, ROWS, runLevel } from './sim.ts';
import type { Fence } from './sim.ts';
import { checkLevel, fenceAt, fenceFits, fencesOverlap, starFor } from './validate.ts';

const POOL = poolJson as PoolLevel[][];

test('islands with every new piece pass the editor rules and keep their pieces', () => {
  const has = {
    bumpers: (l: PoolLevel) => !!l.bumpers?.length,
    fences: (l: PoolLevel) => !!l.fences?.length,
    wind: (l: PoolLevel) => l.wind !== undefined,
    cracks: (l: PoolLevel) => l.shape.some((row) => row.includes('%')),
    bombs: (l: PoolLevel) => l.foes.some((f) => f.kind === 'bomb'),
  };
  for (const [name, test] of Object.entries(has)) {
    const l = POOL.flat().find((p) => test(p) && checkLevel(p, p.solution).ok);
    assert.ok(l, `some pool island with ${name} passes`);
    const checked = checkLevel(l, l.solution);
    assert.ok(checked.ok && test({ ...l, ...checked.level }), `${name} survive the check`);
  }
});

test('the star a posted island gets is one its maker earned', () => {
  let starred = 0;
  for (const l of POOL.flat().slice(0, 60)) {
    const checked = checkLevel({ ...l, star: undefined }, l.solution);
    if (!checked.ok) continue;
    assert.equal(checked.level.star, starFor(checked.level, l.solution), l.id);
    if (checked.level.star) {
      starred++;
      assert.equal(runLevel(checked.level, l.solution).star, true, `${l.id}: the maker's own line earns it`);
    }
  }
  assert.ok(starred > 0, 'some islands get a star');
});

/** A square island, cells 4..17 across and down. */
const square = (): string[] => Array.from({ length: ROWS }, (_, r) => Array.from({ length: COLS }, (_, c) => (r >= 4 && r <= 17 && c >= 4 && c <= 17 ? '#' : '.')).join(''));

test('a tap by the edge makes a fence along it, trimmed and at most six cells', () => {
  const shape = square();
  // Just above the top edge, in the middle.
  const top = fenceAt(shape, { x: 11 * CELL, y: 4 * CELL - 2 });
  assert.deepEqual(top, { x1: 8 * CELL, y1: 4 * CELL, x2: 14 * CELL, y2: 4 * CELL });
  assert.ok(top && fenceFits(shape, top));
  // Near the left edge, towards the bottom: slides up to stay on the trimmed run.
  const left = fenceAt(shape, { x: 4 * CELL + 1, y: 17 * CELL });
  assert.deepEqual(left, { x1: 4 * CELL, y1: 11 * CELL, x2: 4 * CELL, y2: 17 * CELL });
  // In the middle of the grass: no fence.
  assert.equal(fenceAt(shape, { x: 11 * CELL, y: 11 * CELL }), null);
  // Fences off the edge, crooked or too long don't fit.
  const bad: Fence[] = [
    { x1: 8 * CELL, y1: 6 * CELL, x2: 12 * CELL, y2: 6 * CELL },
    { x1: 8 * CELL, y1: 4 * CELL, x2: 12 * CELL, y2: 5 * CELL },
    { x1: 4 * CELL, y1: 4 * CELL, x2: 4 * CELL, y2: 12 * CELL },
  ];
  for (const f of bad) assert.equal(fenceFits(shape, f), false, JSON.stringify(f));
  assert.ok(top && fencesOverlap(top, { x1: 13 * CELL, y1: 4 * CELL, x2: 15 * CELL, y2: 4 * CELL }));
});

test('a posted island is refused for pieces in the wrong place', () => {
  const good = POOL.flat().find((l) => l.bumpers?.length && checkLevel(l, l.solution).ok);
  assert.ok(good);
  const refuse = (level: unknown, why: string) => assert.equal(checkLevel(level, good.solution).ok, false, why);
  refuse({ ...good, bumpers: [{ x: 2, y: 2 }] }, 'a bumper in the sky');
  refuse({ ...good, bumpers: [{ x: good.you.x, y: good.you.y }] }, 'a bumper on a slime');
  refuse({ ...good, bumpers: Array.from({ length: 5 }, () => good.bumpers![0]) }, 'too many bumpers');
  refuse({ ...good, fences: [{ x1: 80, y1: 80, x2: 96, y2: 80 }] }, 'a fence in the middle of the island');
  refuse({ ...good, wind: 5 }, 'a wind that is not one of the eight');
  refuse({ ...good, shape: good.shape.map((row) => row.replace(/#/g, 'x')) }, 'a strange kind of ground');
});
