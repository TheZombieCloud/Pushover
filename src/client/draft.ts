import { randomShape, rng } from '../shared/gen';
import { CELL, COLS, FOE_KINDS, ROWS } from '../shared/sim';
import type { Prop } from '../shared/props';
import type { Fence, FoeKind, Level, Rock, Spot } from '../shared/sim';
import { canStand, clearOf } from '../shared/validate';
import { lookOf } from './island';

export type DraftFoe = Spot & { kind: FoeKind };

/** An island being made in the editor. */
export type Draft = {
  shape: string[];
  you: Spot;
  foes: DraftFoe[];
  rocks: Rock[];
  bumpers: Spot[];
  fences: Fence[];
  ice: boolean;
  /** The wind's direction (one of WIND_STEPS), or null for none. */
  wind: number | null;
  turns: number;
  /** Things on the grass (see shared/props.ts). */
  props: Prop[];
  /** The island-wide things. */
  tide: boolean;
  jelly: boolean;
  /** The island's look (see client/island.ts), picked by the maker: it stays put while the outline changes. */
  look: number;
};

const far = (a: Spot, b: Spot) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);

/** A fresh island to start from: a random outline with you and a few foes on it. */
export const starter = (seed: number, foes = 3, keep?: Pick<Draft, 'ice' | 'wind' | 'turns' | 'tide' | 'jelly' | 'look'>): Draft => {
  const shape = randomShape(seed);
  const r = rng(seed + 7919);
  const cells: Spot[] = [];
  for (let row = 0; row < ROWS; row++)
    for (let col = 0; col < COLS; col++) if (shape[row]?.[col] === '#') cells.push({ x: col * CELL + CELL / 2, y: row * CELL + CELL / 2 });
  const placed: Spot[] = [];
  for (let tries = 0; tries < 600 && placed.length < foes + 1; tries++) {
    const spot = cells[Math.floor(r() * cells.length)];
    if (!spot || !canStand(shape, spot) || !clearOf(spot, placed, [])) continue;
    // Spread out a little more than the rules demand.
    if (placed.some((p) => far(p, spot) < 26)) continue;
    placed.push(spot);
  }
  const you = placed[0] ?? { x: (COLS * CELL) / 2, y: (ROWS * CELL) / 2 };
  // One of each kind in turn, so a new maker meets them all.
  const cast = placed.slice(1).map((s, i) => ({ ...s, kind: FOE_KINDS[i % FOE_KINDS.length]! }));
  return {
    shape,
    you,
    foes: cast,
    rocks: [],
    bumpers: [],
    fences: [],
    props: [],
    ice: keep?.ice ?? false,
    wind: keep?.wind ?? null,
    turns: keep?.turns ?? 3,
    tide: keep?.tide ?? false,
    jelly: keep?.jelly ?? false,
    look: keep?.look ?? lookOf(shape),
  };
};

/** The draft as a playable level. */
export const draftLevel = (d: Draft, par = 0): Level => ({
  shape: d.shape,
  you: d.you,
  foes: d.foes,
  turns: d.turns,
  par,
  ...(d.rocks.length ? { rocks: d.rocks } : {}),
  ...(d.bumpers.length ? { bumpers: d.bumpers } : {}),
  ...(d.fences.length ? { fences: d.fences } : {}),
  ...(d.ice ? { ice: true } : {}),
  ...(d.wind !== null ? { wind: d.wind } : {}),
  ...(d.props.length ? { props: d.props } : {}),
  ...(d.tide ? { tide: true } : {}),
  ...(d.jelly ? { jelly: true } : {}),
  wits: 1,
  look: d.look,
});
