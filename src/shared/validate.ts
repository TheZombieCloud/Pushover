import { BUMPER_R, CELL, COLS, FOE_KINDS, LOOK_COUNT, MAX_FOES, MAX_ROCKS, MAX_TURNS, RADIUS, ROCK_SIZES, ROWS, isGround, isValidMove, reachOf, runLevel } from './sim.ts';
import type { Fence, Foe, Level, Move, Rock, Spot, StarGoal } from './sim.ts';
import { MAX_PROPS, PROP_KINDS, PROP_SPECS } from './props.ts';
import type { Prop } from './props.ts';

/*
 * The rules a player-made island must pass. The editor uses the small checks
 * (canStand, rockFits, clearOf and the rest) so a draft is never invalid, and the
 * server runs checkLevel on whatever it is sent before it creates a post. The
 * maker's own line of moves comes with the island: replayed here, it proves the
 * island can be beaten, its score becomes the island's par, and what it pulled off
 * sets the island's bonus star. Foes have a kind and nothing else: how they move is
 * the game's business, not the maker's.
 */

/** Fewest and most turns the editor offers. */
export const EDIT_TURNS = [2, 4] as const;
/** Closest two slime centres may start. */
export const MIN_GAP = RADIUS * 2 + 2;
/** Most bumpers and fences on one island. */
export const MAX_BUMPERS = 4;
export const MAX_FENCES = 4;
/** Longest fence, in cells. */
export const MAX_FENCE_CELLS = 6;
/** The wind's eight directions (see shared/dirs.ts), clockwise from north. */
export const WIND_STEPS = [54, 63, 0, 9, 18, 27, 36, 45] as const;
/** Fewest grass cells an island needs. */
const MIN_CELLS = 30;

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Positions snap to half pixels, which is exact in floating point. */
const snap = (v: number) => Math.round(v * 2) / 2;

const AROUND: readonly (readonly [number, number])[] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];

/** A grass cell, cracked or whole. */
const grassAt = (shape: string[], row: number, col: number): boolean => {
  const ch = shape[row]?.[col];
  return ch === '#' || ch === '%';
};

/** A slime can start here: on the grass, with a little room on every side. */
export const canStand = (shape: string[], s: Spot): boolean => AROUND.every(([dx, dy]) => isGround(shape, s.x + dx * 5, s.y + dy * 5));

/** A boulder fits here: wholly on the grass. */
export const rockFits = (shape: string[], rock: Rock): boolean =>
  AROUND.every(([dx, dy]) => isGround(shape, rock.x + dx * (rock.r + 1), rock.y + dy * (rock.r + 1)));

/** A bumper fits here: wholly on the grass. */
export const bumperFits = (shape: string[], b: Spot): boolean => rockFits(shape, { ...b, r: BUMPER_R });

const apart = (a: Spot, b: Spot) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);

/** How far from its middle a thing takes up the grass. */
export const roomOf = (p: Prop): number => PROP_SPECS[p.kind].room;

/** Is this spot clear of the other slimes, every boulder, every bumper and every thing? */
export const clearOf = (s: Spot, slimes: Spot[], rocks: Rock[], bumpers: Spot[] = [], props: Prop[] = []): boolean =>
  slimes.every((o) => apart(s, o) >= MIN_GAP) &&
  rocks.every((r) => apart(s, r) >= RADIUS + r.r + 1) &&
  bumpers.every((b) => apart(s, b) >= RADIUS + BUMPER_R + 1) &&
  props.every((p) => apart(s, p) >= RADIUS + roomOf(p) + 1);

/** A thing fits here: all of it on the grass. */
export const propFits = (shape: string[], p: Prop): boolean =>
  rockFits(shape, { x: p.x, y: p.y, r: roomOf(p) }) && reachOf(p, MAX_TURNS).every((s) => isGround(shape, s.x, s.y));

/** Is this thing clear of every slime, boulder, bumper and other thing? */
export const propClearOf = (p: Prop, slimes: Spot[], rocks: Rock[], bumpers: Spot[], props: Prop[]): boolean =>
  slimes.every((o) => apart(p, o) >= RADIUS + roomOf(p) + 1) &&
  rocks.every((r) => apart(p, r) >= r.r + roomOf(p) + 2) &&
  bumpers.every((b) => apart(p, b) >= BUMPER_R + roomOf(p) + 2) &&
  props.every((o) => apart(p, o) >= roomOf(o) + roomOf(p) + 2);

