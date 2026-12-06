import { DIR, dirFor } from './dirs.ts';
import { PROP_SPECS } from './props.ts';
import type { Prop } from './props.ts';

/*
 * Pushover's physics. One island, up to 7 slimes (you + 6 foes), simultaneous turns.
 *
 * Every turn each slime still on the island launches with its move for that turn: an
 * aim (0–71, 5° steps) and a power (0 = stay put, 1–8). Slimes slide, slow down by a
 * fixed friction and bounce off each other like equal-mass billiard balls. A slime
 * whose centre leaves the grass falls into the clouds. The turn ends when nothing moves.
 *
 * What else can vary an island (Terrain): boulders, which never move and which
 * everything bounces off; bumpers, which fling whoever hits them; fences along parts of
 * the coast, which bounce slimes back; ice, which has less friction so everything slides
 * further; wind, which bends every slide; and cracked grass ('%' in the shape), which
 * falls away at the end of a turn once a slime has slid off it. Islands can also hold
 * things from props.ts (mud, logs, portals, a UFO...), and three island-wide
 * effects: a rising tide, tremors and jelly.
 *
 * Deterministic by construction: fixed timestep, fixed iteration order, and only
 * + - * / and Math.sqrt (correctly rounded by IEEE 754, so identical in every engine).
 * The server replays a submitted run with this exact code to score it.
 */

export const CELL = 8;
export const COLS = 22;
export const ROWS = 22;
export const BOARD_W = COLS * CELL;
export const BOARD_H = ROWS * CELL;
export const RADIUS = 7;
export const MAX_POWER = 6;
export const MAX_FOES = 6;
export const MAX_TURNS = 5;

const FRICTION = 0.07; // speed lost per tick, px/tick
const ICE_FRICTION = 0.04; // on a frozen island: the same push goes about 1.75x as far
const SUBSTEPS = 2;
const RESTITUTION = 0.96;
/**
 * How heavy your slime is next to a foe (each foe weighs 1). A little extra: a knock
 * moves you a bit less far than it would a foe, and your push sends a foe a bit
 * further. Kept as a fraction so the sums stay exact everywhere.
 */
const YOU_MASS = 1.25;
const ROCK_BOUNCE = 0.9;
/** A bumper's radius, and the speed it adds as it throws a slime back out. */
export const BUMPER_R = 6;
const BUMPER_KICK = 1.5;
const FENCE_BOUNCE = 0.75;
/** How much the wind adds each tick to anything that is moving (always less than friction). */
const WIND_PUSH = 0.022;
/** A bomb's blast: how far it reaches, and the speed it gives at the middle and at the edge. */
export const BOOM_R = 36;
const BOOM_NEAR = 2.6;
const BOOM_FAR = 0.8;
/** How hard a bomb has to be hit to go off. */
const BOOM_MIN = 0.3;
/** The two boulder sizes. */
export const ROCK_SIZES = [6, 8] as const;
export const MAX_ROCKS = 6;
const MAX_TICKS = 1200;
/** Lone travel distance per power step, roughly (the arrow preview is exact). */
export const PX_PER_POWER = 12;

export type Move = { d: number; p: number };
export type Spot = { x: number; y: number };
/**
 * How a foe decides its move each turn.
 *   chaser   charges at you. Blocked by a hole or an edge, it comes round.
 *   dodger   gets away from you, but cleverly: of the spots it can reach it picks
 *            the one with the most grass around it that is also far from you, so it
 *            never backs itself up against an edge.
 *   mirror   makes the opposite of the move you make, at the same moment. It is the
 *            only kind that reacts to your aim; the rest decide from where everyone
 *            stands as the turn starts.
 *   sleeper  never moves.
 *   bomb     never moves. The first time anything hits it, it goes off: everyone
 *            near it is thrown away from it, harder the closer they are.
 * None ever slides itself off the island or over a hole: each pulls up short or
 * stays put. They only leave when pushed.
 *
 * A foe with no kind is from an island posted before kinds existed: it follows its
 * stored list of moves, one per turn.
 *
 * On an island with `wits` (every island made since) the foes also mind the things
 * on it: see wary().
 */
export const FOE_KINDS = ['chaser', 'dodger', 'mirror', 'sleeper', 'bomb'] as const;
export type FoeKind = (typeof FOE_KINDS)[number];
export type Foe = Spot & { kind?: FoeKind; /** A chaser's strength. */ power?: number; moves?: Move[] };
/** How hard a chaser charges unless the island says otherwise. */
export const CHASE_POWER = 4;

/** Every move a player can make: standing still, or any of 72 aims at any strength up to MAX_POWER. */
export const AIM_MOVES: Move[] = [{ d: 0, p: 0 }];
for (let d = 0; d < 72; d++) for (let p = 1; p <= MAX_POWER; p++) AIM_MOVES.push({ d, p });
export type Rock = Spot & { r: number };
/** A fence: a straight rail from one point to the other, along the coast. */
export type Fence = { x1: number; y1: number; x2: number; y2: number };

/** What changes how things slide, apart from the island's outline. */
export type Terrain = {
  /** Boulders: fixed and round. Everything bounces off them. */
  rocks?: Rock[];
  /** Bumpers: fixed, small and round. They throw back whoever hits them, faster. */
  bumpers?: Spot[];
  /** Fences: rails that bounce slimes back instead of letting them over the edge. */
  fences?: Fence[];
  /** A frozen island: less friction, so everything slides further. */
  ice?: boolean;
  /** Wind: the direction (0-71) it blows. Everything that moves drifts with it. */
  wind?: number;
  /** Things on the island (see props.ts). */
  props?: Prop[];
  /** Rising tide: the outer edge of the island sinks at the end of turns 2 and 4. */
  tide?: boolean;
  /** Jelly: slimes bounce off each other much harder. */
  jelly?: boolean;
};

/** The bonus star: an extra goal for players who can already clear the island. */
export type StarGoal = 'spare' | 'combo';

export type Level = Terrain & {
  /** ROWS strings of COLS chars: '#' grass, '%' cracked grass, '.' sky. */
  shape: string[];
  you: Spot;
  foes: Foe[];
  turns: number;
  /** Best score the solver (or the level's maker) found. */
  par: number;
  /** The island's bonus star, if it has one. */
  star?: StarGoal;
  /** The push the feed card and the first-time hand show, worked out ahead (see show.ts). */
  show?: Move;
  /**
   * 1: the foes mind the things on the island (see wary()). Islands posted before
   * that have no `wits` and play exactly as they did, so their scores and replays
   * still stand.
   */
  wits?: 1;
  /** The look (0-4: meadow, autumn, moor, steppe, ruins) its maker picked; without one, it comes from the outline. */
  look?: number;
};

/** How many looks an ordinary island can have (see client/island.ts). */
export const LOOK_COUNT = 5;

/** `spent`: a bomb that has already gone off. */
export type Body = { x: number; y: number; vx: number; vy: number; alive: boolean; spent?: boolean };

export type SimEvent =
  | { kind: 'hit'; a: number; b: number; x: number; y: number; force: number }
  | { kind: 'bonk'; who: number; x: number; y: number; force: number; bumper?: boolean; /** Off a thing (by index). */ prop?: number }
  | { kind: 'fall'; who: number; x: number; y: number; vx: number; vy: number }
  | { kind: 'boom'; who: number; x: number; y: number }
  | { kind: 'crumble'; cells: number[] }
  /** The ground under a thing, boulder, bumper or fence went: it sank with it. `i` is its index in the level's list. */
  | { kind: 'sink'; what: SinkWhat; i: number; x: number; y: number }
  /** A tornado flung `who`. */
  | { kind: 'fling'; prop: number; who: number };

