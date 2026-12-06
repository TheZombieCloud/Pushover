import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROP_KINDS, PROP_SPECS, THING_INFO, THING_KINDS } from './props.ts';
import type { Prop } from './props.ts';
import { COLS, RADIUS, ROWS, createState, doomed, playTurn, posAt } from './sim.ts';
import type { Level, Move, State } from './sim.ts';

// A big square island: grass everywhere but the border.
const SHAPE = Array.from({ length: ROWS }, (_, r) => (r === 0 || r === ROWS - 1 ? '.'.repeat(COLS) : `.${'#'.repeat(COLS - 2)}.`));
const EAST: Move = { d: 0, p: 4 };

/** You at (40, 88) slide east once; a sleeping foe sits out of the way. */
const island = (extra: Partial<Level> = {}): Level => ({
  shape: SHAPE,
  you: { x: 40, y: 88 },
  foes: [{ x: 150, y: 20, kind: 'sleeper' }],
  turns: 5,
  par: 0,
  ...extra,
});
const slide = (extra: Partial<Level>, move: Move = EAST, state?: State): State => {
  const level = island(extra);
  const s = state ?? createState(level);
  playTurn(s, level, s.turn ?? 0, move);
  return s;
};
const at = (kind: Prop['kind'], x: number, y = 88, d?: number): Partial<Level> => ({ props: [{ kind, x, y, ...(d !== undefined ? { d } : {}) }] });
const you = (s: State) => s.bodies[0]!;

const plain = you(slide({}));

test('every thing has a name, a line and a short tag', () => {
  for (const k of THING_KINDS) assert.ok(THING_INFO[k].name && THING_INFO[k].line && THING_INFO[k].tag.length <= 28, k);
  assert.equal(THING_KINDS.length, 19);
});

test('mud slows a slide', () => {
  assert.ok(you(slide(at('mud', 60))).x < plain.x - 4);
});

test('ground that turns a slide', () => {
  assert.ok(you(slide(at('arrow', 52, 88, 18))).y > 100, 'an arrow pointing south turns it south');
  assert.ok(you(slide(at('cannon', 52, 88, 18))).y > you(slide(at('arrow', 52, 88, 18))).y + 6, 'a cannon fires it on faster than an arrow turns it');
  assert.ok(you(slide(at('magnet', 70, 120))).y > 89, 'a magnet pulls it towards itself');
  assert.ok(you(slide({ props: [{ kind: 'fan', x: 70, y: 60, d: 18 }] })).y > 90, 'a fan blowing south pushes it south');
});

test('portals', () => {
  const s = slide({ props: [{ kind: 'portal', x: 56, y: 88 }, { kind: 'portal', x: 100, y: 150 }] });
  assert.ok(you(s).alive && you(s).y > 140, 'out of the other portal');
});

test('solid things', () => {
  for (const kind of ['mushroom', 'magnet', 'glove', 'pin', 'fan', 'dragon'] as const) {
    const s = slide(at(kind, 70, 88, 36), { d: 0, p: 6 });
    assert.ok(you(s).x < 70, `${kind} is solid`);
  }
  assert.ok(you(slide(at('log', 70, 88, 18), { d: 0, p: 6 })).x < 70, 'a log across the way is solid');
  const pin = you(slide(at('pin', 70), { d: 0, p: 4 })).x;
  assert.ok(you(slide(at('mushroom', 70), { d: 0, p: 6 })).x < you(slide(at('pin', 70), { d: 0, p: 6 })).x - 10, 'a mushroom springs you back');
  assert.ok(you(slide(at('glove', 70, 88, 36), { d: 0, p: 4 })).x < pin, 'a glove punches back');
});

test('a bowling pin goes down after one good hit, then is gone', () => {
  const level = island(at('pin', 70));
  const s = createState(level);
  playTurn(s, level, 0, { d: 0, p: 6 });
  assert.deepEqual(s.broken, [0]);
  const x = you(s).x;
  playTurn(s, level, 1, { d: 0, p: 6 });
  assert.ok(you(s).x > Math.max(x, 70), 'the second slide goes straight through');
});

test('ground that knocks you out', () => {
  assert.equal(you(slide(at('lava', 62, 88, 18))).alive, false, 'lava');
  assert.equal(you(slide(at('blackhole', 70, 96))).alive, false, 'black hole');
  const fire = island(at('dragon', 40, 140, 54));
  const f = createState(fire);
  playTurn(f, fire, 0, { d: 0, p: 0 });
  assert.ok(you(f).alive, 'the dragon sleeps on turn 1');
  playTurn(f, fire, 1, { d: 0, p: 2 });
  assert.equal(you(f).alive, false, 'on turn 2 its flames reach you');
});

test('a trapdoor is open on turns 2 and 4 only', () => {
  const level = island(at('trapdoor', 62));
  const s = createState(level);
  playTurn(s, level, 0, EAST);
  assert.ok(you(s).alive, 'turn 1: shut');
  playTurn(s, level, 1, { d: 36, p: 4 });
  assert.equal(you(s).alive, false, 'turn 2: open');
});

test('the UFO and the storm cloud take whoever stops under them, not whoever slides under', () => {
  assert.ok(you(slide(at('ufo', 120))).alive, 'sliding under the UFO is fine');
  assert.equal(you(slide(at('ufo', plain.x))).alive, false, 'stopping under it is not');
  assert.equal(you(slide(at('cloud', plain.x))).alive, false, 'lightning hits whoever stops under the cloud');
  assert.ok(you(slide(at('cloud', 120))).alive, 'not whoever slides under it');
});

test('a tornado flings whoever it is on, and moves a step a turn', () => {
  assert.ok(you(slide(at('tornado', 40, 98), { d: 0, p: 0 })).y < 80);
  assert.deepEqual(posAt({ kind: 'cloud', x: 40, y: 40, d: 18 }, 1), { x: 40, y: 56 }, 'a cloud drifts');
  assert.deepEqual(posAt({ kind: 'tornado', x: 40, y: 40, d: 0 }, 2), { x: 72, y: 40 }, 'a tornado moves');
});

test('island-wide things', () => {
  const tide = slide({ tide: true }, { d: 0, p: 0 });
  assert.equal(tide.gone, undefined, 'not after turn 1');
  slide({ tide: true }, { d: 0, p: 0 }, tide);
  assert.ok((tide.gone?.length ?? 0) > 60, 'after turn 2 the tide takes the edge');
  const bump = (jelly: boolean) => {
    const level: Level = { ...island(), foes: [{ x: 70, y: 88, kind: 'sleeper' }], ...(jelly ? { jelly: true } : {}) };
    const s = createState(level);
    playTurn(s, level, 0, { d: 0, p: 3 });
    return s.bodies[1]!.x;
  };
  assert.ok(bump(true) > bump(false) + 3, 'jelly bounces harder');
});

test('every thing has some physics and room', () => {
  for (const k of PROP_KINDS) {
    const s = PROP_SPECS[k];
    assert.ok(s.room > 0 && (s.solid || s.bar || s.pad || s.beam || s.doom || s.fling), k);
  }
});

test('a slime whose body is clearly over a deadly outline is out, one just touching it is not', () => {
  const level = { shape: [], props: [{ kind: 'ufo' as const, x: 100, y: 100 }] };
  const r = PROP_SPECS.ufo.doom!.r;
  assert.equal(doomed(level, 100 + r + RADIUS - 3, 100, 0, true), true);
  assert.equal(doomed(level, 100 + r + RADIUS + 1, 100, 0, true), false);
});