/** Is this boulder clear of every slime, every other boulder, every bumper and every thing? */
export const rockClearOf = (rock: Rock, slimes: Spot[], rocks: Rock[], bumpers: Spot[] = [], props: Prop[] = []): boolean =>
  slimes.every((o) => apart(rock, o) >= RADIUS + rock.r + 1) &&
  rocks.every((r) => apart(rock, r) >= rock.r + r.r + 2) &&
  bumpers.every((b) => apart(rock, b) >= rock.r + BUMPER_R + 2) &&
  props.every((p) => apart(rock, p) >= rock.r + roomOf(p) + 2);

/** Is this bumper clear of every slime, boulder, other bumper and thing? */
export const bumperClearOf = (b: Spot, slimes: Spot[], rocks: Rock[], bumpers: Spot[], props: Prop[] = []): boolean =>
  rockClearOf({ ...b, r: BUMPER_R }, slimes, rocks, bumpers, props);

/** The one-cell pieces of a fence, as [row or col of the line, cell along it, across?]. */
const fenceUnits = (f: Fence): [number, number, boolean][] | null => {
  const across = f.y1 === f.y2;
  if (!across && f.x1 !== f.x2) return null;
  const vals = [f.x1, f.y1, f.x2, f.y2];
  if (!vals.every((v) => Number.isInteger(v) && v % CELL === 0)) return null;
  const line = (across ? f.y1 : f.x1) / CELL;
  const a = Math.min(across ? f.x1 : f.y1, across ? f.x2 : f.y2) / CELL;
  const b = Math.max(across ? f.x1 : f.y1, across ? f.x2 : f.y2) / CELL;
  if (b - a < 1 || b - a > MAX_FENCE_CELLS) return null;
  const out: [number, number, boolean][] = [];
  for (let k = a; k < b; k++) out.push([line, k, across]);
  return out;
};

/** Is there grass on exactly one side of this one-cell stretch of line? */
const isCoast = (shape: string[], line: number, k: number, across: boolean): boolean =>
  across ? grassAt(shape, line - 1, k) !== grassAt(shape, line, k) : grassAt(shape, k, line - 1) !== grassAt(shape, k, line);

/** A fence fits: straight, on the cell lines, and all along the edge of the island. */
export const fenceFits = (shape: string[], f: Fence): boolean => {
  const units = fenceUnits(f);
  return !!units && units.every(([line, k, across]) => isCoast(shape, line, k, across));
};

/** Do two fences share any stretch of edge? */
export const fencesOverlap = (a: Fence, b: Fence): boolean => {
  const ua = fenceUnits(a);
  const ub = fenceUnits(b);
  if (!ua || !ub) return false;
  return ua.some(([l, k, x]) => ub.some(([l2, k2, x2]) => l === l2 && k === k2 && x === x2));
};

const segDist = (p: Spot, x1: number, y1: number, x2: number, y2: number): number => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((p.x - x1) * dx + (p.y - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.sqrt((p.x - x1 - t * dx) ** 2 + (p.y - y1 - t * dy) ** 2);
};

/** How far a point is from a fence. */
export const fenceDist = (p: Spot, f: Fence): number => segDist(p, f.x1, f.y1, f.x2, f.y2);

/**
 * The fence a tap near the edge of the island makes: the straight stretch of coast
 * nearest the tap, less a cell at each end where the outline rounds off, and at most
 * MAX_FENCE_CELLS long, centred on the tap. Null if the tap isn't near the edge.
 */
export const fenceAt = (shape: string[], p: Spot, reach = 7): Fence | null => {
  let best: { line: number; k: number; across: boolean; side: number; d: number } | null = null;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      if (!grassAt(shape, r, c)) continue;
      // Each side of the cell with sky beyond it: [line, cell along, across, which neighbour].
      const sides: [number, number, boolean, number][] = [
        [r, c, true, -1],
        [r + 1, c, true, 1],
        [c, r, false, -1],
        [c + 1, r, false, 1],
      ];
      for (const [line, k, across, side] of sides) {
        const sky = across ? !grassAt(shape, r + side, c) : !grassAt(shape, r, c + side);
        if (!sky) continue;
        const d = across ? segDist(p, k * CELL, line * CELL, (k + 1) * CELL, line * CELL) : segDist(p, line * CELL, k * CELL, line * CELL, (k + 1) * CELL);
        if (d <= reach && (!best || d < best.d)) best = { line, k, across, side, d };
      }
    }
  if (!best) return null;
  const { line, k, across, side } = best;
  // The grass cell beside this piece of line, for a cell `j` along it.
  const onRun = (j: number) => {
    const [gr, gc] = across ? [side < 0 ? line : line - 1, j] : [j, side < 0 ? line : line - 1];
    const [sr, sc] = across ? [gr + side, j] : [j, gc + side];
    return grassAt(shape, gr, gc) && !grassAt(shape, sr, sc);
  };
  let a = k;
  let b = k;
  while (onRun(a - 1)) a--;
  while (onRun(b + 1)) b++;
  if (b - a + 1 >= 4) {
    a++;
    b--;
  }
  const len = Math.min(MAX_FENCE_CELLS, b - a + 1);
  const at = Math.max(a, Math.min(b, k));
  const s = Math.max(a, Math.min(b - len + 1, at - Math.floor((len - 1) / 2)));
  const at0 = s * CELL;
  const at1 = (s + len) * CELL;
  const y = line * CELL;
  return across ? { x1: at0, y1: y, x2: at1, y2: y } : { x1: y, y1: at0, x2: y, y2: at1 };
};