/**
 * `gone`: cracked cells (row * COLS + col) that have fallen away, in order (and edge
 * cells the tide took).
 * `trod`: cracked cells a slime has slid over that have not fallen yet.
 * `turn`: turns finished so far. `broken`: things (by index) knocked down for good.
 * `sunk`: what went down with the ground under it, as "prop:3", "rock:0", "bumper:1", "fence:2".
 */
export type State = { bodies: Body[]; ticks: number; gone?: number[]; trod?: number[]; turn?: number; broken?: number[]; sunk?: string[] };

/** The kinds of things that can sink with the ground (see State.sunk). */
export type SinkWhat = 'prop' | 'rock' | 'bumper' | 'fence';

/** Where a sunk thing is kept in a live terrain: far off the board, where nothing reaches it, so indices stay the same. */
const SUNK_AT = -1e5;

/** What a live terrain changes, kept per `sunk` list (a new list is made each time something sinks). */
const liveCache = new WeakMap<string[], { level: Terrain; changes: Terrain }>();

/**
 * The island as it stands in `state`: what has sunk with the ground is left out. Things
 * keep their places in the list (a sunk one is moved far off the board), so indices in
 * events and in `broken` still match the level's.
 */
export const liveTerrain = <T extends Terrain>(level: T, state: { sunk?: string[] } | undefined): T => {
  const sunk = state?.sunk;
  if (!sunk || sunk.length === 0) return level;
  const hit = liveCache.get(sunk);
  if (hit && hit.level === level) return { ...level, ...hit.changes };
  const has = new Set(sunk);
  const keep = <V,>(what: SinkWhat) => (_: V, i: number) => !has.has(`${what}:${i}`);
  const changes: Terrain = {
    ...(level.props ? { props: level.props.map((p, i) => (has.has(`prop:${i}`) ? { ...p, x: SUNK_AT, y: SUNK_AT } : p)) } : {}),
    ...(level.rocks ? { rocks: level.rocks.filter(keep('rock')) } : {}),
    ...(level.bumpers ? { bumpers: level.bumpers.filter(keep('bumper')) } : {}),
    ...(level.fences ? { fences: level.fences.filter(keep('fence')) } : {}),
  };
  liveCache.set(sunk, { level, changes });
  return { ...level, ...changes };
};

/** Is this thing still on the island in `state`? */
export const isSunk = (state: { sunk?: string[] } | undefined, what: SinkWhat, i: number): boolean => !!state?.sunk?.includes(`${what}:${i}`);

export const STAY: Move = { d: 0, p: 0 };

const launchSpeed = (p: number) => (p <= 0 ? 0 : Math.sqrt(2 * FRICTION * PX_PER_POWER * p));
const frictionOf = (t: Terrain) => (t.ice ? ICE_FRICTION : FRICTION);

/** Half-width in pixels of the box blur that rounds the island's outline. */
const SMOOTH = 5;

/** Grass, cracked or not. */
const isGrassChar = (ch: string | undefined): boolean => ch === '#' || ch === '%';

const masks = new WeakMap<string[], Uint8Array>();

/**
 * The island as a BOARD_W x BOARD_H pixel mask (1 = grass). The level's cell grid is
 * blurred with a box and cut at half, which keeps straight edges exactly where the
 * cells put them, rounds corners and turns stair-steps into clean diagonals. Integer
 * sums only, so the mask is identical everywhere; the renderer draws this same mask,
 * so what you see is exactly where slimes fall.
 */
export const groundMask = (shape: string[]): Uint8Array => {
  const hit = masks.get(shape);
  if (hit) return hit;
  const mask = smoothMask(shape);
  masks.set(shape, mask);
  return mask;
};

const smoothMask = (shape: string[]): Uint8Array => {
  const W = BOARD_W;
  const H = BOARD_H;
  const cells = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = shape[Math.floor(y / CELL)];
    if (!row) continue;
    for (let x = 0; x < W; x++) if (isGrassChar(row[Math.floor(x / CELL)])) cells[y * W + x] = 1;
  }
  // Separable box sum: across, then down.
  const across = new Uint16Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let k = -SMOOTH; k <= SMOOTH; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < W) sum += cells[y * W + xx]!;
      }
      across[y * W + x] = sum;
    }
  const side = SMOOTH * 2 + 1;
  const need = Math.floor((side * side) / 2) + 1;
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let sum = 0;
      for (let k = -SMOOTH; k <= SMOOTH; k++) {
        const yy = y + k;
        if (yy >= 0 && yy < H) sum += across[yy * W + x]!;
      }
      if (sum >= need) mask[y * W + x] = 1;
    }
  return mask;
};

