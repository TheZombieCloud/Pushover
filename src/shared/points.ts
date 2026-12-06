import { BOOM_R, beginTurn, createState, endTurn, isMoving, movesAt, step } from './sim.ts';
import type { Level, Move, SimEvent, State } from './sim.ts';

/*
 * Points: every slime you push off is worth 100, plus more the harder it was hit.
 *
 * "How hard it was hit" is the fastest it moved, in the turn it went out, after
 * something hit it: you, another slime, a bumper, a bomb's blast. So a slime slammed
 * into the middle of the island and taken there when it stops (a storm cloud, a UFO)
 * is worth as much as one slammed off the edge. A slime the ground gives way under
 * without anything hitting it (tide, cracked grass) is worth the flat 100. A foe's
 * own charge doesn't count until something hits it.
 *
 * Foes pushed off still rank first; points only tell apart players who pushed off as many.
 */

export const POINTS_PER_SLIME = 100;
/** Points for each unit of speed. Hit slimes move at 0 to about 6 (bumpers kick hardest). */
const PER_SPEED = 60;

/** How a knock-off looks and sounds: by how hard it went. */
export type Hit = 'soft' | 'solid' | 'slam';
const SOLID_FROM = 140;
const SLAM_FROM = 200;

export const pointsForSpeed = (speed: number): number => POINTS_PER_SLIME + Math.round(speed * PER_SPEED);

export const hitOf = (points: number): Hit => (points >= SLAM_FROM ? 'slam' : points >= SOLID_FROM ? 'solid' : 'soft');

/**
 * Follows one turn: who has been hit, and the fastest each has moved since. Start a
 * fresh one when each turn starts; show it every batch of events and the state after.
 */
export type Peaks = { hit: Set<number>; top: number[] };

export const newPeaks = (): Peaks => ({ hit: new Set(), top: [] });

const speedOf = (vx: number, vy: number) => Math.sqrt(vx * vx + vy * vy);

/** Note what just happened, then how fast everyone who has been hit is going now. */
export const notePeaks = (peaks: Peaks, events: SimEvent[], state: State) => {
  for (const e of events) {
    if (e.kind === 'hit') {
      peaks.hit.add(e.a);
      peaks.hit.add(e.b);
    } else if (e.kind === 'bonk' || e.kind === 'fling') peaks.hit.add(e.who);
    else if (e.kind === 'boom')
      state.bodies.forEach((b, i) => {
        if ((b.x - e.x) ** 2 + (b.y - e.y) ** 2 < BOOM_R * BOOM_R) peaks.hit.add(i);
      });
    else if (e.kind === 'fall' && peaks.hit.has(e.who)) peaks.top[e.who] = Math.max(peaks.top[e.who] ?? 0, speedOf(e.vx, e.vy));
  }
  for (const who of peaks.hit) {
    const b = state.bodies[who];
    if (b?.alive) peaks.top[who] = Math.max(peaks.top[who] ?? 0, speedOf(b.vx, b.vy));
  }
};

/** What a slime that just went out (its fall event) is worth. */
export const fallPoints = (peaks: Peaks, e: { who: number; vx: number; vy: number }): number =>
  pointsForSpeed(Math.max(peaks.hit.has(e.who) ? (peaks.top[e.who] ?? 0) : 0, speedOf(e.vx, e.vy)));

/** One foe pushed off in a run: which (foe index), and what it was worth. */
export type Knock = { foe: number; points: number };

/** Every foe a run pushed off, in the order they went. Plays each turn the way playTurn does. */
export const knocksOf = (level: Level, moves: Move[]): Knock[] => {
  const state = createState(level);
  const knocks: Knock[] = [];
  const heard = (peaks: Peaks, events: SimEvent[]) => {
    notePeaks(peaks, events, state);
    for (const e of events) if (e.kind === 'fall' && e.who > 0) knocks.push({ foe: e.who - 1, points: fallPoints(peaks, e) });
  };
  for (let t = 0; t < level.turns && t < moves.length; t++) {
    const peaks = newPeaks();
    heard(peaks, beginTurn(state, level, movesAt(level, state, t, moves[t]!)));
    while (isMoving(state)) heard(peaks, step(state, level));
    for (const b of state.bodies) {
      b.vx = 0;
      b.vy = 0;
    }
    heard(peaks, endTurn(state, level));
    if (!state.bodies[0]!.alive || knocks.length === level.foes.length) break;
  }
  return knocks;
};

export const totalOf = (knocks: Knock[]): number => knocks.reduce((sum, k) => sum + k.points, 0);