/** The bonus star a maker's line earns their island: a double knock-off, else a spare turn. */
export const starFor = (level: Level, solution: Move[]): StarGoal | undefined => {
  if (runLevel({ ...level, star: 'combo' }, solution).star) return 'combo';
  if (runLevel({ ...level, star: 'spare' }, solution).star) return 'spare';
  return undefined;
};

const parseSpot = (v: unknown): Spot | null => (isRecord(v) && isNumber(v.x) && isNumber(v.y) ? { x: snap(v.x), y: snap(v.y) } : null);

export type Checked = { ok: true; level: Level; solution: Move[] } | { ok: false; error: string };
const no = (error: string): Checked => ({ ok: false, error });

/** Check an island someone made, and the line of moves they beat it with. */
export const checkLevel = (raw: unknown, rawSolution: unknown): Checked => {
  if (!isRecord(raw)) return no('That isn’t an island');

  // The outline: ROWS rows of COLS cells, sky all round the border. `%` is cracked grass.
  const rows = raw.shape;
  if (!Array.isArray(rows) || rows.length !== ROWS) return no('The island has the wrong size');
  const shape: string[] = [];
  let cells = 0;
  for (let r = 0; r < ROWS; r++) {
    const row: unknown = rows[r];
    if (typeof row !== 'string' || row.length !== COLS || /[^#%.]/.test(row)) return no('The island has the wrong size');
    if ((r === 0 || r === ROWS - 1) && row !== '.'.repeat(COLS)) return no('Leave sky around the island');
    if (row[0] !== '.' || row[COLS - 1] !== '.') return no('Leave sky around the island');
    for (const c of row) if (c !== '.') cells++;
    shape.push(row);
  }
  if (cells < MIN_CELLS) return no('The island is too small');

  const turns = raw.turns;
  if (!isNumber(turns) || !Number.isInteger(turns) || turns < 1 || turns > MAX_TURNS) return no('Pick a number of turns');

  const you = parseSpot(raw.you);
  if (!you || !canStand(shape, you)) return no('Your slime needs to start on the grass');

  if (!Array.isArray(raw.foes) || raw.foes.length < 1 || raw.foes.length > MAX_FOES) return no(`Add 1 to ${MAX_FOES} foes`);
  const foes: Foe[] = [];
  for (const f of raw.foes) {
    const spot = parseSpot(f);
    const kind = isRecord(f) ? FOE_KINDS.find((k) => k === f.kind) : undefined;
    if (!spot || !kind || !canStand(shape, spot)) return no('Every foe needs a type and a start on the grass');
    foes.push({ ...spot, kind });
  }

  const rocks: Rock[] = [];
  if (raw.rocks !== undefined) {
    if (!Array.isArray(raw.rocks) || raw.rocks.length > MAX_ROCKS) return no(`At most ${MAX_ROCKS} boulders`);
    for (const k of raw.rocks) {
      const spot = parseSpot(k);
      const r = isRecord(k) ? k.r : null;
      const size = ROCK_SIZES.find((s) => s === r);
      if (!spot || size === undefined) return no('That isn’t a boulder');
      const rock: Rock = { ...spot, r: size };
      if (!rockFits(shape, rock) || !rockClearOf(rock, [], rocks)) return no('Boulders need to sit on the grass, apart from each other');
      rocks.push(rock);
    }
  }

  const bumpers: Spot[] = [];
  if (raw.bumpers !== undefined) {
    if (!Array.isArray(raw.bumpers) || raw.bumpers.length > MAX_BUMPERS) return no(`At most ${MAX_BUMPERS} bumpers`);
    for (const k of raw.bumpers) {
      const spot = parseSpot(k);
      if (!spot) return no('That isn’t a bumper');
      if (!bumperFits(shape, spot) || !bumperClearOf(spot, [], rocks, bumpers)) return no('Bumpers need to sit on the grass, apart from the boulders');
      bumpers.push(spot);
    }
  }

  const fences: Fence[] = [];
  if (raw.fences !== undefined) {
    if (!Array.isArray(raw.fences) || raw.fences.length > MAX_FENCES) return no(`At most ${MAX_FENCES} fences`);
    for (const f of raw.fences) {
      if (!isRecord(f) || !isNumber(f.x1) || !isNumber(f.y1) || !isNumber(f.x2) || !isNumber(f.y2)) return no('That isn’t a fence');
      const fence: Fence = { x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2 };
      if (!fenceFits(shape, fence) || fences.some((o) => fencesOverlap(o, fence))) return no('Fences go along the edge of the island');
      fences.push(fence);
    }
  }

  let wind: number | undefined;
  if (raw.wind !== undefined) {
    wind = WIND_STEPS.find((w) => w === raw.wind);
    if (wind === undefined) return no('That isn’t a wind');
  }

  const props: Prop[] = [];
  if (raw.props !== undefined) {
    if (!Array.isArray(raw.props) || raw.props.length > MAX_PROPS) return no(`At most ${MAX_PROPS} things`);
    for (const p of raw.props) {
      const spot = parseSpot(p);
      const kind = isRecord(p) ? PROP_KINDS.find((k) => k === p.kind) : undefined;
      if (!spot || !kind) return no('That isn’t a thing the game has');
      const aimed = !!PROP_SPECS[kind].aimed;
      const d = aimed && isRecord(p) ? WIND_STEPS.find((w) => w === p.d) : undefined;
      if (aimed && d === undefined) return no('That thing needs a direction');
      const prop: Prop = { kind, ...spot, ...(d !== undefined ? { d } : {}) };
      if (!propFits(shape, prop) || !propClearOf(prop, [], rocks, bumpers, props)) return no('Things need to sit on the grass, apart from everything else');
      props.push(prop);
    }
    const portals = props.filter((p) => p.kind === 'portal').length;
    if (portals !== 0 && portals !== 2) return no('Portals come in pairs');
  }

  const slimes: Spot[] = [you, ...foes];
  for (let i = 0; i < slimes.length; i++) {
    const others = slimes.filter((_, j) => j !== i);
    if (!clearOf(slimes[i]!, others, rocks, bumpers, props)) return no('Slimes need a little room between them and everything else');
  }

  const level: Level = {
    shape,
    you,
    foes,
    turns,
    par: 0,
    ...(rocks.length ? { rocks } : {}),
    ...(bumpers.length ? { bumpers } : {}),
    ...(fences.length ? { fences } : {}),
    ...(raw.ice === true ? { ice: true } : {}),
    ...(wind !== undefined ? { wind } : {}),
    ...(props.length ? { props } : {}),
    ...(raw.tide === true ? { tide: true } : {}),
    ...(raw.jelly === true ? { jelly: true } : {}),
    // The editor sends this since foes began to mind the things on an island. One
    // sent without it (an older page still open) plays, and is checked, the old way.
    ...(raw.wits === 1 ? { wits: 1 } : {}),
    ...(typeof raw.look === 'number' && Number.isInteger(raw.look) && raw.look >= 0 && raw.look < LOOK_COUNT ? { look: raw.look } : {}),
  };

  // The maker's own line proves it can be beaten, and sets par.
  if (!Array.isArray(rawSolution) || rawSolution.length < 1 || rawSolution.length > turns) return no('Play your island through first');
  const solution: Move[] = [];
  for (const m of rawSolution) {
    if (!isValidMove(m)) return no('Play your island through first');
    solution.push({ d: m.d, p: m.p });
  }
  const run = runLevel(level, solution);
  if (!run.complete || run.turnsPlayed !== solution.length) return no('Play your island through first');
  if (run.fell) return no('You fell off in your own run. Change your moves');
  if (run.score < 1) return no('Push at least one slime off to post it');
  // The player has to matter: standing still all game must do worse than the maker did.
  const idle = runLevel(level, Array.from({ length: turns }, () => ({ d: 0, p: 0 })));
  if (idle.score >= run.score) return no('The foes knock each other off without you. Move them apart');
  const star = starFor(level, solution);
  return { ok: true, level: { ...level, par: run.score, ...(star ? { star } : {}) }, solution };
};