const onMask = (mask: Uint8Array, x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x < BOARD_W && y < BOARD_H && mask[Math.floor(y) * BOARD_W + Math.floor(x)] === 1;

export const isGround = (shape: string[], x: number, y: number): boolean => onMask(groundMask(shape), x, y);

const lives = new WeakMap<string[], Map<string, Uint8Array>>();
const livesByList = new WeakMap<number[], { shape: string[]; mask: Uint8Array }>();

/**
 * The ground as it stands once cells have gone: each gone cell is sky to its exact
 * square, and no scrap of the old rounded coast is left floating beside a bite the tide
 * (or a crack at the coast) took. Slimes fall by this mask, and the renderer draws the same one.
 */
export const liveMask = (shape: string[], gone: number[]): Uint8Array => {
  if (!gone.length) return groundMask(shape);
  const known = livesByList.get(gone);
  if (known && known.shape === shape) return known.mask;
  let byKey = lives.get(shape);
  if (!byKey) lives.set(shape, (byKey = new Map()));
  const key = [...gone].sort((a, b) => a - b).join(',');
  let mask = byKey.get(key);
  if (!mask) {
    const out = new Set(gone);
    const grass = (r: number, c: number) => isGrassChar(shape[r]?.[c]);
    // Gone cells joined to the sky, through other gone cells.
    const open = new Set<number>();
    const queue: number[] = [];
    for (const c of out) {
      const r = Math.floor(c / COLS);
      const k = c % COLS;
      const sky = [[r - 1, k], [r + 1, k], [r, k - 1], [r, k + 1]].some(([rr, kk]) => rr! < 0 || kk! < 0 || rr! >= ROWS || kk! >= COLS || !grass(rr!, kk!));
      if (sky) {
        open.add(c);
        queue.push(c);
      }
    }
    while (queue.length) {
      const c = queue.pop()!;
      const r = Math.floor(c / COLS);
      const k = c % COLS;
      for (const n of [r > 0 ? c - COLS : -1, r < ROWS - 1 ? c + COLS : -1, k > 0 ? c - 1 : -1, k < COLS - 1 ? c + 1 : -1])
        if (n >= 0 && out.has(n) && !open.has(n)) {
          open.add(n);
          queue.push(n);
        }
    }
    // The island as it was, with every gone cell cut to its square: grass that is left
    // keeps its edges exactly. The rounding the old coast spilled into the sky beside it
    // stays only where the coast as it is now would round there too.
    const cut = shape.map((row, r) => [...row].map((ch, k) => (open.has(r * COLS + k) ? '.' : ch)).join(''));
    const now = smoothMask(cut);
    // Plain grass only ever goes with the tide: round the new coast where it went, the
    // way the island's own corners are rounded. Cracks keep their square edges, and an
    // island the tide has not touched is cut exactly as it always was.
    const tidal = [...open].some((c) => shape[Math.floor(c / COLS)]?.[c % COLS] === '#');
    const round = tidal ? smoothMask(shape.map((row, r) => [...row].map((ch, k) => (ch === '#' && open.has(r * COLS + k) ? '.' : ch)).join(''))) : null;
    mask = new Uint8Array(groundMask(shape));
    for (let y = 0; y < BOARD_H; y++)
      for (let x = 0; x < BOARD_W; x++) {
        const i = y * BOARD_W + x;
        if (!mask[i]) continue;
        const c = Math.floor(y / CELL) * COLS + Math.floor(x / CELL);
        if (out.has(c) || (round && ((!grass(Math.floor(y / CELL), Math.floor(x / CELL)) && !now[i]) || !round[i]))) mask[i] = 0;
      }
    if (byKey.size > 64) byKey.clear();
    byKey.set(key, mask);
  }
  livesByList.set(gone, { shape, mask });
  return mask;
};

/** The cell (row * COLS + col) a point is in, or -1 off the board. */
export const cellAt = (x: number, y: number): number =>
  x >= 0 && y >= 0 && x < BOARD_W && y < BOARD_H ? Math.floor(y / CELL) * COLS + Math.floor(x / CELL) : -1;

/** Ground as it stands: the island, less the cells that have gone (see liveMask). */
const onLive = (shape: string[], gone: number[] | undefined, x: number, y: number): boolean =>
  onMask(gone?.length ? liveMask(shape, gone) : groundMask(shape), x, y);

export const isLiveGround = onLive;

const isCracked = (shape: string[], cell: number): boolean => cell >= 0 && shape[Math.floor(cell / COLS)]?.[cell % COLS] === '%';

export const createState = (level: Level): State => ({
  bodies: [level.you, ...level.foes].map((s) => ({ x: s.x, y: s.y, vx: 0, vy: 0, alive: true })),
  ticks: 0,
});

export const cloneState = (s: State): State => ({
  bodies: s.bodies.map((b) => ({ ...b })),
  ticks: s.ticks,
  ...(s.gone ? { gone: [...s.gone] } : {}),
  ...(s.trod ? { trod: [...s.trod] } : {}),
  ...(s.turn ? { turn: s.turn } : {}),
  ...(s.broken ? { broken: [...s.broken] } : {}),
  ...(s.sunk ? { sunk: [...s.sunk] } : {}),
});

/** Stored moves of an island from before kinds (see Foe): body 0 is you. */
export const turnMoves = (level: Level, turn: number, yours: Move): Move[] => [
  yours,
  ...level.foes.map((f) => f.moves?.[turn] ?? STAY),
];

/**
 * What everyone would like to do this turn, given where they stand: yours, then each
 * foe's by its kind. Chasers aim at wherever you are now (no trig: dirFor picks the
 * nearest of the 72 directions), so the same run always replays the same. Each foe
 * checks its own slide and nothing else: what happens after a bump is the game.
 */
export const movesAt = (level: Level, state: State, turn: number, yours: Move): Move[] => [
  yours,
  ...level.foes.map((f, i) => {
    if (!f.kind) return f.moves?.[turn] ?? STAY;
    if (f.kind === 'sleeper' || f.kind === 'bomb') return STAY;
    const gone = state.gone;
    const ground = (x: number, y: number) => isLiveGround(level.shape, gone, x, y) && !doomed(level, x, y, state.turn ?? 0, false);
    const me = state.bodies[0];
    const b = state.bodies[i + 1];
    if (!b?.alive) return STAY;
    if (level.wits) return wary(level, state, f, b, me, yours);
    // No foe ever takes itself off the island: each makes the strongest version of
    // its move that still lands it on the grass with room to spare, or stays put.
    // The whole slide has to stay on the grass even if nobody is in the way: you may
    // step aside, and a foe that then sails off the edge has thrown itself off.
    // `margin` is how much grass it wants around where it stops.
    const careful = (d: number, most: number, margin = 6): Move | null => {
      for (let p = most; p >= 1; p--) {
        const end = slideEnd(level, b, { d, p }, gone, state);
        if (end && [[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]].every(([dx, dy]) => ground(end.x + dx!, end.y + dy!))) return { d, p };
      }
      return null;
    };
    if (f.kind === 'mirror') return (yours.p > 0 ? careful((yours.d + DIR.length / 2) % DIR.length, yours.p) : null) ?? STAY;
    if (f.kind === 'dodger') {
      if (!me?.alive) return STAY;
      // Room around a spot: the widest ring of eight points that is all grass.
      const room = (x: number, y: number) => {
        let r = 0;
        for (const ring of [6, 12, 18, 24, 30]) {
          for (let k = 0; k < 8; k++) {
            const [ux, uy] = DIR[k * 9]!;
            if (!ground(x + ux * ring, y + uy * ring)) return r;
          }
          r = ring;
        }
        return r;
      };
      // Room counts for more than distance from you. Staying is an option, but a
      // dodger is restless: it only sits still where moving would be clearly worse.
      let best: Move = STAY;
      let bestScore = room(b.x, b.y) * 3 + Math.min(90, Math.sqrt((b.x - me.x) ** 2 + (b.y - me.y) ** 2)) - 18;
      for (let d = 0; d < DIR.length; d += 6)
        for (const p of [2, 4]) {
          const end = slideEnd(level, b, { d, p }, gone, state);
          if (!end) continue;
          const space = room(end.x, end.y);
          if (space < 6) continue;
          const score = space * 3 + Math.min(90, Math.sqrt((end.x - me.x) ** 2 + (end.y - me.y) ** 2));
          if (score > bestScore) {
            bestScore = score;
            best = { d, p };
          }
        }
      return best;
    }
    if (!me?.alive) return STAY;
    const power = f.power ?? CHASE_POWER;
    // Straight at you if that is safe at any strength; otherwise a little to one side,
    // so a chaser blocked by a hole or an edge comes round instead of sitting still.
    const at = dirFor(me.x - b.x, me.y - b.y);
    let charge: Move = STAY;
    // A chaser is bold: it will stop right at an edge, and tries wider and wider to
    // one side before it gives up and stands still.
    for (const off of [0, 3, -3, 6, -6, 9, -9, 12, -12]) {
      const m = careful((at + off + DIR.length) % DIR.length, power, 2);
      if (m) {
        charge = m;
        break;
      }
    }
    return charge;
  }),
];

/** How much nearer to you a chaser's push has to bring it to be worth making. */
const HEADWAY = 4;
/** A chaser with something in its way tries this far to each side of you (in aims of 5 degrees): up to a quarter turn. */
const ROUND = [0, 3, -3, 6, -6, 9, -9, 12, -12, 15, -15, 18, -18];
/** Every way a foe can leave a spot it can't stay on, nearest its first choice first. */
const ANY_WAY = [0, 3, -3, 6, -6, 9, -9, 12, -12, 15, -15, 18, -18, 21, -21, 24, -24, 27, -27, 30, -30, 33, -33, 36];

/** The widest ring of eight points round a spot that is all ground: how much room there is. */
const roomAround = (ground: (x: number, y: number) => boolean, x: number, y: number): number => {
  let r = 0;
  for (const ring of [6, 12, 18, 24, 30]) {
    for (let k = 0; k < 8; k++) {
      const [ux, uy] = DIR[k * 9]!;
      if (!ground(x + ux * ring, y + uy * ring)) return r;
    }
    r = ring;
  }
  return r;
};

/**
 * A foe's move on an island where the foes mind the things on it (`wits`). As ever,
 * none takes itself off the island, and each checks its own slide and nothing else.
 * On top of that:
 *   - none stops, or stays, where it would be out a turn later by its own doing: on
 *     the edge the tide is about to take, on a trapdoor about to open, where flames
 *     are about to come, under a storm cloud drifting in. One that is pushed there
 *     is still out (or has one turn to get away, if it is the kind that moves);
 *   - a chaser still charges straight at you when nothing is in the way. When
 *     something is (a boulder, a log, a magnet's pull...) it goes round: it makes
 *     the push that brings it nearest to you without sliding into anything;
 *   - a dodger only slides where nothing is in its way.
 * A mirror answers your move and nothing else, so it can still bump into things.
 */
const wary = (level: Level, state: State, f: Foe, b: Body, me: Body | undefined, yours: Move): Move => {
  const gone = state.gone;
  const now = state.turn ?? 0;
  const ground = (x: number, y: number) => isLiveGround(level.shape, gone, x, y) && !doomed(level, x, y, now, false);
  // What is left of the island when this turn ends: after turns 2 and 4 the tide takes the edge.
  const left = level.tide && now % 2 === 1 ? [...(gone ?? []), ...edgeCells(level.shape, gone)] : gone;
  /** A slime that stops here is still standing when the next turn starts. */
  const lasts = (s: Spot) => isLiveGround(level.shape, left, s.x, s.y) && !doomed(level, s.x, s.y, now + 1, true);
  /** Grass under it and `margin` to every side. */
  const roomy = (s: Spot, margin: number) =>
    [[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]].every(([dx, dy]) => ground(s.x + dx!, s.y + dy!));
  // Standing still is only an answer where it is safe to stand: not under a storm
  // cloud (it strikes when the turn ends), nor on ground about to go.
  const canStay = !doomed(level, b.x, b.y, now, true) && lasts(b);
  const turned = (d: number, off: number) => (d + off + DIR.length) % DIR.length;

  if (f.kind === 'mirror') {
    if (yours.p <= 0) return STAY;
    const d = turned(yours.d, DIR.length / 2);
    for (let p = yours.p; p >= 1; p--) {
      const s = scout(level, b, { d, p }, gone, state);
      if (s && roomy(s.end, 6) && lasts(s.end)) return { d, p };
    }
    return STAY;
  }
  if (!me?.alive) return STAY;
  const far = (s: Spot) => Math.sqrt((s.x - me.x) * (s.x - me.x) + (s.y - me.y) * (s.y - me.y));

  if (f.kind === 'dodger') {
    // Room counts for more than distance from you. Staying is an option, but a
    // dodger is restless: it only sits still where moving would be clearly worse.
    let best: Move = STAY;
    let bestScore = canStay ? roomAround(ground, b.x, b.y) * 3 + Math.min(90, far(b)) - 18 : -Infinity;
    for (let d = 0; d < DIR.length; d += 6)
      for (const p of [2, 4]) {
        const s = scout(level, b, { d, p }, gone, state);
        if (!s || s.bumped || !lasts(s.end)) continue;
        const space = roomAround(ground, s.end.x, s.end.y);
        // With nowhere safe to stand, a tight spot will do.
        if (space < 6 && canStay) continue;
        const score = space * 3 + Math.min(90, far(s.end));
        if (score > bestScore) {
          bestScore = score;
          best = { d, p };
        }
      }
    return best;
  }

  // A chaser. It is bold: it will stop right at an edge.
  const power = f.power ?? CHASE_POWER;
  const at = dirFor(me.x - b.x, me.y - b.y);
  const from = far(b);
  const safe = (s: Scouted | null): s is Scouted => !!s && roomy(s.end, 2) && lasts(s.end);
  // Straight at you, as hard as is safe: the charge, if nothing is in the way.
  for (let p = power; p >= 1; p--) {
    const s = scout(level, b, { d: at, p }, gone, state, me);
    if (!safe(s)) continue;
    if (!s.bumped && (s.reached || far(s.end) <= from - HEADWAY)) return { d: at, p };
    break;
  }
  // Something is in the way: the push that brings it nearest to you without sliding
  // into anything. Of two as good, the straighter and then the stronger.
  let best: Move | null = null;
  let nearest = from - HEADWAY;
  for (const off of ROUND)
    for (let p = power; p >= 1; p--) {
      const d = turned(at, off);
      const s = scout(level, b, { d, p }, gone, state, me);
      if (!safe(s) || s.bumped) continue;
      const dist = s.reached ? 0 : far(s.end);
      if (dist < nearest) {
        nearest = dist;
        best = { d, p };
      }
    }
  if (best) return best;
  if (canStay) return STAY;
  // Nowhere nearer to go, and where it stands is about to go: any safe way out, a clean one first.
  for (const clean of [true, false])
    for (const off of ANY_WAY)
      for (let p = power; p >= 1; p--) {
        const d = turned(at, off);
        const s = scout(level, b, { d, p }, gone, state, me);
        if (safe(s) && !(clean && s.bumped)) return { d, p };
      }
  return STAY;
};

export const launch = (state: State, moves: Move[]): void => {
  state.ticks = 0;
  state.bodies.forEach((b, i) => {
    const m = moves[i] ?? STAY;
    if (!b.alive || m.p <= 0) return;
    const [ux, uy] = DIR[((m.d % DIR.length) + DIR.length) % DIR.length]!;
    const v = launchSpeed(Math.min(MAX_POWER, Math.round(m.p)));
    b.vx = ux * v;
    b.vy = uy * v;
  });
};

export const isMoving = (state: State): boolean =>
  state.ticks < MAX_TICKS && state.bodies.some((b) => b.alive && (b.vx !== 0 || b.vy !== 0));

const collide = (bodies: Body[], events: SimEvent[], bombs: boolean[], restitution = RESTITUTION) => {
  const min = RADIUS * 2;
  const booms: number[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]!;
    if (!a.alive) continue;
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j]!;
      if (!b.alive) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let d2 = dx * dx + dy * dy;
      if (d2 >= min * min) continue;
      if (d2 === 0) {
        dx = 1;
        dy = 0;
        d2 = 1;
      }
      const dist = Math.sqrt(d2);
      const nx = dx / dist;
      const ny = dy / dist;
      // Push apart so they just touch.
      const push = (min - dist) / 2;
      a.x -= nx * push;
      a.y -= ny * push;
      b.x += nx * push;
      b.y += ny * push;
      // Closing speed along the line between centres.
      const vn = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
      if (vn <= 0) continue;
      // Body 0 is you, and a little heavier; i < j, so only a can be you.
      const ma = i === 0 ? YOU_MASS : 1;
      const impulse = (vn * (1 + restitution)) / (1 / ma + 1);
      a.vx -= (impulse / ma) * nx;
      a.vy -= (impulse / ma) * ny;
      b.vx += impulse * nx;
      b.vy += impulse * ny;
      events.push({ kind: 'hit', a: i, b: j, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, force: vn });
      if (vn >= BOOM_MIN)
        for (const k of [i, j])
          if (bombs[k] && !bodies[k]!.spent) {
            bodies[k]!.spent = true;
            booms.push(k);
          }
    }
  }
  // A bomb that was hit goes off: everyone near it is thrown away from it.
  for (const k of booms) {
    const bomb = bodies[k]!;
    events.push({ kind: 'boom', who: k, x: bomb.x, y: bomb.y });
    bodies.forEach((o, i) => {
      if (i === k || !o.alive) return;
      const dx = o.x - bomb.x;
      const dy = o.y - bomb.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= BOOM_R * BOOM_R || d2 === 0) return;
      const d = Math.sqrt(d2);
      const v = (BOOM_FAR + (BOOM_NEAR - BOOM_FAR) * (1 - d / BOOM_R)) / (i === 0 ? YOU_MASS : 1);
      o.vx += (dx / d) * v;
      o.vy += (dy / d) * v;
    });
  }
};

/** Bounce one slime off any boulder, bumper, fence or solid thing it has run into. */
const bounceOffTerrain = (b: Body, who: number, t: Terrain, events: SimEvent[] | null, broken?: number[], turn = 0) => {
  bounceOffRocks(b, who, t.rocks, events);
  if (t.props) bounceOffProps(b, who, t.props, events, broken, turn);
  if (t.bumpers)
    for (const k of t.bumpers) {
      const min = RADIUS + BUMPER_R;
      let dx = b.x - k.x;
      let dy = b.y - k.y;
      let d2 = dx * dx + dy * dy;
      if (d2 >= min * min) continue;
      if (d2 === 0) {
        dx = 1;
        dy = 0;
        d2 = 1;
      }
      const dist = Math.sqrt(d2);
      const nx = dx / dist;
      const ny = dy / dist;
      b.x = k.x + nx * min;
      b.y = k.y + ny * min;
      const vn = b.vx * nx + b.vy * ny;
      if (vn > 0) continue;
      // Reflect fully, then the kick: it always leaves faster than it came in.
      b.vx += (-2 * vn + BUMPER_KICK) * nx;
      b.vy += (-2 * vn + BUMPER_KICK) * ny;
      events?.push({ kind: 'bonk', who, x: k.x + nx * BUMPER_R, y: k.y + ny * BUMPER_R, force: BUMPER_KICK - vn, bumper: true });
    }
  if (t.fences)
    for (const f of t.fences) {
      const ex = f.x2 - f.x1;
      const ey = f.y2 - f.y1;
      const len2 = ex * ex + ey * ey;
      let u = len2 > 0 ? ((b.x - f.x1) * ex + (b.y - f.y1) * ey) / len2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const cx = f.x1 + ex * u;
      const cy = f.y1 + ey * u;
      const dx = b.x - cx;
      const dy = b.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= RADIUS * RADIUS || d2 === 0) continue;
      const dist = Math.sqrt(d2);
      const nx = dx / dist;
      const ny = dy / dist;
      b.x = cx + nx * RADIUS;
      b.y = cy + ny * RADIUS;
      const vn = b.vx * nx + b.vy * ny;
      if (vn >= 0) continue;
      b.vx -= (1 + FENCE_BOUNCE) * vn * nx;
      b.vy -= (1 + FENCE_BOUNCE) * vn * ny;
      events?.push({ kind: 'bonk', who, x: cx, y: cy, force: -vn });
    }
};

/** Bounce one slime off any boulder it has run into. */
const bounceOffRocks = (b: Body, who: number, rocks: Rock[] | undefined, events: SimEvent[] | null) => {
  if (!rocks) return;
  for (const rock of rocks) {
    const min = RADIUS + rock.r;
    let dx = b.x - rock.x;
    let dy = b.y - rock.y;
    let d2 = dx * dx + dy * dy;
    if (d2 >= min * min) continue;
    if (d2 === 0) {
      dx = 1;
      dy = 0;
      d2 = 1;
    }
    const dist = Math.sqrt(d2);
    const nx = dx / dist;
    const ny = dy / dist;
    // Back out to the boulder's surface, then reflect the part of the speed heading in.
    b.x = rock.x + nx * min;
    b.y = rock.y + ny * min;
    const vn = b.vx * nx + b.vy * ny;
    if (vn >= 0) continue;
    b.vx -= (1 + ROCK_BOUNCE) * vn * nx;
    b.vy -= (1 + ROCK_BOUNCE) * vn * ny;
    events?.push({ kind: 'bonk', who, x: rock.x + nx * rock.r, y: rock.y + ny * rock.r, force: -vn });
  }
};

/** Unit vector a thing points along. */
const aim = (p: Prop): readonly [number, number] => DIR[(((p.d ?? 0) % DIR.length) + DIR.length) % DIR.length]!;

/** Where a thing stands on a turn (0 = the first): things that move go a step every turn. */
export const posAt = (p: Prop, turn: number): Spot => {
  const move = PROP_SPECS[p.kind].move;
  if (!move || turn <= 0) return p;
  const [ux, uy] = aim(p);
  return { x: p.x + ux * move * turn, y: p.y + uy * move * turn };
};

/**
 * Spots a thing reaches besides its own, that must be on the grass for it to make
 * sense: where a storm cloud or a tornado drifts to.
 */
export const reachOf = (p: Prop, turns: number): Spot[] =>
  PROP_SPECS[p.kind].move ? Array.from({ length: turns - 1 }, (_, t) => posAt(p, t + 1)) : [];

/** Knock a slime straight away from a point (the way `p` points, if right on it). */
const kick = (b: Body, from: Spot, power: number, p: Prop) => {
  const dx = b.x - from.x;
  const dy = b.y - from.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  const [nx, ny] = d > 0 ? [dx / d, dy / d] : aim(p);
  b.vx += nx * power;
  b.vy += ny * power;
};

/** A hit hard enough to knock a bowling pin down. */
const BREAK_MIN = 0.3;
/** Jelly: how bouncy slimes are off each other. */
const JELLY_RESTITUTION = 1.3;

/** Bounce off a point of contact at (cx, cy), `min` from the slime's middle. Returns the speed it hit with, or 0. */
const bounceAt = (b: Body, cx: number, cy: number, min: number, bounce: number, inside: boolean): { vn: number; nx: number; ny: number } | null => {
  let dx = b.x - cx;
  let dy = b.y - cy;
  let d2 = dx * dx + dy * dy;
  if (!inside && d2 >= min * min) return null;
  if (d2 === 0) {
    dx = 1;
    dy = 0;
    d2 = 1;
  }
  const dist = Math.sqrt(d2);
  let nx = dx / dist;
  let ny = dy / dist;
  if (inside) {
    nx = -nx;
    ny = -ny;
  }
  b.x = cx + nx * min;
  b.y = cy + ny * min;
  const vn = b.vx * nx + b.vy * ny;
  if (vn >= 0) return null;
  b.vx -= (1 + bounce) * vn * nx;
  b.vy -= (1 + bounce) * vn * ny;
  return { vn: -vn, nx, ny };
};

/** Bounce one slime off any solid thing: round ones, square ones and logs. */
const bounceOffProps = (b: Body, who: number, props: Prop[], events: SimEvent[] | null, broken?: number[], turn = 0) => {
  props.forEach((p, i) => {
    const spec = PROP_SPECS[p.kind];
    if (spec.solid) {
      if (broken?.includes(i)) return;
      const { r, bounce, breaks, punch } = spec.solid;
      const at = posAt(p, turn);
      const hit = bounceAt(b, at.x, at.y, RADIUS + r, bounce, false);
      if (!hit) return;
      if (punch) {
        const [ux, uy] = aim(p);
        // Only from in front of the glove: it punches the way it points.
        if (hit.nx * ux + hit.ny * uy > 0.3) {
          b.vx += ux * punch;
          b.vy += uy * punch;
        }
      }
      if (breaks && hit.vn >= BREAK_MIN && broken) broken.push(i);
      events?.push({ kind: 'bonk', who, x: at.x + hit.nx * r, y: at.y + hit.ny * r, force: hit.vn, prop: i });
    } else if (spec.bar) {
      // The bar lies the way it points.
      const [ux, uy] = aim(p);
      const { half, bounce } = spec.bar;
      let u = (b.x - p.x) * ux + (b.y - p.y) * uy;
      u = u < -half ? -half : u > half ? half : u;
      const cx = p.x + ux * u;
      const cy = p.y + uy * u;
      const hit = bounceAt(b, cx, cy, RADIUS, bounce, false);
      if (hit) events?.push({ kind: 'bonk', who, x: cx, y: cy, force: hit.vn, prop: i });
    }
  });
};

/**
 * Whether ground at (x, y) is somewhere a thing acts on a slider: a pad, a fan or
 * hydrant jet, a snail's trail. (Bumping into a thing shows up as a bonk instead.)
 */
export const feels = (props: Prop[] | undefined, x: number, y: number, turn: number): boolean =>
  (props ?? []).some((spot) => {
    const spec = PROP_SPECS[spot.kind];
    const p = spec.move ? posAt(spot, turn) : spot;
    const [ux, uy] = aim(spot);
    if (spec.beam) {
      const along = (x - p.x) * ux + (y - p.y) * uy;
      const across = (x - p.x) * -uy + (y - p.y) * ux;
      if (along > 0 && along < spec.beam.len && across < spec.beam.half && across > -spec.beam.half) return true;
    }
    if (spec.pad) {
      const dx = x - p.x;
      const dy = y - p.y;
      if (dx * dx + dy * dy < spec.pad.r * spec.pad.r) return true;
    }
    return false;
  });

/**
 * What the ground under a sliding slime does to it this tick: pads, fan beams and warp
 * portals. Returns how much extra friction it meets.
 */
const stir = (b: Body, props: Prop[] | undefined, turn = 0): number => {
  if (!props || (b.vx === 0 && b.vy === 0)) return 0;
  let drag = 0;
  for (let i = 0; i < props.length; i++) {
    const spot = props[i]!;
    const spec = PROP_SPECS[spot.kind];
    const p: Prop = spec.move ? { ...spot, ...posAt(spot, turn) } : spot;
    if (spec.beam) {
      const [ux, uy] = aim(p);
      const rx = b.x - p.x;
      const ry = b.y - p.y;
      const along = rx * ux + ry * uy;
      const across = rx * -uy + ry * ux;
      if (along > 0 && along < spec.beam.len && across < spec.beam.half && across > -spec.beam.half) {
        b.vx += ux * spec.beam.push;
        b.vy += uy * spec.beam.push;
      }
    }
    const pad = spec.pad;
    if (!pad) continue;
    const dx = b.x - p.x;
    const dy = b.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= pad.r * pad.r) continue;
    if (pad.drag) drag += pad.drag;
    if ((pad.pull || pad.spin) && d2 > 0) {
      const dist = Math.sqrt(d2);
      const nx = dx / dist;
      const ny = dy / dist;
      if (pad.pull) {
        b.vx -= nx * pad.pull;
        b.vy -= ny * pad.pull;
      }
      if (pad.spin) {
        // Clockwise on screen (y points down): along (-ny, nx).
        b.vx -= ny * pad.spin;
        b.vy += nx * pad.spin;
      }
    }
    const speed = pad.boost || pad.steer ? Math.sqrt(b.vx * b.vx + b.vy * b.vy) : 0;
    if (pad.boost && speed > 0) {
      b.vx += (b.vx / speed) * pad.boost;
      b.vy += (b.vy / speed) * pad.boost;
    }
    if (pad.steer) {
      // Keeps the speed it has now, a boost included.
      const [ux, uy] = aim(p);
      const now = pad.boost ? Math.sqrt(b.vx * b.vx + b.vy * b.vy) : speed;
      b.vx = ux * now;
      b.vy = uy * now;
    }
    if (pad.warp) {
      const other = props.find((o, j) => j !== i && o.kind === p.kind && o.x !== SUNK_AT);
      const speedNow = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      if (other && speedNow > 0) {
        // Out of the other portal, just clear of its mouth, still going the same way.
        const out = pad.r + RADIUS + 2;
        b.x = other.x + (b.vx / speedNow) * out;
        b.y = other.y + (b.vy / speedNow) * out;
        return drag;
      }
    }
  }
  return drag;
};

/** How far past a deadly outline a slime's middle can be and still be out: its body overlaps the outline by 2. */
const DOOM_OVERLAP = RADIUS - 2;

/**
 * Ground a slime can't survive at (x, y): lava, the middle of a black hole, an
 * open trapdoor, or (for a slime come to rest) under the UFO.
 */

export const doomed = (t: Terrain, x: number, y: number, turn: number, resting: boolean): boolean => {
  if (!t.props) return false;
  for (const spot of t.props) {
    const doom = PROP_SPECS[spot.kind].doom;
    if (!doom) continue;
    if (doom.when === 'odd' && turn % 2 !== 1) continue;
    if (doom.when === 'rest' && !resting) continue;
    const p: Prop = PROP_SPECS[spot.kind].move ? { ...spot, ...posAt(spot, turn) } : spot;
    let dx = x - p.x;
    let dy = y - p.y;
    if (doom.ahead) {
      // Its line starts out in front of it (a dragon's flames).
      const [ux, uy] = aim(p);
      dx -= ux * doom.ahead;
      dy -= uy * doom.ahead;
    }
    if (doom.bar) {
      const [ux, uy] = aim(p);
      let u = dx * ux + dy * uy;
      u = u < -doom.bar ? -doom.bar : u > doom.bar ? doom.bar : u;
      dx -= ux * u;
      dy -= uy * u;
    }
    // Out once the slime's body is clearly over the outline drawn round it, not
    // only when its middle is.
    const reach = doom.r + DOOM_OVERLAP;
    if (dx * dx + dy * dy < reach * reach) return true;
  }
  return false;
};

/** The wind's push this tick on something moving (nothing if there is no wind). */
const blow = (b: Body, t: Terrain) => {
  if (t.wind === undefined || (b.vx === 0 && b.vy === 0)) return;
  const [wx, wy] = DIR[((t.wind % DIR.length) + DIR.length) % DIR.length]!;
  b.vx += wx * WIND_PUSH;
  b.vy += wy * WIND_PUSH;
};

const slowDown = (b: Body, friction: number) => {
  const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
  if (speed <= friction) {
    b.vx = 0;
    b.vy = 0;
  } else {
    const k = (speed - friction) / speed;
    b.vx *= k;
    b.vy *= k;
  }
};

/** Advance one tick. Returns what happened (hits, bounces, falls) for effects and scoring. */
export const step = (state: State, island: Terrain & { shape: string[]; foes?: Foe[] }): SimEvent[] => {
  const level = liveTerrain(island, state);
  const events: SimEvent[] = [];
  const { bodies } = state;
  const bombs = [false, ...(level.foes ?? []).map((f) => f.kind === 'bomb')];
  const turn = state.turn ?? 0;
  for (let s = 0; s < SUBSTEPS; s++) {
    for (const b of bodies) {
      if (!b.alive) continue;
      b.x += b.vx / SUBSTEPS;
      b.y += b.vy / SUBSTEPS;
    }
    collide(bodies, events, bombs, level.jelly ? JELLY_RESTITUTION : RESTITUTION);
    bodies.forEach((b, who) => {
      if (!b.alive) return;
      if (level.props) {
        const before = state.broken?.length ?? 0;
        const broken = [...(state.broken ?? [])];
        bounceOffTerrain(b, who, level, events, broken, turn);
        if (broken.length > before) state.broken = broken;
      } else bounceOffTerrain(b, who, level, events);
    });
    bodies.forEach((b) => {
      // Cracked grass slid over: it falls away when the turn ends (see endTurn).
      if (!b.alive || (b.vx === 0 && b.vy === 0)) return;
      const c = cellAt(b.x, b.y);
      if (isCracked(level.shape, c) && !(state.trod ?? []).includes(c)) state.trod = [...(state.trod ?? []), c];
    });
    bodies.forEach((b, who) => {
      if (b.alive && (!onLive(level.shape, state.gone, b.x, b.y) || doomed(level, b.x, b.y, turn, false))) {
        b.alive = false;
        events.push({ kind: 'fall', who, x: b.x, y: b.y, vx: b.vx, vy: b.vy });
        b.vx = 0;
        b.vy = 0;
      }
    });
  }
  const friction = frictionOf(level);
  for (const b of bodies)
    if (b.alive) {
      blow(b, level);
      const drag = level.props ? stir(b, level.props, turn) : 0;
      slowDown(b, drag < 0 ? 0 : drag > 0 ? friction + drag : friction);
    }
  state.ticks += 1;
  return events;
};

/** Grass cells at the edge of the island as it stands: next to sky, or to ground already gone. */
const edgeCells = (shape: string[], gone: number[] | undefined): number[] => {
  const live = (r: number, c: number) => r >= 0 && c >= 0 && r < ROWS && c < COLS && isGrassChar(shape[r]?.[c]) && !gone?.includes(r * COLS + c);
  const out: number[] = [];
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++)
      if (live(r, c) && !(live(r - 1, c) && live(r + 1, c) && live(r, c - 1) && live(r, c + 1))) out.push(r * COLS + c);
  return out;
};

/**
 * When everything has stopped: the UFO and storm clouds take anyone resting under
 * them, cracked grass that a slime slid over falls away (unless a slime is
 * standing on it: then it goes once they leave), and after turns 2 and 4 the tide takes
 * the edge of the island. Anyone left standing over sky falls. Call once per turn, after the last step.
 */
export const endTurn = (state: State, island: Level): SimEvent[] => {
  let level = liveTerrain(island, state);
  const events: SimEvent[] = [];
  const turn = state.turn ?? 0;
  state.turn = turn + 1;
  const fall = (b: Body, who: number) => {
    b.alive = false;
    events.push({ kind: 'fall', who, x: b.x, y: b.y, vx: 0, vy: 0 });
  };
  if (level.props) {
    state.bodies.forEach((b, who) => {
      if (b.alive && doomed(level, b.x, b.y, turn, true)) fall(b, who);
    });
  }
  if (state.trod?.length) {
    const under = new Set(state.bodies.filter((b) => b.alive).map((b) => cellAt(b.x, b.y)));
    const cells = state.trod.filter((c) => !under.has(c));
    if (cells.length) {
      state.trod = state.trod.filter((c) => under.has(c));
      state.gone = [...(state.gone ?? []), ...cells];
      events.push({ kind: 'crumble', cells });
    }
  }
  if (level.tide && turn % 2 === 1) {
    const cells = edgeCells(level.shape, state.gone);
    if (cells.length) {
      state.gone = [...(state.gone ?? []), ...cells];
      events.push({ kind: 'crumble', cells });
      // What stood on the edge goes down with it.
      events.push(...sinkWithTide(state, island, cells));
      level = liveTerrain(island, state);
    }
  }
  if (events.length)
    state.bodies.forEach((b, who) => {
      if (b.alive && (!onLive(level.shape, state.gone, b.x, b.y) || doomed(level, b.x, b.y, state.turn ?? 0, false))) fall(b, who);
    });
  return events;
};

/** How much of a round footprint (`reach` across from its middle) has ground under it: 0 to 1. */
const footing = (shape: string[], gone: number[] | undefined, x: number, y: number, reach: number): number => {
  let on = onLive(shape, gone, x, y) ? 1 : 0;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    if (onLive(shape, gone, x + Math.cos(a) * reach, y + Math.sin(a) * reach)) on++;
  }
  return on / 9;
};

/**
 * The tide just took `taken` (cells): whatever stood there sinks with it. A thing goes
 * when less than half of the ground under it is left and the tide took ground right by
 * it. Things in the air stay.
 */
const sinkWithTide = (state: State, level: Level, taken: number[]): SimEvent[] => {
  const out: SimEvent[] = [];
  const turn = state.turn ?? 0;
  const near = (x: number, y: number, reach: number) =>
    taken.some((c) => {
      const cx = (c % COLS) * CELL + CELL / 2;
      const cy = Math.floor(c / COLS) * CELL + CELL / 2;
      const d = reach + CELL;
      return (cx - x) * (cx - x) + (cy - y) * (cy - y) <= d * d;
    });
  const sinks = (what: SinkWhat, i: number, x: number, y: number, reach: number) => {
    if (isSunk(state, what, i) || footing(level.shape, state.gone, x, y, reach) >= 0.5 || !near(x, y, reach)) return;
    state.sunk = [...(state.sunk ?? []), `${what}:${i}`];
    out.push({ kind: 'sink', what, i, x, y });
  };
  (level.props ?? []).forEach((p, i) => {
    const spec = PROP_SPECS[p.kind];
    if (spec.flies) return;
    const at = spec.move ? posAt(p, turn) : p;
    sinks('prop', i, at.x, at.y, Math.min(spec.room, 8));
  });
  (level.rocks ?? []).forEach((r, i) => sinks('rock', i, r.x, r.y, r.r));
  (level.bumpers ?? []).forEach((b, i) => sinks('bumper', i, b.x, b.y, BUMPER_R));
  // A fence runs along the coast: it goes once no ground is left beside it, on either side.
  (level.fences ?? []).forEach((f, i) => {
    const mx = (f.x1 + f.x2) / 2;
    const my = (f.y1 + f.y2) / 2;
    if (isSunk(state, 'fence', i) || !near(mx, my, CELL)) return;
    const len = Math.hypot(f.x2 - f.x1, f.y2 - f.y1) || 1;
    const nx = ((f.y1 - f.y2) / len) * (CELL / 2);
    const ny = ((f.x2 - f.x1) / len) * (CELL / 2);
    const held = [0.2, 0.5, 0.8].some((t) => {
      const x = f.x1 + (f.x2 - f.x1) * t;
      const y = f.y1 + (f.y2 - f.y1) * t;
      return onLive(level.shape, state.gone, x + nx, y + ny) || onLive(level.shape, state.gone, x - nx, y - ny);
    });
    if (held) return;
    state.sunk = [...(state.sunk ?? []), `fence:${i}`];
    out.push({ kind: 'sink', what: 'fence', i, x: mx, y: my });
  });
  return out;
};

/**
 * Start a turn: everyone's push, then the things that act the moment you push:
 * tornadoes fling whoever they have landed on. Use this, not launch, for a real turn.
 */
export const beginTurn = (state: State, island: Terrain, moves: Move[]): SimEvent[] => {
  const level = liveTerrain(island, state);
  launch(state, moves);
  const events: SimEvent[] = [];
  if (!level.props) return events;
  const turn = state.turn ?? 0;
  const { bodies } = state;
  const within = (at: Spot, r: number) =>
    bodies.flatMap((b, who) => (b.alive && (b.x - at.x) * (b.x - at.x) + (b.y - at.y) * (b.y - at.y) < r * r ? [who] : []));
  level.props.forEach((p, prop) => {
    const spec = PROP_SPECS[p.kind];
    if (spec.fling) {
      const at = posAt(p, turn);
      for (const who of within(at, spec.fling.r)) {
        kick(bodies[who]!, at, spec.fling.kick, p);
        events.push({ kind: 'fling', prop, who });
      }
    }
  });
  return events;
};

/** Play one whole turn to rest. */
export const playTurn = (state: State, level: Level, turn: number, yours: Move): SimEvent[] => {
  const events: SimEvent[] = beginTurn(state, level, movesAt(level, state, turn, yours));
  while (isMoving(state)) events.push(...step(state, level));
  for (const b of state.bodies) {
    b.vx = 0;
    b.vy = 0;
  }
  events.push(...endTurn(state, level));
  return events;
};

export const outs = (state: State): number => state.bodies.slice(1).filter((b) => !b.alive).length;
export const youFell = (state: State): boolean => !state.bodies[0]!.alive;

/** `star`: the island's bonus goal was met on this run. */
export type RunResult = { score: number; outs: number; fell: boolean; turnsPlayed: number; complete: boolean; star?: boolean };

/** The bonus goals, in a few words each. */
export const STAR_GOALS: Record<StarGoal, string> = {
  spare: 'Clear it with a turn to spare',
  combo: 'Push two off with one push',
};

/**
 * Replay a run. A run is complete when every turn is played, or you fell (the run
 * stops there, and you keep the foes you had already pushed off),
 * or every foe is already out (nothing left to push).
 */
export const runLevel = (level: Level, moves: Move[]): RunResult => {
  const state = createState(level);
  let turnsPlayed = 0;
  let combo = false;
  for (let t = 0; t < level.turns && t < moves.length; t++) {
    const before = outs(state);
    playTurn(state, level, t, moves[t]!);
    turnsPlayed++;
    if (outs(state) - before >= 2) combo = true;
    if (youFell(state) || outs(state) === level.foes.length) break;
  }
  const fell = youFell(state);
  const o = outs(state);
  const complete = fell || o === level.foes.length || turnsPlayed === level.turns;
  const cleared = !fell && o === level.foes.length;
  const star = level.star === 'spare' ? cleared && turnsPlayed < level.turns : level.star === 'combo' ? combo && !fell : false;
  return { score: o, outs: o, fell, turnsPlayed, complete, ...(level.star ? { star } : {}) };
};

/** Which foes a run pushed off, by foe index (replayed the same way as runLevel). */
export const foesOff = (level: Level, moves: Move[]): number[] => {
  const state = createState(level);
  for (let t = 0; t < level.turns && t < moves.length; t++) {
    playTurn(state, level, t, moves[t]!);
    if (youFell(state) || outs(state) === level.foes.length) break;
  }
  return level.foes.map((_, i) => i).filter((i) => !state.bodies[i + 1]?.alive);
};

/**
 * The path a slime takes if no other slime gets in its way: straight, except that it
 * still bounces off boulders. Returns the corner points, from where it starts to where
 * it stops. This is what an arrow draws, using the same steps as the real simulation.
 */
export const lonePath = (terrain: Terrain, from: Spot, m: Move, turn = 0): Spot[] => {
  const path: Spot[] = [{ x: from.x, y: from.y }];
  if (m.p <= 0) return path;
  const s: State = { bodies: [{ x: from.x, y: from.y, vx: 0, vy: 0, alive: true }], ticks: 0 };
  launch(s, [m]);
  const b = s.bodies[0]!;
  const friction = frictionOf(terrain);
  const bonks: SimEvent[] = [];
  let tick = 0;
  while (isMoving(s)) {
    for (let k = 0; k < SUBSTEPS; k++) {
      b.x += b.vx / SUBSTEPS;
      b.y += b.vy / SUBSTEPS;
      bounceOffTerrain(b, 0, terrain, bonks, [], turn);
      if (bonks.length) {
        path.push({ x: b.x, y: b.y });
        bonks.length = 0;
      }
    }
    blow(b, terrain);
    const drag = terrain.props ? stir(b, terrain.props, turn) : 0;
    slowDown(b, drag < 0 ? 0 : drag > 0 ? friction + drag : friction);
    s.ticks++;
    // Things on the ground bend the path too.
    if (terrain.props && terrain.wind === undefined && ++tick % 4 === 0) path.push({ x: b.x, y: b.y });
    // In wind the path bends: a corner every few ticks draws the curve.
    if (terrain.wind !== undefined && ++tick % 4 === 0) path.push({ x: b.x, y: b.y });
  }
  path.push({ x: b.x, y: b.y });
  return path;
};

/** Where a slime would stop if no other slime got in the way. */
export const landing = (from: Spot, m: Move, terrain: Terrain = {}): Spot => {
  const path = lonePath(terrain, from, m);
  return path[path.length - 1]!;
};

/**
 * Where a lone slime making this move comes to rest, or null if the slide would take
 * it over open sky on the way (a hole, a notch in the coast). It takes the very same
 * steps as the real thing and checks the ground at each one, so a slide judged safe
 * here cannot fall when it is played.
 */
export const slideEnd = (level: Level, from: Spot, m: Move, gone?: number[], at?: State): Spot | null =>
  scout(level, from, m, gone, at)?.end ?? null;

/** A slide that comes this close to where a slime stands has run into it. */
const TOUCH = RADIUS * 2 - 1;

/**
 * `bumped`: it slid into something solid (a boulder, a bumper, a fence, a thing).
 * `reached`: it ran into the slime standing at `to` before anything else.
 */
type Scouted = { end: Spot; bumped: boolean; reached: boolean };

/** slideEnd, and what the slide met on its way. Once it has run into the slime at `to`, later bumps don't count. */
const scout = (island: Level, from: Spot, m: Move, gone?: number[], at?: State, to?: Spot): Scouted | null => {
  const level = liveTerrain(island, at);
  if (m.p <= 0) return { end: { x: from.x, y: from.y }, bumped: false, reached: false };
  let bumped = false;
  let reached = false;
  const s: State = { bodies: [{ x: from.x, y: from.y, vx: 0, vy: 0, alive: true }], ticks: 0 };
  launch(s, [m]);
  const b = s.bodies[0]!;
  const friction = frictionOf(level);
  const bonks: SimEvent[] = [];
  while (isMoving(s)) {
    for (let k = 0; k < SUBSTEPS; k++) {
      b.x += b.vx / SUBSTEPS;
      b.y += b.vy / SUBSTEPS;
      bounceOffTerrain(b, 0, level, bonks, at?.broken ? [...at.broken] : [], at?.turn ?? 0);
      if (!onLive(level.shape, gone, b.x, b.y) || doomed(level, b.x, b.y, at?.turn ?? 0, false)) return null;
      if (bonks.length) {
        if (!reached) bumped = true;
        bonks.length = 0;
      }
      else if (to && !reached && (b.x - to.x) * (b.x - to.x) + (b.y - to.y) * (b.y - to.y) < TOUCH * TOUCH) reached = true;
    }
    blow(b, level);
    const drag = level.props ? stir(b, level.props, at?.turn ?? 0) : 0;
    slowDown(b, drag < 0 ? 0 : drag > 0 ? friction + drag : friction);
    s.ticks++;
  }
  if (doomed(level, b.x, b.y, at?.turn ?? 0, true)) return null;
  return { end: { x: b.x, y: b.y }, bumped, reached };
};

/** How far each power carries a lone slime on open ground (index = power). */
export const reaches = (ice: boolean): number[] =>
  Array.from({ length: MAX_POWER + 1 }, (_, p) => landing({ x: 0, y: 0 }, { d: 0, p }, { ice }).x);

export const isValidMove = (m: unknown): m is Move =>
  typeof m === 'object' &&
  m !== null &&
  'd' in m &&
  'p' in m &&
  Number.isInteger(m.d) &&
  Number.isInteger(m.p) &&
  Number(m.d) >= 0 &&
  Number(m.d) < DIR.length &&
  Number(m.p) >= 0 &&
  Number(m.p) <= MAX_POWER;
