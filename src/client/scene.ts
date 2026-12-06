import { DIR } from '../shared/dirs';
import { BOARD_H, BOARD_W, BOOM_R, BUMPER_R, CELL, COLS, cellAt, doomed, groundMask, liveMask, liveTerrain, lonePath, posAt, RADIUS } from '../shared/sim';
import type { Level, Move, SimEvent, SinkWhat, Spot, State } from '../shared/sim';
import { UNDER, crackInk, makeIsland } from './island';
import { cloudSprites, drawAmbient, drawSky, makeBank, skyOf } from './sky';
import type { SkyTheme } from './sky';
import { sfx } from './sound';
import type { Bounce, Ghost } from './guide';
import { BOMB, INK, drawHand, drawRock, drawRows, drawSlime, rampFor } from './sprites';
import type { Ramp } from './sprites';
import { PROP_SPECS, THING_INFO } from '../shared/props';
import { fallPoints, hitOf, newPeaks, notePeaks } from '../shared/points';
import type { Hit } from '../shared/points';
import type { Prop, ThingKind } from '../shared/props';
import { badgeSpots, drawThingsGround, drawThingsOver, standingThings } from './things';
import { beginMarks, endMarks, mark } from './marks';
import type { FrameName } from './sprites';

/*
 * The pixel renderer. The canvas covers the whole screen at one art pixel per
 * `scale` CSS pixels (nearest-neighbour), and the DOM UI is laid out on the same
 * pixel grid, so the island, the sky and the buttons are one picture.
 *
 * Layers, back to front: sky (picked by the island's look, see `skyOf`), drifting
 * clouds, the sky's ambient effect, back cloud banks, slimes falling
 * behind the island, the island, trails, shadows, arrows, slimes, effects, slimes
 * falling in front, the front cloud bank.
 */

export type Layout = {
  /** View size in art pixels. */
  w: number;
  h: number;
  /** Top of the board in art pixels. */
  boardY: number;
  /** Where the cloud tops sit: slimes fall to here. */
  horizon: number;
  /** Left edge of the board in art pixels. Centred when left out. */
  boardX?: number;
};

/** Art-pixel height of the island including the rock under it. */
export const ISLAND_H = BOARD_H + UNDER;

type Ctx = CanvasRenderingContext2D;

/** How many frames a moving thing takes to glide to its next spot. */
const GLIDE_FRAMES = 40;

const offscreen = (w: number, h: number): [HTMLCanvasElement, Ctx] => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.imageSmoothingEnabled = false;
  return [c, ctx];
};

const px = (ctx: Ctx, x: number, y: number, color: string, w = 1, h = 1) => {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
};

// ---- 3x5 pixel font for popups on the board ----
const GLYPHS: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '+': '000010111010000',
  O: '111101101101111', P: '111101111100100', S: '111100111001111', ' ': '000000000000000',
  // The rest of the alphabet and the marks a username can hold, for name tags.
  '7': '111001010010010', '8': '111101111101111', '9': '111101111001111',
  A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110',
  E: '111100110100111', F: '111100110100100', G: '011100101101011', H: '101101111101101',
  I: '111010010010111', J: '001001001101010', K: '101101110101101', L: '100100100100111',
  M: '101111111101101', N: '110101101101101', Q: '010101101110011', R: '110101110101101',
  T: '111010010010010', U: '101101101101111', V: '101101101101010', W: '101101111111101',
  X: '101101010101101', Y: '101101010010010', Z: '111001010100111',
  ':': '000010000010000', ',': '000000000010100', _: '000000000000111', '-': '000000111000000', '/': '001001010100100', '!': '010010010000010', '.': '000000000000010',
};

/** `size`: each pixel of a letter drawn as a size x size block (the outline stays one pixel). */
const drawText = (ctx: Ctx, text: string, x: number, y: number, color: string, outline: string, size = 1) => {
  const glyphs = [...text.toUpperCase()].map((ch) => GLYPHS[ch] ?? GLYPHS[' ']!);
  const paint = (dx: number, dy: number, c: string) => {
    glyphs.forEach((g, i) => {
      for (let b = 0; b < 15; b++) if (g[b] === '1') px(ctx, x + (i * 4 + (b % 3)) * size + dx, y + Math.floor(b / 3) * size + dy, c, size, size);
    });
  };
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]] as const) paint(dx, dy, outline);
  paint(0, 0, color);
};
const textWidth = (text: string, size = 1) => (text.length * 4 - 1) * size;

/** Where a name tag sits by its thing. */
type Side = 'over' | 'under' | 'left' | 'right';
/** A tag's few words on one line, or broken in two near the middle when they run long. */
const wrapTag = (tag: string): string[] => {
  if (tag.length <= 14) return [tag];
  const gaps = [...tag].flatMap((ch, i) => (ch === ' ' ? [i] : []));
  if (!gaps.length) return [tag];
  const cut = gaps.reduce((best, g) => (Math.abs(g - tag.length / 2) < Math.abs(best - tag.length / 2) ? g : best));
  return [tag.slice(0, cut), tag.slice(cut + 1)];
};
/** The small triangle from a tag towards its thing: cream with a dark edge like the tag's words, so it shows on any sky. */
const drawPointer = (ctx: Ctx, x: number, y: number, side: Side) => {
  const paint = (ox: number, oy: number, color: string) => {
    for (let r = 0; r < 3; r++) {
      if (side === 'over') px(ctx, x - 2 + r + ox, y + r + oy, color, 5 - r * 2, 1);
      else if (side === 'under') px(ctx, x - 2 + r + ox, y - r + oy, color, 5 - r * 2, 1);
      else if (side === 'right') px(ctx, x - r + ox, y - 2 + r + oy, color, 1, 5 - r * 2);
      else px(ctx, x + r + ox, y - 2 + r + oy, color, 1, 5 - r * 2);
    }
  };
  for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) paint(ox, oy, INK);
  paint(0, 0, '#fff3e3');
};
/**
 * Things drawn well above their spot on the ground: the UFO and the storm cloud hang over
 * it, a tornado stands tall, and a dragon or a trapdoor floats a "!" there. Their name
 * tags sit higher, clear of them.
 */
const reachesUp = (kind: Prop['kind']) => kind === 'ufo' || kind === 'cloud' || kind === 'tornado' || PROP_SPECS[kind].doom?.when === 'odd';
type Box = { x: number; y: number; w: number; h: number };
/** A name tag as placed: its lines and where, and by a thing which way its pointer goes and from where. */
type TagSpot = Box & { lines: string[]; side?: Side; ax: number; ay: number };
/** A player's name as placed by their slime. */
type NameSpot = { text: string; x: number; y: number };
/**
 * Something a label should not cover, and how much it matters; `thing` and `slime` say
 * whose it is. `hard`: a player's name is left out sooner than put over it.
 */
type Keep = { box: Box; weight: number; thing?: number; slime?: number; hard?: boolean };
/** How many pixels two boxes share. */
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

// "z Z" over a foe that is sitting this turn out: w white, k its shadow.
const SNOOZE = [
  ['www.', '.wk.', 'wwwk', '.kkk'],
  ['wwww.', '..wwk', '.wwk.', 'wwwwk', '.kkkk'],
];
const SNOOZE_COLORS = { w: '#fff3e3', k: INK };

// Impact bursts, small then large (hand-drawn): w white, y gold.
const BURST = [
  ['..w..', '.wyw.', 'wywyw', '.wyw.', '..w..'],
  ['....w....', '.w..w..w.', '..w.y.w..', '...yyy...', 'wwyy.yyww', '...yyy...', '..w.y.w..', '.w..w..w.', '....w....'],
  ['w...w...w', '.........', '....w....', '.........', 'w.w...w.w', '.........', '....w....', '.........', 'w...w...w'],
];
const BURST_COLORS = { w: '#ffffff', y: '#ffd23f' };

// ---- arrows ----
// Drawn as vector shapes on a small canvas, then snapped to hard pixels, so every
// angle gets a clean line instead of a hand-rolled staircase.
const PAD = 16;

const snap = (ctx: Ctx, w: number, h: number) => {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) d[i] = d[i]! > 100 ? 255 : 0;
  ctx.putImageData(img, 0, 0);
};

/** An arrow along a path: straight, or bent at each bounce off a boulder. */
type ArrowSpec = { points: Spot[]; d: number; mine: boolean };

const span = (a: Spot, b: Spot) => Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2);

/** The first part of a path, t of the way along it (0..1). */
const partOf = (points: Spot[], t: number): Spot[] => {
  if (t >= 1 || points.length < 2) return points;
  let left = points.slice(1).reduce((sum, p, i) => sum + span(points[i]!, p), 0) * Math.max(0, t);
  const out: Spot[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = span(a, b);
    if (len >= left) {
      const k = len > 0 ? left / len : 0;
      out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
      return out;
    }
    out.push(b);
    left -= len;
  }
  return out;
};

const traceArrow = (ctx: Ctx, a: ArrowSpec, grow: number, frame: number) => {
  const pts = a.points;
  const n = pts.length;
  if (n < 2) return;
  const total = pts.slice(1).reduce((sum, p, i) => sum + span(pts[i]!, p), 0);
  const unit = (p: Spot, q: Spot): readonly [number, number] => {
    const len = span(p, q);
    return len > 0.01 ? [(q.x - p.x) / len, (q.y - p.y) / len] : DIR[a.d]!;
  };
  const [fx, fy] = unit(pts[0]!, pts[1]!);
  const [ux, uy] = unit(pts[n - 2]!, pts[n - 1]!);
  const lead = Math.min(RADIUS + 3, span(pts[0]!, pts[1]!));
  const sx = pts[0]!.x + fx * lead + PAD;
  const sy = pts[0]!.y + fy * lead + PAD;
  const tipX = pts[n - 1]!.x + ux * 2 + PAD;
  const tipY = pts[n - 1]!.y + uy * 2 + PAD;
  const head = 7;
  const half = 4;
  const bx = tipX - ux * head;
  const by = tipY - uy * head;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  // Shaft.
  if (total + 2 - head - lead > 1) {
    ctx.lineWidth = 2 + grow * 2;
    ctx.setLineDash(a.mine ? [5, 3] : []);
    ctx.lineDashOffset = a.mine ? -(Math.floor(frame / 4) % 8) : 0;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    for (let i = 1; i < n - 1; i++) ctx.lineTo(pts[i]!.x + PAD, pts[i]!.y + PAD);
    ctx.lineTo(bx + ux, by + uy);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Head.
  if (total + 2 - lead < 3) return;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(bx - uy * half, by + ux * half);
  ctx.lineTo(bx + uy * half, by - ux * half);
  ctx.closePath();
  ctx.fill();
  if (grow) {
    ctx.lineWidth = grow * 2;
    ctx.stroke();
  }
};

// ---- effects ----
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; g: number };
/** `hit`: a knock-off's points, drawn bigger and brighter the harder it went. */
type Popup = { x: number; y: number; text: string; t: number; color: string; hit?: Hit };
/** How each kind of knock-off shows: its popup's colour and size, how hard the screen shakes, how big the splash below. */
const HIT_LOOK: Record<Hit, { color: string; size: number; shake: number; puff: number }> = {
  soft: { color: '#d9cfc4', size: 1, shake: 1, puff: 8 },
  solid: { color: '#ffd23f', size: 1, shake: 2, puff: 12 },
  slam: { color: '#ffd23f', size: 2, shake: 4, puff: 22 },
};
type Faller = {
  who: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
  behind: boolean;
  /** Fell into a hole in the island, not off its coast. */
  hole: boolean;
  /** Taken by a deadly thing or the tide, in the middle of the island: plays its own little scene. */
  ko: Knockout | null;
  /** How hard it went off, for the size of its splash in the clouds. */
  hit?: Hit;
};

/** The deadly things, each with its own knockout. */
const KO_KINDS = ['lava', 'blackhole', 'trapdoor', 'dragon', 'ufo', 'cloud'] as const;
type KoKind = (typeof KO_KINDS)[number];
const isKoKind = (k: string): k is KoKind => KO_KINDS.some((q) => q === k);

/**
 * What took a slime out, and where: the thing's spot as it was then (for a lava crack,
 * the spot on the crack nearest the slime), or the slime's own for the tide.
 */
/** How much worse than anything else it is for a first-meeting tag to cover a slime, the hand's way or a "!" sign. */
const HARD = 400;

export type Knockout = { cause: KoKind | 'tide'; at: Spot };

/**
 * What knocked a slime out where it fell, by the same rule the sim uses (`doomed`):
 * a deadly thing, then the tide, else nothing (it went off the edge or down a hole).
 * During a slide the sim checks this turn; when everything has stopped (the fall has
 * no speed) the turn has already been counted, so things that take you at rest were
 * checked on the turn before, and the rest on the new one.
 */
export const causeOf = (level: Level, state: State, x: number, y: number, vx: number, vy: number): Knockout | null => {
  const turn = state.turn ?? 0;
  const still = vx === 0 && vy === 0;
  const checks: [number, boolean][] = still ? [[turn - 1, true], [turn, false]] : [[turn, false]];
  for (const p of level.props ?? []) {
    const kind = p.kind;
    if (!isKoKind(kind)) continue;
    for (const [t, resting] of checks) {
      if (t < 0 || !doomed({ props: [p] }, x, y, t, resting)) continue;
      if (kind !== 'lava') return { cause: kind, at: posAt(p, t) };
      // A crack is a line: the spot on it nearest the slime, where it goes in.
      const [ux, uy] = DIR[(((p.d ?? 0) % DIR.length) + DIR.length) % DIR.length] ?? [1, 0];
      const bar = PROP_SPECS.lava.doom?.bar ?? 0;
      const u = Math.max(-bar, Math.min(bar, (x - p.x) * ux + (y - p.y) * uy));
      return { cause: kind, at: { x: p.x + ux * u, y: p.y + uy * u } };
    }
  }
  // At rest on ground that is gone: the tide took it (cracked grass never drops from under a slime standing on it).
  if (level.tide && still && (state.gone ?? []).includes(cellAt(x, y))) return { cause: 'tide', at: { x, y } };
  return null;
};

/** How long each knockout plays, in frames at 60 a second. */
const KO_FRAMES: Record<Knockout['cause'], number> = { lava: 44, blackhole: 40, trapdoor: 38, dragon: 44, ufo: 46, cloud: 44, tide: 44 };
/** A slime burnt black (lava, fire, lightning). */
const CHAR: Ramp = { o: '#0c0810', d: '#1f1820', b: '#352a30', l: '#54454a', w: '#7d6a66', cheek: '#352a30', name: 'Char' };
/** A slime lit up white for a frame or two. */
const LIT: Ramp = { o: '#ffd23f', d: '#fff3a8', b: '#ffffff', l: '#ffffff', w: '#ffffff', cheek: '#fff3a8', name: 'Lit' };
// Cracked grass: two crack patterns for one cell, alternated so the field doesn't repeat.
// o dark crack, l the lit edge beside it.
const CRACK_A = ['........', '..o.....', '..lo....', '...lo.o.', '....oo..', '...o....', '..o.....', '........'];
const CRACK_B = ['........', '.....o..', '....ol..', '.o.ol...', '..oo....', '....o...', '.....o..', '........'];

/** Frames a slime takes to drop out of sight down a hole. */
const HOLE_FRAMES = 46;
type Burst = { x: number; y: number; t: number; big: boolean };
type TrailDot = { x: number; y: number; who: number; age: number };

export type DrawInput = {
  /** Positions to draw (the play loop passes positions eased between sim ticks). */
  state: State;
  /** Moves to preview as arrows (you first), or null while things slide. */
  arrows: Move[] | null;
  /** 0..1: how far the arrows have grown out since they appeared. */
  arrowT?: number;
  /**
   * The foes' moves on the turns after this one (one list per turn, you first). Drawn
   * as dotted trails carrying on from where each foe lands, so the whole plan shows.
   */
  future?: Move[][] | null;
  /** Which turn the arrows are for, counting from 1 (labels the trails). */
  turnNo?: number;
  /** Prototype aid: your arrow stops at the first slime you hit and shows where it goes. */
  bounce?: Bounce | null;
  /** Things the player is meeting for the first time: their name tags float by them. */
  intro?: ThingKind[] | null;
  /** How far down the board (in board pixels) the screen's own labels reach: name tags, players' names and "!" signs keep below it. */
  introTop?: number;
  /** Where (in board pixels) the controls under the board start: name tags keep above it. */
  introBottom?: number;
  /** The first-turn preview is playing: slimes are drawn see-through, so it reads as not real. */
  preview?: boolean;
  /** The first-turn preview: where everyone is in the rehearsal (marks who has fallen). */
  ghosts?: Ghost[] | null;
  /** True in the beat before launch: everyone about to move crouches. */
  windup?: boolean;
  /** How fast effects play, to match the playback speed: 1 is normal, 2 is twice as fast. */
  rate?: number;
  /** Show the pointing hand with its fingertip here (board coordinates). */
  hand?: Spot | null;
  /**
   * While the hand is showing a first-time player the drag: its whole way, from your slime
   * to where it stops. Name tags keep clear of all of it, so the hand never passes over
   * their words and they need not move while it plays.
   */
  handPath?: [Spot, Spot] | null;
  /** Ring this slime as the one being aimed (the island editor). Yours is ringed by default. */
  ring?: number;
  /** Show the players' names over the slimes they stand for (before the first push). */
  tags?: boolean;
  frame: number;
};

/** A username as a short tag that fits over a slime. */
const TAG_CHARS = 11;
const tagOf = (name: string) => `U/${name.length > TAG_CHARS ? `${name.slice(0, TAG_CHARS - 1)}.` : name}`;

export class Scene {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: Ctx;
  private layout: Layout;
  private sky: HTMLCanvasElement;
  private theme: SkyTheme;
  private island: HTMLCanvasElement;
  private mask: Uint8Array;
  private level: Level;
  private clouds: { img: HTMLCanvasElement; x: number; fy: number; speed: number }[] = [];
  private banks: { img: HTMLCanvasElement; rise: number; speed: number }[] = [];
  private readonly arrowInk: [HTMLCanvasElement, Ctx];
  private readonly arrowFill: [HTMLCanvasElement, Ctx];
  private particles: Particle[] = [];
  private popups: Popup[] = [];
  /** This turn's hits, for the points (see shared/points.ts). */
  private peaks = newPeaks();
  /** The players some foes stand for, by foe index (from the island's names). */
  private names: (string | null)[] = [];
  private fallers: Faller[] = [];
  private scrap = Object.assign(document.createElement('canvas'), { width: 24, height: 24 });
  private bursts: Burst[] = [];
  private trail: TrailDot[] = [];
  private lastDot: ({ x: number; y: number } | undefined)[] = [];
  private squash: number[] = [];
  private shake = 0;
  /** Cracked cells that have fallen away, as drawn. */
  private gone: number[] = [];
  /** Frames left on each bumper's flash after a hit. */
  private flash: number[] = [];
  /** The other slimes' push arrows, whole, as last drawn: name tags keep off them. */
  private shafts: Spot[][] = [];
  /** Where the first-meeting name tags sit, kept for as long as the island looks the same. */
  private tagSpots: { key: string; level: Level; spots: TagSpot[] } | null = null;
  private nameSpots: { key: string; level: Level; spots: NameSpot[] } | null = null;
  // Effects run on their own clock so they can follow the playback speed.
  private clock = 0;
  /** Moving things glide to their new spots over a few frames after a turn ends. */
  private draws = 0;
  private shownTurn = 0;
  private turnAt = -1e9;
  private steps = 0;
  /** What has sunk with the ground, as last seen: the island is drawn without it. */
  private sunkNow: string[] | undefined;
  private liveFor: string[] | undefined | null = null;
  private liveLevel: Level | null = null;
  /** Things going under right now, and how far along (frames). */
  private sinkers: { what: SinkWhat; i: number; x: number; y: number; t: number }[] = [];

  /** The island as it stands: without what has sunk (see liveTerrain). */
  private get live(): Level {
    if (this.liveFor !== this.sunkNow || !this.liveLevel) {
      this.liveLevel = liveTerrain(this.level, this.sunkNow ? { sunk: this.sunkNow } : undefined);
      this.liveFor = this.sunkNow;
    }
    return this.liveLevel;
  }

  constructor(canvas: HTMLCanvasElement, level: Level, layout: Layout) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
    this.layout = layout;
    this.level = level;
    this.mask = groundMask(level.shape);
    this.island = makeIsland(level.shape, !!level.ice, [], !!level.jelly, level.look);
    this.sky = canvas; // replaced in resize()
    this.theme = skyOf(level);
    this.makeWeather();
    this.arrowInk = offscreen(BOARD_W + PAD * 2, BOARD_H + PAD * 2);
    this.arrowFill = offscreen(BOARD_W + PAD * 2, BOARD_H + PAD * 2);
    this.resize(layout);
  }

  /** Left edge of the board in art pixels. */
  get boardX() {
    return this.layout.boardX ?? Math.floor((this.layout.w - BOARD_W) / 2);
  }

  resize(layout: Layout) {
    this.layout = layout;
    this.canvas.width = layout.w;
    this.canvas.height = layout.h;
    this.ctx.imageSmoothingEnabled = false;
    this.paintSky();
  }

  /** The still part of the sky, drawn once per size and look. */
  private paintSky() {
    const { w, h, horizon } = this.layout;
    const [sky, skyCtx] = offscreen(w, h);
    drawSky(skyCtx, w, h, horizon, true, this.theme);
    this.sky = sky;
  }

  /** The cloud banks and drifting clouds, in the colours of this island's sky. */
  private makeWeather() {
    const t = this.theme;
    this.banks = [
      { img: makeBank(256, 60, 11, t.back), rise: 30, speed: 0.06 },
      { img: makeBank(256, 60, 22, t.mid), rise: 18, speed: 0.11 },
      { img: makeBank(256, 60, 33, t.front), rise: 6, speed: 0.2 },
    ];
    const sprites = cloudSprites(t.drift);
    const old = this.clouds;
    this.clouds = [
      { img: sprites[0]!, x: old[0]?.x ?? 6, fy: 0.1, speed: 0.04 },
      { img: sprites[1]!, x: old[1]?.x ?? 128, fy: 0.25, speed: 0.03 },
      { img: sprites[3]!, x: old[2]?.x ?? 60, fy: 0.55, speed: 0.05 },
      { img: sprites[2]!, x: old[3]?.x ?? 168, fy: 0.68, speed: 0.035 },
    ];
  }

  /** Show a different island (the editor redraws as it is painted). */
  setLevel(level: Level) {
    const redraw = level.shape !== this.level.shape || !!level.ice !== !!this.level.ice || !!level.jelly !== !!this.level.jelly || level.look !== this.level.look;
    this.level = level;
    this.liveFor = null;
    if (!redraw) return;
    this.mask = groundMask(level.shape);
    this.island = makeIsland(level.shape, !!level.ice, [], !!level.jelly, level.look);
    const theme = skyOf(level);
    if (theme === this.theme) return;
    this.theme = theme;
    this.makeWeather();
    this.paintSky();
  }

  /** Cracked cells that have fallen away: redraws the island with those holes. */
  setGone(gone: number[] | undefined) {
    const next = gone ?? [];
    if (next.length === this.gone.length) return;
    this.gone = [...next];
    this.island = makeIsland(this.level.shape, !!this.level.ice, this.gone, !!this.level.jelly, this.level.look);
    this.mask = this.gone.length ? liveMask(this.level.shape, this.gone) : groundMask(this.level.shape);
  }

  /** Clear everything left over from the last turn or run. */
  reset() {
    this.sinkers = [];
    this.particles = [];
    this.popups = [];
    this.fallers = [];
    this.bursts = [];
    this.trail = [];
    this.lastDot = [];
    this.squash = [];
    this.shake = 0;
  }

  /** Board coordinates of a point on the page (for aiming by touch). */
  toBoard(clientX: number, clientY: number) {
    const r = this.canvas.getBoundingClientRect();
    return {
      x: ((clientX - r.left) / r.width) * this.layout.w - this.boardX,
      y: ((clientY - r.top) / r.height) * this.layout.h - this.layout.boardY,
    };
  }

  /** Everyone pushes off: puffs of grass, and last turn's trails are wiped. */
  launched(state: State, moves: Move[]) {
    this.peaks = newPeaks();
    this.trail = [];
    this.lastDot = [];
    state.bodies.forEach((b, i) => {
      const m = moves[i];
      if (!b.alive || !m || m.p <= 0) return;
      const [ux] = DIR[m.d]!;
      this.squash[i] = -0.6;
      for (let k = 0; k < 5; k++)
        this.particles.push({
          x: b.x - ux * 6 + (Math.random() - 0.5) * 5,
          y: b.y + 4,
          vx: -ux * (0.3 + Math.random() * 0.4) + (Math.random() - 0.5) * 0.4,
          vy: -0.5 - Math.random() * 0.4,
          life: 24,
          max: 24,
          color: k % 2 ? '#c0f284' : '#8ee060',
          g: 0.05,
        });
    });
  }

  /** Call once per simulation tick: leaves a dotted trail behind whoever is moving. */
  tick(state: State) {
    notePeaks(this.peaks, [], state);
    state.bodies.forEach((b, who) => {
      if (!b.alive || (b.vx === 0 && b.vy === 0)) return;
      const last = this.lastDot[who];
      if (last && (last.x - b.x) ** 2 + (last.y - b.y) ** 2 < 25) return;
      this.lastDot[who] = { x: b.x, y: b.y };
      this.trail.push({ x: b.x, y: b.y + 5, who, age: 0 });
    });
  }

  events(events: SimEvent[], state: State) {
    this.sunkNow = state.sunk;
    // Who has been hit this turn and how hard, for what each knock-off is worth.
    notePeaks(this.peaks, events, state);
    for (const e of events) {
      if (e.kind === 'hit') {
        const f = Math.min(1, e.force / 2.5);
        this.squash[e.a] = 0.4 + f * 0.6;
        this.squash[e.b] = 0.4 + f * 0.6;
        if (e.force > 1.2) this.shake = Math.max(this.shake, Math.round(1 + f));
        this.bursts.push({ x: e.x, y: e.y, t: 0, big: e.force > 1 });
        const n = 3 + Math.round(f * 4);
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2 + Math.random();
          const sp = 0.5 + Math.random() * 0.8 * (0.5 + f);
          this.particles.push({ x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 16, max: 16, color: k % 2 ? '#ffffff' : '#ffd23f', g: 0 });
        }
      } else if (e.kind === 'bonk' && e.bumper) {
        // Off a bumper: it lights up and throws gold sparks.
        this.squash[e.who] = 0.7;
        const bumpers = this.live.bumpers ?? [];
        let near = 0;
        bumpers.forEach((k, i) => {
          const best = bumpers[near]!;
          if ((k.x - e.x) ** 2 + (k.y - e.y) ** 2 < (best.x - e.x) ** 2 + (best.y - e.y) ** 2) near = i;
        });
        this.flash[near] = 10;
        this.bursts.push({ x: e.x, y: e.y, t: 0, big: true });
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          this.particles.push({ x: e.x, y: e.y, vx: Math.cos(a) * 1.2, vy: Math.sin(a) * 1.2, life: 14, max: 14, color: k % 2 ? '#ffd23f' : '#ffffff', g: 0 });
        }
      } else if (e.kind === 'boom') {
        // A bomb goes off: a big flash, smoke and sparks, and the screen jumps.
        this.shake = Math.max(this.shake, 5);
        this.bursts.push({ x: e.x, y: e.y, t: 0, big: true });
        for (let k = 0; k < 22; k++) {
          const a = (k / 22) * Math.PI * 2 + Math.random() * 0.3;
          const sp = 0.8 + Math.random() * 1.6;
          const color = k % 3 === 0 ? '#ffffff' : k % 3 === 1 ? '#ffd23f' : '#ff7a3a';
          this.particles.push({ x: e.x, y: e.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 22, max: 22, color, g: 0 });
        }
        for (let k = 0; k < 8; k++)
          this.particles.push({ x: e.x + (Math.random() - 0.5) * 8, y: e.y, vx: (Math.random() - 0.5) * 0.6, vy: -0.4 - Math.random() * 0.5, life: 40, max: 40, color: k % 2 ? '#6b5d8a' : '#4a4066', g: -0.005 });
        this.popups.push({ x: e.x, y: e.y - 18, text: 'BOOM', t: 0, color: '#ff7a3a' });
      } else if (e.kind === 'sink') {
        // The ground went from under it: a splash, and it slips under the water.
        this.sinkers.push({ what: e.what, i: e.i, x: e.x, y: e.y, t: 0 });
        for (let k = 0; k < 10; k++) {
          const a = Math.PI + (k / 9) * Math.PI;
          this.particles.push({ x: e.x + Math.cos(a) * 4, y: e.y + 2, vx: Math.cos(a) * 0.7, vy: -0.6 - Math.random() * 0.9, life: 26, max: 26, color: k % 3 === 0 ? '#ffffff' : k % 3 === 1 ? '#bfe6ff' : '#7cc4f0', g: 0.07 });
        }
        this.shake = Math.max(this.shake, 1);
      } else if (e.kind === 'crumble') {
        // Cracked grass breaks up and drops away.
        for (const c of e.cells) {
          const cx = (c % COLS) * CELL + CELL / 2;
          const cy = Math.floor(c / COLS) * CELL + CELL / 2;
          for (let k = 0; k < 5; k++)
            this.particles.push({
              x: cx + (Math.random() - 0.5) * CELL,
              y: cy + (Math.random() - 0.5) * CELL,
              vx: (Math.random() - 0.5) * 0.5,
              vy: Math.random() * 0.4,
              life: 30,
              max: 30,
              color: k % 3 === 0 ? '#5a3a28' : k % 3 === 1 ? '#7a4f35' : '#4f9a3a',
              g: 0.08,
            });
        }
        this.shake = Math.max(this.shake, 1);
      } else if (e.kind === 'bonk') {
        // Off a boulder or a fence: a small burst and a few chips.
        this.squash[e.who] = 0.5;
        this.bursts.push({ x: e.x, y: e.y, t: 0, big: false });
        for (let k = 0; k < 4; k++)
          this.particles.push({
            x: e.x,
            y: e.y,
            vx: (Math.random() - 0.5) * 1.6,
            vy: -0.4 - Math.random() * 0.8,
            life: 16,
            max: 16,
            color: k % 2 ? '#c9bcb8' : '#998890',
            g: 0.08,
          });
      } else if (e.kind === 'fling') {
        this.thingFx(e, state);
      } else if (e.kind === 'fall') {
        const ko = causeOf(this.live, state, e.x, e.y, e.vx, e.vy);
        if (ko) {
          // Taken by a thing or the tide where it stands: its own little scene, no fall.
          this.fallers.push({ who: e.who, x: e.x, y: e.y, vx: 0, vy: 0, t: 0, behind: false, hole: false, ko });
          this.koStart(ko, e.x, e.y);
        } else {
          const hole = this.groundBelow(e.x, e.y) && this.groundAbove(e.x, e.y);
          // Off the far coast a slime drops behind the island. Down a hole it is drawn over
          // the opening, carrying on the way it was going, so it is seen going in.
          const behind = !hole && this.groundBelow(e.x, e.y);
          this.fallers.push({
            who: e.who,
            x: e.x,
            y: e.y,
            vx: e.vx * 0.5,
            vy: hole ? e.vy * 0.5 : Math.min(e.vy * 0.5, 0) - 0.6,
            t: 0,
            behind,
            hole,
            ko: null,
            ...(e.who > 0 ? { hit: hitOf(fallPoints(this.peaks, e)) } : {}),
          });
        }
        if (e.who === 0) {
          this.popups.push({ x: e.x, y: e.y - 16, text: 'OOPS', t: 0, color: '#ffffff' });
          this.shake = Math.max(this.shake, 2);
        } else {
          // What it was worth, as big as the hit: a slime that slid off gets a small grey
          // number, one sent flying a big gold one, a starburst and a harder shake.
          const points = fallPoints(this.peaks, e);
          const hit = hitOf(points);
          const look = HIT_LOOK[hit];
          this.popups.push({ x: e.x, y: e.y - 16, text: `+${points}`, t: 0, color: look.color, hit });
          this.shake = Math.max(this.shake, look.shake);
          if (hit === 'slam') {
            // Said in words too, so the rule teaches itself: the hardest hits score most.
            this.popups.push({ x: e.x, y: e.y - 33, text: 'SLAM!', t: 0, color: '#ffffff' });
            this.bursts.push({ x: e.x, y: e.y, t: 0, big: true });
            for (let k = 0; k < 10; k++) {
              const a = (k / 10) * Math.PI * 2;
              this.particles.push({ x: e.x, y: e.y, vx: Math.cos(a) * 1.6, vy: Math.sin(a) * 1.6, life: 18, max: 18, color: k % 2 ? '#ffffff' : '#ffd23f', g: 0 });
            }
            sfx.bump(3);
          }
        }
        // A player's slime: their name goes up with it, above its points.
        const name = e.who > 0 ? this.names[e.who - 1] : null;
        const nameUp = e.who > 0 && hitOf(fallPoints(this.peaks, e)) === 'slam' ? 40 : 24;
        if (name) this.popups.push({ x: e.x, y: e.y - nameUp, text: `${tagOf(name)} OFF!`, t: 0, color: '#fff3e3' });
      }
    }
  }

  /** Is there grass further down this column? Then a slime falling here drops behind it. */
  private groundBelow(x: number, y: number) {
    const c = Math.round(x);
    if (c < 0 || c >= BOARD_W) return false;
    for (let r = Math.max(0, Math.round(y) + 1); r < BOARD_H; r++) if (this.mask[r * BOARD_W + c]) return true;
    return false;
  }

  private groundAbove(x: number, y: number) {
    const c = Math.round(x);
    if (c < 0 || c >= BOARD_W) return false;
    for (let r = Math.min(BOARD_H - 1, Math.round(y) - 1); r >= 0; r--) if (this.mask[r * BOARD_W + c]) return true;
    return false;
  }

  /** True while falls or popups are still playing out. */
  busy() {
    return this.fallers.length > 0 || this.popups.length > 0 || this.sinkers.length > 0;
  }

  /** One 60-per-second step of every effect: falls, sparks, popups, bursts, trails. */
  private advance() {
    this.steps++;
    if (this.steps % 3 === 0 && this.shake > 0) this.shake--;
    for (let i = 0; i < this.squash.length; i++) {
      const sq = this.squash[i] ?? 0;
      this.squash[i] = Math.abs(sq) < 0.05 ? 0 : sq * 0.9;
    }
    const floor = this.layout.horizon - this.layout.boardY + 4;
    this.fallers = this.fallers.filter((f) => {
      f.t++;
      if (f.ko) return this.koStep(f, f.ko);
      if (f.hole) {
        // Down a hole: seen from above it drops straight away from you, so it drifts a
        // little further in and shrinks until it is gone, then lands in the clouds below.
        f.x += f.vx;
        f.y += f.vy + 0.1;
        f.vx *= 0.88;
        f.vy *= 0.88;
        if (f.t < HOLE_FRAMES) return true;
      } else {
        f.x += f.vx;
        f.vx *= 0.97;
        f.vy += 0.07;
        f.y += f.vy;
        if (f.y < floor) return true;
      }
      // Into the clouds with a puff.
      sfx.poof();
      for (let k = 0; k < (f.hit ? HIT_LOOK[f.hit].puff : 12); k++)
        this.particles.push({
          x: f.x + (Math.random() - 0.5) * 12,
          y: floor,
          vx: (Math.random() - 0.5) * 1.4,
          vy: -0.6 - Math.random() * 1.1,
          life: 34,
          max: 34,
          color: k % 3 ? this.theme.front.hi : this.theme.front.base,
          g: 0.04,
        });
      return false;
    });
    this.particles = this.particles.filter((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += p.g;
      return --p.life > 0;
    });
    this.popups = this.popups.filter((p) => ++p.t <= 80);
    this.bursts = this.bursts.filter((b) => ++b.t <= (b.big ? 13 : 8));
    this.trail = this.trail.filter((d) => ++d.age <= 260);
  }

  draw(input: DrawInput) {
    const { ctx, layout } = this;
    beginMarks();
    const { state, frame } = input;
    this.sunkNow = state.sunk;
    const { w, h, horizon } = layout;
    // Effects keep pace with the chosen playback speed: more steps a frame when
    // fast, fewer when slow.
    this.clock += Math.min(6, input.rate ?? 1);
    while (this.clock >= 1) {
      this.advance();
      this.clock -= 1;
    }
    const shakeX = this.shake ? Math.round((Math.random() - 0.5) * 2 * this.shake) : 0;
    const shakeY = this.shake ? Math.round((Math.random() - 0.5) * 2 * this.shake) : 0;

    ctx.drawImage(this.sky, 0, 0);
    for (const c of this.clouds) {
      c.x += c.speed;
      if (c.x > w + 4) c.x = -c.img.width - 4;
      ctx.drawImage(c.img, Math.round(c.x), Math.round(horizon * c.fy));
    }
    drawAmbient(ctx, this.theme, frame, w, horizon);
    const bank = (i: number) => {
      const b = this.banks[i]!;
      const y = horizon - b.rise;
      const off = Math.floor(frame * b.speed) % b.img.width;
      for (let x = -off; x < w; x += b.img.width) ctx.drawImage(b.img, x, y);
      const below = y + b.img.height;
      if (below < h) px(ctx, 0, below, i === 2 ? this.theme.front.shade : i === 1 ? this.theme.mid.shade : this.theme.back.shade, w, h - below);
    };
    bank(0);
    bank(1);

    ctx.save();
    ctx.translate(this.boardX + shakeX, layout.boardY + shakeY);

    this.drawFallers(true, state.turn ?? 0);
    ctx.drawImage(this.island, 0, 0);
    this.drawCracks(input.state.trod);
    const turn = state.turn ?? 0;
    this.draws++;
    // Only going forward glides; a restart or undo puts things straight back.
    if (turn !== this.shownTurn) this.turnAt = turn > this.shownTurn ? this.draws : -1e9;
    this.shownTurn = turn;
    const g = Math.min(1, (this.draws - this.turnAt) / GLIDE_FRAMES);
    const glide = g * g * (3 - 2 * g);
    drawThingsGround(ctx, this.live, frame, turn, state.broken, state.gone, glide);
    this.drawSinkers(frame, turn, state.gone);
    this.drawTrail();

    const bodies = state.bodies;
    const rocks = this.live.rocks ?? [];
    const ice = !!this.level.ice;
    // Shadows, under slimes and boulders.
    ctx.fillStyle = ice ? 'rgba(43, 74, 122, 0.3)' : 'rgba(18, 56, 34, 0.4)';
    for (const b of bodies) {
      if (!b.alive) continue;
      const x = Math.round(b.x);
      const y = Math.round(b.y) + 6;
      ctx.fillRect(x - 6, y, 12, 1);
      ctx.fillRect(x - 7, y + 1, 14, 1);
      ctx.fillRect(x - 5, y + 2, 10, 1);
    }
    for (const k of rocks) {
      const x = Math.round(k.x);
      const y = Math.round(k.y) + (k.r >= 8 ? 7 : 5);
      ctx.fillRect(x - k.r, y, k.r * 2, 1);
      ctx.fillRect(x - k.r - 1, y + 1, k.r * 2 + 2, 1);
      ctx.fillRect(x - k.r + 1, y + 2, k.r * 2 - 2, 1);
    }
    this.drawFences();
    this.drawBumpers(frame);
    if (input.arrows) this.drawBlastRings(bodies, frame);
    // A gold ring on the ground that turns slowly: yours, or whoever is being aimed.
    const you = bodies[0]!;
    const ringed = bodies[input.ring ?? 0];
    if (ringed?.alive && input.arrows) {
      const r = 10 + (Math.floor(frame / 20) % 2);
      for (let i = 0; i < 40; i += 2) {
        const a = (i / 40) * Math.PI * 2 + frame * 0.01;
        px(ctx, ringed.x + Math.cos(a) * r, ringed.y + 5 + Math.sin(a) * r * 0.5, '#ffd23f');
      }
    }

    if (input.arrows && input.future && (input.arrowT ?? 1) >= 1) this.drawFuture(bodies, input.arrows, input.future, input.turnNo ?? 1, state.turn ?? 0);
    if (input.arrows) this.drawArrows(bodies, input.arrows, frame, input.arrowT ?? 1, input.bounce ?? null, state.turn ?? 0);
    else this.shafts = [];
    if (input.ghosts) this.drawGhosts(input.ghosts);

    // Slimes and boulders, back to front.
    const order = [
      ...bodies.map((b, i) => ({ b: b.alive ? b : null, i, y: b.y, rock: -1, thing: null })).filter((o) => o.b),
      ...rocks.map((k, j) => ({ b: null, i: 100 + j, y: k.y, rock: j, thing: null })),
      ...standingThings(this.live, state.broken, turn, glide).map((t, j) => ({ b: null, i: 200 + j, y: t.y, rock: -1, thing: t })),
    ].sort((p, q) => p.y - q.y || p.i - q.i);
    for (const o of order) {
      const { b, i, rock } = o;
      if (!b) {
        if (o.thing) {
          o.thing.draw(ctx, frame);
          continue;
        }
        const k = rocks[rock];
        if (k) drawRock(ctx, k.x, k.y, k.r, ice);
        continue;
      }
      const moving = b.vx !== 0 || b.vy !== 0;
      const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
      const sq = this.squash[i] ?? 0;
      const m = input.arrows?.[i];
      let pose: FrameName = 'idle';
      if (input.windup && m && m.p > 0) pose = 'squash';
      else if (sq > 0.3 || (moving && speed > 1.2)) pose = 'squash';
      else if (sq < -0.3) pose = 'tall';
      else if (!moving && this.level.jelly) pose = (['idle', 'low', 'squash', 'low', 'idle', 'tall'] as const)[Math.floor((frame + i * 13) / 7) % 6]!;
      else if (!moving && Math.floor((frame + i * 17) / 26) % 2 === 0) pose = 'low';
      let lx = 0;
      let ly = 0;
      if (moving) {
        lx = b.vx / speed;
        ly = b.vy / speed;
      } else if (m && m.p > 0) {
        lx = DIR[m.d]![0];
        ly = DIR[m.d]![1];
      } else if (i > 0 && you.alive) {
        const d = Math.sqrt((you.x - b.x) ** 2 + (you.y - b.y) ** 2) || 1;
        lx = (you.x - b.x) / d;
        ly = (you.y - b.y) / d;
      }
      // A foe with no move this turn is asleep: eyes shut, "z Z" drifting up.
      const kind = i > 0 ? this.level.foes[i - 1]?.kind : undefined;
      const asleep = !moving && i > 0 && (kind ? kind === 'sleeper' : !!input.arrows && !!m && m.p === 0);
      if (input.preview) ctx.globalAlpha = 0.55;
      const bomb = kind === 'bomb';
      drawSlime(ctx, b.x, b.y + 6, bomb ? BOMB : rampFor(i), {
        fuse: bomb && !b.spent,
        spark: Math.floor(frame / 5),
        frame: pose,
        lookX: asleep ? 0 : Math.abs(lx) > 0.4 ? Math.sign(lx) : 0,
        lookY: asleep ? 0 : ly > 0.5 ? 1 : 0,
        blink: asleep || (frame + i * 53) % 190 < 7,
        crown: i === 0,
        angry: kind === 'chaser',
        paper: kind === 'mirror',
        face: kind === 'dodger' ? 'scared' : 'calm',
      });
      ctx.globalAlpha = 1;
      if (asleep) {
        const t = (frame + i * 23) % 90;
        const x = Math.round(b.x) + 6;
        const y = Math.round(b.y) - 12;
        if (t > 10) drawRows(ctx, SNOOZE[0]!, x + Math.floor(t / 45), y - Math.floor(t / 30), SNOOZE_COLORS);
        if (t > 40) drawRows(ctx, SNOOZE[1]!, x + 5 + Math.floor(t / 45), y - 7 - Math.floor(t / 30), SNOOZE_COLORS);
      }
    }

    // Over the slimes: a sentry's laser sight on whoever it will shoot, while you aim.
    drawThingsOver(ctx, this.live, frame, state.turn ?? 0, bodies, !!input.arrows, input.introTop ?? 0);
    // While a new thing is being introduced the players' names step aside (they are
    // still listed at the top), so the island isn't buried in labels.
    if (input.tags && !input.intro?.length) this.drawTags(bodies, state.turn ?? 0, input.introTop ?? 0, input.handPath ?? null);
    if (input.intro?.length) this.drawIntro(input.intro, bodies, state.turn ?? 0, input.introTop ?? 0, input.introBottom ?? Infinity, frame, input.handPath ?? null);
    this.drawBursts();
    this.drawParticles();
    this.drawFallers(false, state.turn ?? 0);
    this.drawPopups();
    this.drawWind(frame);
    if (input.hand) {
      drawHand(ctx, input.hand.x, input.hand.y);
      mark('hand', Math.round(input.hand.x) - 3, Math.round(input.hand.y), 10, 12);
    }
    endMarks();
    ctx.restore();

    bank(2);
  }

  /**
   * A thing acting on its own: a tornado whirls someone away.
   */
  private thingFx(e: Extract<SimEvent, { kind: 'fling' }>, state: State) {
    const b = e.who >= 0 ? state.bodies[e.who] : undefined;
    if (!this.level.props?.[e.prop] || !b) return;
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2 + Math.random() * 0.4;
      const sp = 1.4 * (0.5 + Math.random() * 0.8);
      this.particles.push({ x: b.x, y: b.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 20, max: 20, color: ['#e6e0f0', '#b8b0cc', '#ffffff'][k % 3]!, g: 0 });
    }
    this.popups.push({ x: b.x, y: b.y - 16, text: 'WHOOSH', t: 0, color: '#e6e0f0' });
    this.squash[e.who] = 0.5;
  }

  // ---- knockouts: each deadly thing takes a slime its own way ----

  private spark(x: number, y: number, vx: number, vy: number, life: number, color: string, g = 0) {
    this.particles.push({ x, y, vx, vy, life, max: life, color, g });
  }

  /** Smoke drifting up off something burnt. */
  private smoke(x: number, y: number, n: number) {
    for (let k = 0; k < n; k++)
      this.spark(x + (Math.random() - 0.5) * 6, y, (Math.random() - 0.5) * 0.3, -0.35 - Math.random() * 0.35, 34, k % 2 ? '#6b5d6b' : '#8d8199', -0.004);
  }

  /** Burnt to ash: dark flakes falling and a last puff of smoke. */
  private ash(x: number, foot: number) {
    for (let k = 0; k < 14; k++)
      this.spark(x + (Math.random() - 0.5) * 12, foot - Math.random() * 10, (Math.random() - 0.5) * 0.8, -0.6 - Math.random() * 0.6, 26, ['#1f1820', '#352a30', '#54454a'][k % 3]!, 0.1);
    this.smoke(x, foot - 8, 5);
  }

  /** The moment a slime is taken: the first burst of whatever took it. */
  private koStart(ko: Knockout, x: number, y: number) {
    const foot = y + 6;
    switch (ko.cause) {
      case 'lava':
        for (let k = 0; k < 8; k++) this.spark(x + (Math.random() - 0.5) * 10, foot - 2, (Math.random() - 0.5) * 1.2, -1 - Math.random() * 1.2, 22, k % 2 ? '#ffd23f' : '#ff8a2a', 0.06);
        break;
      case 'dragon':
        for (let k = 0; k < 10; k++) this.spark(x + (Math.random() - 0.5) * 12, foot - Math.random() * 8, (Math.random() - 0.5) * 1.4, -0.8 - Math.random(), 20, ['#ffd23f', '#ff8a2a', '#e0413a'][k % 3]!, 0.03);
        break;
      case 'cloud':
        this.bursts.push({ x, y: y - 2, t: 0, big: true });
        this.shake = Math.max(this.shake, 3);
        break;
      case 'tide':
        // A splash: drops thrown up and out, falling back.
        for (let k = 0; k < 14; k++) {
          const side = k % 2 ? 1 : -1;
          this.spark(x + side * (2 + Math.random() * 5), foot - 1, side * (0.3 + Math.random() * 0.9), -1.4 - Math.random() * 1.3, 30, ['#ffffff', '#9fd8ff', '#4f8dff'][k % 3]!, 0.12);
        }
        break;
      default:
        break;
    }
  }

  /** One frame of a knockout's own effects. False once it is over. */
  private koStep(f: Faller, ko: Knockout): boolean {
    const { t } = f;
    const foot = f.y + 6;
    const { at } = ko;
    switch (ko.cause) {
      case 'lava':
        // Slips over into the crack itself.
        if (t < 14) {
          f.x += (at.x - f.x) * 0.2;
          f.y += (at.y - 4 - f.y) * 0.2;
        }
        if (t > 4 && t < 34 && t % 4 === 0) this.smoke(f.x, foot - 10 + this.sunk(f, ko), 1);
        if (t % 6 === 0) this.spark(f.x + (Math.random() - 0.5) * 8, foot - 1, (Math.random() - 0.5) * 0.4, -0.8, 14, '#ff8a2a', 0.04);
        break;
      case 'blackhole':
        // Dust drawn in after it.
        if (t % 3 === 0 && t < 32) {
          const a = Math.random() * Math.PI * 2;
          const r = 16;
          this.spark(at.x + Math.cos(a) * r, at.y + Math.sin(a) * r, -Math.cos(a) * 1, -Math.sin(a) * 1, 15, t % 2 ? '#ff9df0' : '#d5abff');
        }
        if (t === 36) {
          this.bursts.push({ x: at.x, y: at.y, t: 0, big: false });
          for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2;
            this.spark(at.x, at.y, Math.cos(a) * 0.9, Math.sin(a) * 0.9, 12, k % 2 ? '#ff9df0' : '#ffffff');
          }
        }
        break;
      case 'trapdoor':
        if (t === 30) {
          // The doors bang shut: a puff of dust out of the gap.
          this.shake = Math.max(this.shake, 1);
          for (let k = 0; k < 10; k++) {
            const side = k % 2 ? 1 : -1;
            this.spark(at.x + (Math.random() - 0.5) * 12, at.y + (Math.random() - 0.5) * 4, side * (0.4 + Math.random() * 0.6), -0.3 - Math.random() * 0.5, 22, k % 3 ? '#e8d8c0' : '#c9bcb8', 0.02);
          }
        }
        break;
      case 'dragon':
        if (t > 6 && t < 30 && t % 4 === 0) this.smoke(f.x, foot - 14 + this.hop(t), 1);
        if (t === 30) this.ash(f.x, foot);
        break;
      case 'ufo':
        if (t % 3 === 0 && t < 40) this.spark(at.x + (Math.random() - 0.5) * 14, at.y + 4, 0, -0.9 - Math.random() * 0.5, 22, t % 2 ? '#e8fffb' : '#b6ff9a');
        if (t === 40)
          for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2;
            this.spark(at.x, at.y - 22, Math.cos(a) * 0.9, Math.sin(a) * 0.5, 14, k % 2 ? '#ffd23f' : '#ffffff');
          }
        break;
      case 'cloud':
        if (t > 8 && t < 30 && t % 5 === 0) this.smoke(f.x, foot - 12, 1);
        if (t === 30) this.ash(f.x, foot);
        break;
      case 'tide':
        // Bubbles come up where it went down.
        if (t > 14 && t % 5 === 0) this.spark(f.x + (Math.random() - 0.5) * 8, foot - 1, (Math.random() - 0.5) * 0.2, -0.35, 14, t % 2 ? '#ffffff' : '#d6f0ff');
        break;
      default:
        break;
    }
    return t < KO_FRAMES[ko.cause];
  }

  /** How far a slime has sunk into lava or the sea, in pixels. */
  private sunk(f: Faller, ko: Knockout) {
    if (ko.cause === 'lava') return Math.max(0, Math.round((f.t - 12) * 0.55));
    if (ko.cause === 'tide') return Math.max(0, Math.round((f.t - 3) * 0.55));
    return 0;
  }

  /** The scorched slime's jump off the dragon's flames (negative is up). */
  private hop(t: number) {
    return t < 6 || t > 24 ? 0 : -Math.round(Math.sin(((t - 6) / 18) * Math.PI) * 8);
  }

  /**
   * A slime drawn small or sunk: drawn whole on a scrap canvas, then shrunk by `k` in whole
   * pixels, with its bottom `sink` rows hidden below its foot (going down into something).
   */
  private slimeScrap(f: Faller, ramp: Ramp, face: 'scared' | 'out', cx: number, foot: number, k: number, sink: number, frame: 'tall' | 'squash' | 'low' = 'tall') {
    const scrap = this.scrap;
    const sc = scrap.getContext('2d');
    if (!sc) return;
    sc.clearRect(0, 0, scrap.width, scrap.height);
    drawSlime(sc, scrap.width / 2, scrap.height - 1, ramp, { frame, lookX: 0, lookY: 0, blink: false, crown: f.who === 0, face });
    const w = Math.max(1, Math.round(scrap.width * k));
    const h = Math.max(1, Math.round(scrap.height * k));
    const show = h - sink;
    if (show <= 0) return;
    // Source rows in proportion, so the hidden part is the bottom of the slime.
    this.ctx.drawImage(scrap, 0, 0, scrap.width, (scrap.height * show) / h, Math.round(cx - w / 2), Math.round(foot + 1 - h + sink), w, show);
  }

  /** A jagged bolt of lightning from (x1, y1) down to (x2, y2), new every couple of frames. */
  private bolt(x1: number, y1: number, x2: number, y2: number, seed: number) {
    const { ctx } = this;
    const n = 5;
    const pts: [number, number][] = [[x1, y1]];
    for (let i = 1; i < n; i++) {
      const jig = ((i + seed) % 2 ? 1 : -1) * (2 + ((i * 7 + seed * 3) % 3));
      pts.push([x1 + ((x2 - x1) * i) / n + jig, y1 + ((y2 - y1) * i) / n]);
    }
    pts.push([x2, y2]);
    // Ink edge, then a yellow body with a white core: whole pixels, two wide.
    for (const [w, color] of [
      [4, INK],
      [2, '#ffd23f'],
      [1, '#ffffff'],
    ] as const)
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[i + 1]!;
        const len = Math.max(1, Math.round(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
        for (let j = 0; j <= len; j++) px(ctx, ax + ((bx - ax) * j) / len - Math.floor(w / 2), ay + ((by - ay) * j) / len, color, w, 1);
      }
  }

  /** A knockout as it plays (see koStep for its sparks and smoke). */
  private drawKo(f: Faller, ko: Knockout, turn: number) {
    const { ctx } = this;
    const { t } = f;
    const ramp = rampFor(f.who);
    const foot = Math.round(f.y + 6);
    const x = Math.round(f.x);
    const { at } = ko;
    const pose = (face: 'scared' | 'out', r: Ramp, frame: 'tall' | 'squash' | 'low' = 'tall') => ({ frame, lookX: 0, lookY: 0, blink: false, crown: f.who === 0, face, r });
    switch (ko.cause) {
      case 'lava': {
        // A white flash, burnt black, then it sinks into the crack, glowing round it.
        const p = t < 4 ? pose('scared', LIT) : t < 7 ? pose('scared', ramp) : pose('out', CHAR, t < 12 ? 'squash' : 'tall');
        const sink = this.sunk(f, ko);
        this.slimeScrap(f, p.r, p.face, x, foot, 1, sink, p.frame);
        // Embers glowing in the burnt crust.
        if (t >= 7)
          for (const [dx, dy, k] of [
            [-4, 4, 0],
            [3, 7, 1],
            [0, 3, 2],
            [-1, 9, 3],
          ] as const) {
            const yy = foot - dy + sink;
            if (yy < foot && ((t >> 2) + k) % 3 !== 0) px(ctx, x + dx, yy, k % 2 ? '#ff8a2a' : '#ffd23f');
          }
        // Molten rock lapping round where it goes in.
        const half = 7 - Math.floor(Math.max(0, t - 30) / 3);
        if (half > 0) {
          px(ctx, x - half - 1, foot, INK, half * 2 + 3, 2);
          px(ctx, x - half, foot, (t >> 2) % 2 ? '#ff8a2a' : '#e0413a', half * 2 + 1, 1);
          px(ctx, x - half + 2, foot, '#ffd23f', Math.max(1, half * 2 - 3), 1);
          if ((t >> 3) % 2 === 0) px(ctx, x - 1, foot - 1, '#fff3a8', 2, 1);
        }
        break;
      }
      case 'blackhole': {
        // Round and round the middle, closer and smaller each time, then gone.
        const u = Math.min(1, t / 36);
        const dx = f.x - at.x;
        const dy = f.y - at.y;
        const r0 = Math.max(8, Math.sqrt(dx * dx + dy * dy));
        const a = Math.atan2(dy, dx) + u * u * Math.PI * 5;
        const r = r0 * (1 - u);
        const cx = at.x + Math.cos(a) * r;
        const cy = at.y + Math.sin(a) * r * 0.8;
        const k = 1 - u * 0.9;
        if (t < 36) this.slimeScrap(f, ramp, 'scared', cx, cy + 6 * k, k, 0);
        break;
      }
      case 'trapdoor': {
        // The doors swing down: a black pit. It slides to the middle and drops away
        // down it, smaller and smaller; then the doors bang shut.
        const half = 6;
        const shut = t < 26 ? 0 : Math.min(half + 1, Math.round((t - 26) * 1.8));
        const closed = turn % 2 === 0;
        if (t < 30 || closed) {
          px(ctx, at.x - half - 1, at.y - half - 1, INK, half * 2 + 3, half * 2 + 3);
          px(ctx, at.x - half, at.y - half, '#120a18', half * 2 + 1, half * 2 + 1);
          px(ctx, at.x - half, at.y - half, '#2a1630', half * 2 + 1, 2);
        }
        const u = Math.min(1, t / 10);
        const cx = f.x + (at.x - f.x) * u;
        const cy = f.y + (at.y - f.y) * u;
        const k = t < 6 ? 1 : Math.max(0, 1 - (t - 6) / 20);
        if (k > 0.12) {
          // Clipped to the pit once it is in, so it is seen going down inside.
          ctx.save();
          if (t >= 8) {
            ctx.beginPath();
            ctx.rect(at.x - half, at.y - half - 12, half * 2 + 1, half * 3 + 13);
            ctx.clip();
          }
          this.slimeScrap(f, ramp, 'scared', cx, cy + 6 - (1 - k) * 2, k, 0);
          ctx.restore();
        }
        if (shut > 0 && (t < 30 || closed)) {
          // The two doors swinging back up from the sides.
          for (const side of [-1, 1]) {
            const x0 = side < 0 ? at.x - half : at.x + half + 1 - shut;
            px(ctx, x0, at.y - half, side < 0 ? '#c98a55' : '#a0683a', shut, half * 2 + 1);
            for (let yy = at.y - half + 1; yy <= at.y + half; yy += 4) px(ctx, x0, yy, '#8a5634', shut, 1);
          }
          if (shut >= half) px(ctx, at.x, at.y - half, '#5e3820', 1, half * 2 + 1);
        }
        break;
      }
      case 'dragon': {
        // Scorched black, it jumps with the fire on it, smoking, then crumbles to ash.
        if (t >= 30) break;
        const lift = this.hop(t);
        const p = t < 4 ? pose('scared', LIT) : pose('out', CHAR, lift < 0 ? 'tall' : t > 24 ? 'squash' : 'low');
        drawSlime(ctx, x, foot + lift, p.r, p);
        if (t < 18) {
          // Flames licking up its sides.
          for (const [ox, hgt] of [
            [-5, 3],
            [0, 4],
            [4, 3],
          ] as const) {
            const hh = hgt + (((t >> 1) + ox) % 2 === 0 ? 1 : 0) - (t > 12 ? 2 : 0);
            if (hh <= 0) continue;
            px(ctx, x + ox, foot + lift - hh - 1, '#e0413a', 2, hh + 1);
            px(ctx, x + ox, foot + lift - hh - 1, '#ff8a2a', 2, hh);
            px(ctx, x + ox, foot + lift - hh - 1, '#ffd23f', 1, Math.max(1, hh - 2));
          }
        }
        break;
      }
      case 'ufo': {
        // The beam lights up, then draws it up to the saucer, smaller as it goes.
        const top = at.y - 22;
        const u = t < 6 ? 0 : Math.min(1, (t - 6) / 32);
        const e = u * u * (3 - 2 * u);
        const cx = f.x + (at.x - f.x) * e;
        const fy = foot + (top - foot) * e;
        const k = 1 - e * 0.8;
        if (t < 42)
          for (let yy = top; yy <= foot; yy++) {
            const w = Math.round(3 + ((yy - top) / Math.max(1, foot - top)) * 7);
            const lit = (yy - (t >> 1)) % 3 === 0;
            ctx.fillStyle = lit ? 'rgba(232,255,251,0.55)' : 'rgba(182,255,154,0.3)';
            ctx.fillRect(Math.round(at.x + (f.x - at.x) * ((yy - top) / Math.max(1, foot - top))) - w, yy, w * 2, 1);
          }
        if (t < 38) this.slimeScrap(f, ramp, 'scared', cx, fy, k, 0, t < 6 ? 'squash' : 'tall');
        break;
      }
      case 'cloud': {
        // A bolt from the cloud, the slime lit white, then black and fizzing, then ash.
        if (t >= 30) break;
        if (t < 5) {
          // The flash: a white star burst behind it.
          const r = 9 + (t % 2) * 2;
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * Math.PI * 2;
            const rr = k % 2 ? r : r - 4;
            px(ctx, x + Math.cos(a) * rr - 1, foot - 6 + Math.sin(a) * rr - 1, k % 2 ? '#ffffff' : '#fff3a8', 2, 2);
          }
        }
        const p = t < 10 ? pose('scared', (t >> 1) % 2 ? ramp : LIT) : pose('out', CHAR, 'tall');
        drawSlime(ctx, x, foot, p.r, p);
        // The bolt, from under the cloud right down into it, flickering.
        if (t < 12 && t % 4 !== 3) this.bolt(at.x, at.y - 21, x, foot - 3, t >> 2);
        if (t >= 8) {
          // Frazzled: hair stood up in zig-zags, and sparks fizzing round it.
          for (const dx of [-3, 0, 3]) {
            const top = foot - 14 - (dx === 0 ? 1 : 0);
            px(ctx, x + dx, top, INK, 1, 2);
            px(ctx, x + dx + ((t >> 2) % 2 ? 1 : -1), top - 2, INK, 1, 2);
          }
          for (let k = 0; k < 3; k++) {
            const a = Math.random() * Math.PI * 2;
            const r = 7 + Math.random() * 3;
            const sx = x + Math.cos(a) * r;
            const sy = foot - 7 + Math.sin(a) * r;
            px(ctx, sx, sy, '#ffd23f', 2, 1);
            px(ctx, sx + 1, sy + 1, '#ffffff', 1, 1);
          }
        }
        break;
      }
      case 'tide': {
        // A pool of sea opens under it; under it goes, with rings spreading on the water.
        const rx = t < 6 ? 4 + t : t > 36 ? Math.max(0, 9 - (t - 36)) : 9;
        const row = (dy: number, r: number) => Math.round(r * Math.sqrt(Math.max(0, 1 - (dy * dy) / 9)));
        for (let dy = -2; dy <= 2; dy++) {
          const w = row(dy, rx);
          if (w <= 0) continue;
          px(ctx, x - w, foot + dy, dy < 0 ? '#4f8dff' : '#2f58c8', w * 2 + 1, 1);
          px(ctx, x - w, foot + dy, '#d6f0ff', 1, 1);
          px(ctx, x + w, foot + dy, '#d6f0ff', 1, 1);
        }
        const sink = this.sunk(f, ko);
        this.slimeScrap(f, ramp, 'scared', x, foot, 1, sink, t < 4 ? 'squash' : 'tall');
        // Foam round where it goes in, and a ring spreading out.
        if (rx > 2) px(ctx, x - rx + 2, foot, '#ffffff', rx * 2 - 3, 1);
        if (t < 12) {
          // The splash: sheets of water thrown up either side, then falling back.
          const hgt = 7 - Math.abs(t - 5);
          for (const [dx, k] of [
            [-9, 0.7],
            [-6, 1],
            [5, 1],
            [8, 0.7],
          ] as const) {
            const hh = Math.round(hgt * k);
            if (hh <= 0) continue;
            px(ctx, x + dx, foot - hh, '#9fd8ff', 2, hh);
            px(ctx, x + dx, foot - hh, '#ffffff', 1, Math.max(1, hh - 2));
            px(ctx, x + dx + (dx < 0 ? -1 : 1), foot - hh - 2, '#ffffff', 1, 1);
          }
        }
        const ring = 10 + ((t * 0.4) % 6);
        if (t > 4 && t < 40)
          for (let k = 0; k < 24; k += 2) {
            const a = (k / 24) * Math.PI * 2;
            px(ctx, x + Math.cos(a) * ring, foot + Math.sin(a) * ring * 0.35, '#d6f0ff');
          }
        break;
      }
      default:
        break;
    }
  }


  /**
   * Each foe's later moves: a dotted trail from where this turn's move leaves it,
   * then on from there, with the turn number where each one ends. A foe's moves are
   * fixed, so if it gets knocked somewhere else it makes the same moves from there.
   */
  private drawFuture(bodies: State['bodies'], moves: Move[], future: Move[][], turnNo: number, played: number) {
    const { ctx } = this;
    for (let i = 1; i < bodies.length; i++) {
      const b = bodies[i]!;
      const now = moves[i];
      if (!b.alive || !now) continue;
      const first = lonePath(this.live, b, now, played);
      let from = first[first.length - 1]!;
      const ramp = rampFor(i);
      future.forEach((turn, k) => {
        const m = turn[i];
        if (!m || m.p <= 0) return;
        const path = lonePath(this.live, from, m, played + k + 1);
        let n = 0;
        for (let s = 1; s < path.length; s++) {
          const p0 = path[s - 1]!;
          const p1 = path[s]!;
          const len = Math.max(1, Math.round(span(p0, p1)));
          for (let j = 0; j <= len; j++, n++) {
            if (n % 4 > 1) continue;
            const x = p0.x + ((p1.x - p0.x) * j) / len;
            const y = p0.y + ((p1.y - p0.y) * j) / len;
            px(ctx, x, y + 1, INK);
            px(ctx, x, y, ramp.l);
          }
        }
        from = path[path.length - 1]!;
        drawText(ctx, String(turnNo + k + 1), Math.round(from.x) - 1, Math.round(from.y) - 2, ramp.l, INK);
      });
    }
  }

  /**
   * Cracked grass, until it falls away: fine dark cracks over the cell. A cell a slime
   * has already slid over (`trod`) is broken open, dark and cracked both ways, so you
   * can see it is about to go.
   */
  private drawCracks(trod: number[] | undefined) {
    const { ctx } = this;
    const shape = this.level.shape;
    for (let r = 0; r < shape.length; r++) {
      const row = shape[r]!;
      for (let c = 0; c < row.length; c++) {
        if (row[c] !== '%' || this.gone.includes(r * COLS + c)) continue;
        if (trod?.includes(r * COLS + c)) {
          px(ctx, c * CELL, r * CELL, 'rgba(60, 30, 15, 0.45)', CELL, CELL);
          for (const pattern of [CRACK_A, CRACK_B])
            pattern.forEach((line, y) =>
              [...line].forEach((ch, x) => {
                if (ch === 'o') px(ctx, c * CELL + x, r * CELL + y, '#3a2116');
              })
            );
          continue;
        }
        const [dark, light] = crackInk(shape, !!this.level.ice, !!this.level.jelly, this.level.look);
        const flip = (r + c) % 2 === 1;
        const pattern = flip ? CRACK_B : CRACK_A;
        pattern.forEach((line, y) =>
          [...line].forEach((ch, x) => {
            if (ch === 'o') px(ctx, c * CELL + x, r * CELL + y, dark);
            else if (ch === 'l') px(ctx, c * CELL + x, r * CELL + y, light);
          })
        );
      }
    }
  }

  /**
   * Bumpers: a round pad on a dark base. A red rim with a white ring, a gold star in
   * the middle, and the whole cap turns gold for a moment when something hits it.
   * Every so often the cap springs up and settles with a squash, and a pink ring
   * spreads out from it, so it reads as bouncy before anything touches it. Bumpers
   * take turns, so they never all pulse at once.
   */
  private drawBumpers(frame: number) {
    const { ctx } = this;
    const R = BUMPER_R;
    const PERIOD = 80;
    (this.live.bumpers ?? []).forEach((k, i) => {
      const lit = (this.flash[i] ?? 0) > 0;
      if (lit) this.flash[i]!--;
      const phase = (frame + i * 29) % PERIOD;
      // Up two, up one, down one (the squash), then at rest.
      const lift = lit ? -2 : phase < 5 ? -2 : phase < 9 ? -1 : phase < 13 ? 1 : 0;
      if (!lit && phase < 24) {
        const ring = R + 2 + phase / 3;
        const alpha = 0.75 * (1 - phase / 24);
        const steps = Math.round(Math.PI * 2 * ring);
        for (let s = 0; s < steps; s++) {
          const a = (s / steps) * Math.PI * 2;
          px(ctx, k.x + Math.cos(a) * ring, k.y + Math.sin(a) * ring * 0.6 + 1, `rgba(255, 154, 164, ${alpha.toFixed(2)})`);
        }
      }
      // The base stays put.
      for (let dy = -R - 2; dy <= R + 2; dy++)
        for (let dx = -R - 2; dx <= R + 2; dx++) {
          const base = dx * dx + (dy - 1) * (dy - 1) * 1.6; // squat base, a pixel lower
          if (base <= (R + 1) * (R + 1)) px(ctx, k.x + dx, k.y + dy, base <= R * R && dy > 0 ? '#5a1a2a' : INK);
        }
      // The cap rides on top of it.
      for (let dy = -R - 2; dy <= R + 2; dy++)
        for (let dx = -R - 2; dx <= R + 2; dx++) {
          const cap = dx * dx + (dy + 1) * (dy + 1) * 1.25; // the cap, a pixel higher
          let color: string | null = null;
          if (cap <= (R + 1) * (R + 1)) color = INK;
          if (cap <= R * R) color = lit ? '#ffd23f' : '#e03a4e';
          if (cap <= (R - 1) * (R - 1) && cap > (R - 2) * (R - 2)) color = lit ? '#ffffff' : '#ff9aa4';
          if (cap <= (R - 2) * (R - 2)) color = lit ? '#fff3a8' : '#c22a40';
          if (color) px(ctx, k.x + dx, k.y + dy + lift, color);
        }
      // A small star in the middle.
      const sx = Math.round(k.x);
      const sy = Math.round(k.y) - 1 + lift;
      const star = lit ? '#ffffff' : '#ffd23f';
      px(ctx, sx, sy - 1, star);
      px(ctx, sx - 1, sy, star, 3, 1);
      px(ctx, sx, sy + 1, star);
    });
  }

  /** While you aim: a dashed orange ring round each unexploded bomb, as far as its blast reaches. */
  private drawBlastRings(bodies: State['bodies'], frame: number) {
    const { ctx } = this;
    this.level.foes.forEach((f, i) => {
      const b = bodies[i + 1];
      if (f.kind !== 'bomb' || !b?.alive || b.spent) return;
      // One point per pixel of the circle, in dashes that creep round slowly.
      const steps = Math.round(Math.PI * 2 * BOOM_R);
      for (let k = 0; k < steps; k++) {
        if ((k + Math.floor(frame / 6)) % 8 > 4) continue;
        const a = (k / steps) * Math.PI * 2;
        px(ctx, b.x + Math.cos(a) * BOOM_R, b.y + Math.sin(a) * BOOM_R + 1, INK);
        px(ctx, b.x + Math.cos(a) * BOOM_R, b.y + Math.sin(a) * BOOM_R, '#ff7a3a');
      }
    });
  }

  /**
   * Things the ground went from under: each sinks a little lower every frame and fades,
   * cut off at the waterline where it stood, until it is gone.
   */
  private drawSinkers(frame: number, turn: number, gone: number[] | undefined) {
    const { ctx } = this;
    const SINK_FRAMES = 40;
    this.sinkers = this.sinkers.filter((s) => s.t < SINK_FRAMES);
    for (const s of this.sinkers) {
      const k = s.t / SINK_FRAMES;
      s.t++;
      ctx.save();
      // Below the waterline (a little under its foot) nothing of it shows.
      ctx.beginPath();
      ctx.rect(-BOARD_W, -BOARD_H, BOARD_W * 3, BOARD_H + s.y + 3);
      ctx.clip();
      ctx.globalAlpha = 1 - k * k;
      const dy = Math.round(k * 14);
      if (s.what === 'rock') {
        const r = this.level.rocks?.[s.i];
        if (r) drawRock(ctx, r.x, r.y + dy, r.r, !!this.level.ice);
      } else if (s.what === 'prop') {
        const p = this.level.props?.[s.i];
        if (p) {
          // The thing alone, drawn the usual way, a little lower.
          const solo: Level = { ...this.level, props: [{ ...p, x: s.x, y: s.y + dy }], tide: false, jelly: false };
          drawThingsGround(ctx, solo, frame, turn, [], gone);
          for (const st of standingThings(solo, [], turn)) st.draw(ctx, frame);
        }
      }
      ctx.restore();
      // Rings spread on the water where it went down.
      const ring = 3 + k * 12;
      const steps = Math.round(Math.PI * 2 * ring);
      for (let n = 0; n < steps; n += 2) {
        const a = (n / steps) * Math.PI * 2;
        px(ctx, s.x + Math.cos(a) * ring, s.y + 3 + Math.sin(a) * ring * 0.45, `rgba(255, 255, 255, ${(0.8 * (1 - k)).toFixed(2)})`);
      }
    }
  }

  /** Fences: wooden posts with a rail between them. */
  private drawFences() {
    const { ctx } = this;
    for (const f of this.live.fences ?? []) {
      const len = Math.sqrt((f.x2 - f.x1) ** 2 + (f.y2 - f.y1) ** 2);
      const ux = len ? (f.x2 - f.x1) / len : 0;
      const uy = len ? (f.y2 - f.y1) / len : 0;
      for (let t = 0; t <= len; t++) {
        const x = f.x1 + ux * t;
        const y = f.y1 + uy * t;
        px(ctx, x, y - 4, INK, 1, 4);
        px(ctx, x, y - 3, '#c98a55');
        px(ctx, x, y - 2, '#8a5634');
      }
      for (let t = 0; t <= len; t += 8) {
        const x = Math.round(f.x1 + ux * t);
        const y = Math.round(f.y1 + uy * t);
        px(ctx, x - 1, y - 7, INK, 4, 8);
        px(ctx, x, y - 6, '#d99a63', 2, 6);
        px(ctx, x, y - 6, '#f2c08a', 1, 6);
      }
    }
  }

  /** Wind: thin streaks drifting across the island the way it blows. */
  private drawWind(frame: number) {
    if (this.level.wind === undefined) return;
    const { ctx } = this;
    const [ux, uy] = DIR[((this.level.wind % DIR.length) + DIR.length) % DIR.length]!;
    const vx = -uy;
    const vy = ux;
    for (let k = 0; k < 22; k++) {
      const along = ((frame * 1.6 + k * 67) % 320) - 160;
      const across = ((k * 37) % 280) - 140;
      const x = BOARD_W / 2 + ux * along + vx * across;
      const y = BOARD_H / 2 + uy * along + vy * across;
      // A streak with a fading tail, two pixels thick.
      for (let i = 0; i < 12; i++) {
        const color = i < 4 ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.85)';
        px(ctx, x + ux * i, y + uy * i, color);
        px(ctx, x + ux * i + vx, y + uy * i + vy, i < 4 ? 'rgba(255,255,255,0.15)' : 'rgba(255,255,255,0.45)');
      }
    }
  }

  /** The preview of a turn: a cross in a slime's colour where it went over the edge. */
  private drawGhosts(ghosts: Ghost[]) {
    const { ctx } = this;
    ghosts.forEach((g, i) => {
      if (g.alive) return;
      const color = i === 0 ? '#fff3e3' : rampFor(i).l;
      for (let k = -4; k <= 4; k++) {
        px(ctx, g.x + k - 1, g.y + k + 1, INK, 3, 2);
        px(ctx, g.x + k - 1, g.y - k + 1, INK, 3, 2);
      }
      for (let k = -4; k <= 4; k++) {
        px(ctx, g.x + k, g.y + k, color, 1, 2);
        px(ctx, g.x + k, g.y - k, color, 1, 2);
      }
    });
  }

  private drawArrows(bodies: State['bodies'], moves: Move[], frame: number, grow: number, bounce: Bounce | null, turn: number) {
    const [inkC, ink] = this.arrowInk;
    const [fillC, fill] = this.arrowFill;
    const W = inkC.width;
    const H = inkC.height;
    ink.clearRect(0, 0, W, H);
    fill.clearRect(0, 0, W, H);
    ink.fillStyle = INK;
    ink.strokeStyle = INK;
    const t = Math.max(0, Math.min(1, grow));
    const specs: (ArrowSpec & { color: string; foot: string; end: Spot })[] = [];
    this.shafts = [];
    // Foes first, you last so your arrow sits on top.
    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i]!;
      const move = moves[i];
      if (!b.alive || !move || move.p <= 0) continue;
      // Where it goes if no other slime gets in the way, bounces off boulders included.
      const path = i === 0 && bounce ? bounce.path : lonePath(this.live, b, move, turn);
      if (i > 0) this.shafts.push(path);
      const points = partOf(path, t);
      const ramp = rampFor(i);
      specs.push({
        points,
        end: points[points.length - 1]!,
        d: move.d,
        mine: i === 0,
        color: i === 0 ? '#fff3e3' : ramp.b,
        foot: i === 0 ? '#fff3e3' : ramp.l,
      });
    }
    for (const s of specs) {
      traceArrow(ink, s, 1, frame);
      fill.fillStyle = s.color;
      fill.strokeStyle = s.color;
      traceArrow(fill, s, 0, frame);
    }
    snap(ink, W, H);
    snap(fill, W, H);
    // Where each lands: a dotted footprint on the grass, under the arrows.
    if (t >= 1)
      for (const s of specs) {
        // Only on the grass: an arrow that ends in mid-air has nowhere to land.
        const ex = Math.round(s.end.x);
        const ey = Math.round(s.end.y);
        if (ex < 0 || ey < 0 || ex >= BOARD_W || ey >= BOARD_H || !this.mask[ey * BOARD_W + ex]) continue;
        for (let k = 0; k < 28; k += 2) {
          const a = (k / 28) * Math.PI * 2;
          px(this.ctx, s.end.x + Math.cos(a) * 8, s.end.y + 5 + Math.sin(a) * 4, s.foot);
        }
      }
    this.ctx.drawImage(inkC, -PAD, -PAD);
    this.ctx.drawImage(fillC, -PAD, -PAD);
    // The pool-table guide: a dotted line from the slime you'll hit to where it ends up.
    const struck = bounce ? bodies[bounce.hit.who] : null;
    if (bounce && struck && t >= 1) {
      const to = bounce.hit.to;
      const color = rampFor(bounce.hit.who).l;
      const len = Math.max(1, Math.round(span(struck, to)));
      for (let j = 0; j <= len; j++) {
        if (j % 4 > 1) continue;
        const x = struck.x + ((to.x - struck.x) * j) / len;
        const y = struck.y + ((to.y - struck.y) * j) / len;
        px(this.ctx, x, y + 1, INK);
        px(this.ctx, x, y, color);
      }
      for (let k = 0; k < 32; k += 2) {
        const a = (k / 32) * Math.PI * 2;
        px(this.ctx, to.x + Math.cos(a) * 7, to.y + Math.sin(a) * 6, color);
      }
    }
  }

  private drawTrail() {
    const { ctx } = this;
    for (const d of this.trail) {
      // Fades by thinning out: every dot, then every other, then gone.
      if (d.age > 200 && (Math.round(d.x) + Math.round(d.y)) % 2) continue;
      const ramp = rampFor(d.who);
      const x = Math.round(d.x);
      const y = Math.round(d.y);
      if (d.age < 140) {
        px(ctx, x - 1, y, ramp.o, 3, 2);
        px(ctx, x, y, d.who === 0 ? '#fff3e3' : ramp.l, 1, 1);
        px(ctx, x - 1, y, d.who === 0 ? '#fff3e3' : ramp.b, 1, 1);
      } else px(ctx, x, y, d.who === 0 ? '#fff3e3' : ramp.b);
    }
  }

  private drawBursts() {
    const { ctx } = this;
    for (const b of this.bursts) {
      const stage = b.t < 4 ? 0 : b.t < 9 ? 1 : 2;
      const rows = b.big ? BURST[stage]! : BURST[0]!;
      const size = rows.length;
      drawRows(ctx, rows, Math.round(b.x - size / 2), Math.round(b.y - size / 2), BURST_COLORS);
    }
  }

  private drawFallers(behind: boolean, turn: number) {
    const { ctx } = this;
    for (const f of this.fallers) {
      if (f.behind !== behind) continue;
      if (f.ko) {
        this.drawKo(f, f.ko, turn);
        continue;
      }
      const pose = { frame: 'tall', lookX: 0, lookY: 0, blink: false, crown: f.who === 0, face: 'scared' } as const;
      if (!f.hole) {
        drawSlime(ctx, f.x, f.y + 6, rampFor(f.who), pose);
        continue;
      }
      // Drawn small on a scrap canvas, then shrunk in whole pixels as it falls away.
      const scrap = this.scrap;
      const sc = scrap.getContext('2d');
      if (!sc) continue;
      sc.clearRect(0, 0, scrap.width, scrap.height);
      drawSlime(sc, scrap.width / 2, scrap.height - 1, rampFor(f.who), pose);
      const k = Math.max(0.2, 1 - f.t / (HOLE_FRAMES + 6));
      const w = Math.max(2, Math.round(scrap.width * k));
      const h = Math.max(2, Math.round(scrap.height * k));
      ctx.drawImage(scrap, Math.round(f.x - w / 2), Math.round(f.y + 6 - h), w, h);
    }
  }

  private drawParticles() {
    const { ctx } = this;
    for (const p of this.particles) {
      const s = p.life > p.max / 2 ? 2 : 1;
      px(ctx, p.x, p.y, p.color, s, s);
    }
  }

  setNames(names: (string | null)[]) {
    this.names = names;
  }

  /** What a label's place depends on: it is worked out again only when one of these changes. */
  private placeKey(first: string, bodies: State['bodies'], turn: number, top: number, handPath: [Spot, Spot] | null) {
    return [
      first,
      turn,
      Math.round(top),
      this.layout.w,
      this.boardX,
      handPath ? handPath.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ') : '',
      ...bodies.map((b) => (b.alive ? `${Math.round(b.x)},${Math.round(b.y)}` : '')),
      ...this.shafts.map((path) => path.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ')),
    ].join('|');
  }

  /** Each named slime's player, by its slime: over its head when that covers nothing, else the clearest spot round it. */
  private drawTags(bodies: State['bodies'], turn: number, top: number, handPath: [Spot, Spot] | null) {
    const key = this.placeKey(this.names.join(), bodies, turn, top, handPath);
    const cached = this.nameSpots;
    const spots = cached && cached.key === key && cached.level === this.level ? cached.spots : this.placeNames(bodies, turn, top, handPath);
    if (spots !== cached?.spots) this.nameSpots = { key, level: this.level, spots };
    for (const spot of spots) {
      drawText(this.ctx, spot.text, spot.x, spot.y, '#fff3e3', INK);
      mark(`name:${spot.text}`, spot.x - 1, spot.y - 1, textWidth(spot.text) + 2, 7);
    }
  }

  /**
   * Where each player's name goes. Over the slime's head and centred is the spot to beat;
   * it also tries slid along, a little higher, under the slime and beside it, and takes
   * the one that covers the least: its own slime above all, then the other slimes, the
   * names already placed, the "!" signs, the things, and the way the pointing hand goes.
   * Names stay below `top`, where the same players are listed over the board. A name
   * whose best spot would still cover a slime, a sign, another name or the hand's way is
   * left out: that player is still in the list at the top, next to their slime's colour.
   */
  private placeNames(bodies: State['bodies'], turn: number, top: number, handPath: [Spot, Spot] | null): NameSpot[] {
    const keep = this.keepOut(bodies, turn, top, handPath);
    const placed: Box[] = [];
    const out: NameSpot[] = [];
    bodies.forEach((b, i) => {
      const name = i > 0 ? this.names[i - 1] : null;
      if (!name || !b.alive) return;
      const text = tagOf(name);
      const w = textWidth(text);
      const h = 5;
      const tries: [number, number, number][] = [];
      for (const far of [0, 6, 12]) {
        for (let slide = 0; slide <= w / 2 - 3; slide += 6)
          for (const dx of slide ? [slide, -slide] : [0]) tries.push([b.x - w / 2 + dx, b.y - 17 - far, slide + far * 2], [b.x - w / 2 + dx, b.y + 7 + far, 30 + slide + far * 2]);
        tries.push([b.x + 10 + far, b.y - 8, 40 + far * 2], [b.x - 10 - far - w, b.y - 8, 40 + far * 2]);
      }
      let best: (NameSpot & { box: Box }) | null = null;
      let least = Infinity;
      for (const [wantX, wantY, order] of tries) {
        const x = Math.round(Math.max(1, Math.min(BOARD_W - w - 1, wantX)));
        const y = Math.round(Math.max(top + 2, Math.min(BOARD_H + UNDER - h - 2, wantY)));
        // The name with the dark edge round its letters, and a little air.
        const box = { x: x - 2, y: y - 2, w: w + 4, h: h + 4 };
        let cost = order + Math.abs(x - wantX) * 2 + Math.abs(y - wantY) * 4;
        for (const o of keep) cost += overlap(box, o.box) * (o.slime === i ? 12 : o.weight);
        for (const o of placed) cost += overlap(box, o) * 12;
        if (cost < least) {
          least = cost;
          best = { text, x, y, box };
        }
      }
      if (!best) return;
      // Just the letters and their dark edge.
      const letters = { x: best.x - 1, y: best.y - 1, w: w + 2, h: h + 2 };
      if (keep.some((o) => o.hard && overlap(letters, o.box) > 0) || placed.some((o) => overlap(letters, o) > 0)) return;
      placed.push(best.box);
      out.push({ text: best.text, x: best.x, y: best.y });
    });
    return out;
  }

  /**
   * The first time someone meets a thing: its name and a few words float by it, bobbing
   * gently, with a small pointer to it.
   */
  private drawIntro(kinds: ThingKind[], bodies: State['bodies'], turn: number, top: number, bottom: number, frame: number, handPath: [Spot, Spot] | null) {
    const { ctx } = this;
    // Placed once, and again only when something on the island has moved.
    const key = this.placeKey(`${kinds.join()}|${Math.round(bottom)}`, bodies, turn, top, handPath);
    const cached = this.tagSpots;
    const spots = cached && cached.key === key && cached.level === this.level ? cached.spots : this.placeIntro(kinds, bodies, turn, top, bottom, handPath);
    if (spots !== cached?.spots) this.tagSpots = { key, level: this.level, spots };
    spots.forEach((spot, i) => {
      const bob = Math.round(Math.sin((frame + i * 20) / 14));
      const y = spot.y + bob;
      this.drawTag(spot.lines, spot.x, y, spot.w);
      // A little pointer to the thing.
      if (spot.side === 'over') drawPointer(ctx, spot.ax, y + spot.h + 2, 'over');
      else if (spot.side === 'under') drawPointer(ctx, spot.ax, y - 2, 'under');
      else if (spot.side === 'right') drawPointer(ctx, spot.x - 3, spot.ay + bob, 'right');
      else if (spot.side === 'left') drawPointer(ctx, spot.x + spot.w + 2, spot.ay + bob, 'left');
    });
  }

  /**
   * What the labels on the island (first-meeting tags, players' names) must not cover, each
   * with how much it matters: the slimes first, then the things and their "!" signs,
   * boulders and bumpers, where the other slimes' arrows land, danger outlines, the arrows
   * themselves, fences, and the whole way the pointing hand goes.
   */
  private keepOut(bodies: State['bodies'], turn: number, top: number, handPath: [Spot, Spot] | null): Keep[] {
    const keep: Keep[] = [];
    bodies.forEach((b, i) => {
      if (b.alive) keep.push({ box: { x: b.x - 8, y: b.y - (i === 0 ? 18 : 13), w: 16, h: i === 0 ? 22 : 17 }, weight: i === 0 ? 10 : 8, slime: i, hard: true });
    });
    const props = this.level.props ?? [];
    const spots = props.map((p) => posAt(p, turn));
    props.forEach((p, i) => {
      const at = spots[i]!;
      const doom = PROP_SPECS[p.kind].doom;
      keep.push({ box: { x: at.x - 10, y: at.y - 11, w: 20, h: 20 }, weight: 4, thing: i });
      // What hangs over its spot or stands tall, and the "!" over a dragon or a trapdoor.
      if (reachesUp(p.kind)) keep.push({ box: { x: at.x - 14, y: at.y - 31, w: 28, h: 20 }, weight: 6, thing: i });
      // Deadly ground keeps its outline in view: the whole lane, for a dragon's flames.
      if (doom) {
        const [ux, uy] = DIR[(((p.d ?? 0) % DIR.length) + DIR.length) % DIR.length]!;
        const cx = at.x + ux * (doom.ahead ?? 0);
        const cy = at.y + uy * (doom.ahead ?? 0);
        const half = doom.bar ?? 0;
        keep.push({
          box: { x: cx - Math.abs(ux) * half - doom.r, y: cy - Math.abs(uy) * half - doom.r, w: (Math.abs(ux) * half + doom.r) * 2, h: (Math.abs(uy) * half + doom.r) * 2 },
          weight: 2,
        });
      }
    });
    // The other slimes' push arrows, and more than the line, where each one lands.
    const along = (a: Spot, b: Spot, up: number, h: number) => {
      const steps = Math.max(1, Math.ceil(span(a, b) / 6));
      for (let j = 0; j <= steps; j++) keep.push({ box: { x: a.x + ((b.x - a.x) * j) / steps - 3, y: a.y + ((b.y - a.y) * j) / steps - up, w: 6, h }, weight: 1 });
    };
    for (const path of this.shafts) {
      const end = path[path.length - 1];
      if (end) keep.push({ box: { x: end.x - 9, y: end.y - 7, w: 18, h: 17 }, weight: 2 });
      for (let s = 1; s < path.length; s++) along(path[s - 1]!, path[s]!, 3, 6);
    }
    // The hand's way out from your slime: the hand itself at every step (it hangs down
    // and right of its fingertip), and where the arrow it draws ends.
    if (handPath) {
      const [a, end] = handPath;
      // The hand swings a little past where its arrow ends, and its finger reaches above its tip.
      const len = span(a, end) || 1;
      const b = { x: end.x + ((end.x - a.x) / len) * 8, y: end.y + ((end.y - a.y) / len) * 8 };
      const steps = Math.max(1, Math.ceil(span(a, b) / 5));
      for (let j = 0; j <= steps; j++) keep.push({ box: { x: a.x + ((b.x - a.x) * j) / steps - 6, y: a.y + ((b.y - a.y) * j) / steps - 6, w: 16, h: 22 }, weight: 5, hard: true });
      keep.push({ box: { x: end.x - 9, y: end.y - 7, w: 18, h: 17 }, weight: 2 });
    }
    // Boulders, bumpers and fences shape every push too.
    for (const k of this.level.rocks ?? []) keep.push({ box: { x: k.x - k.r, y: k.y - k.r - 2, w: k.r * 2, h: k.r * 2 + 2 }, weight: 3 });
    for (const k of this.level.bumpers ?? []) keep.push({ box: { x: k.x - BUMPER_R - 2, y: k.y - BUMPER_R - 4, w: BUMPER_R * 2 + 4, h: BUMPER_R * 2 + 6 }, weight: 3 });
    for (const f of this.level.fences ?? []) along({ x: f.x1, y: f.y1 }, { x: f.x2, y: f.y2 }, 8, 10);
    // Every "!" sign, exactly where it floats.
    for (const [x, y] of badgeSpots(this.level, turn, top)) keep.push({ box: { x: x - 6, y: y - 12, w: 12, h: 15 }, weight: 6, hard: true });
    return keep;
  }

  /**
   * Where each first-meeting tag goes. A tag tries many spots round its thing (over it,
   * under it, beside it, slid along, a little further off) and takes the one that covers
   * the least of what the player needs to see: the slimes first, then the things and
   * their "!" badges, boulders and bumpers, where the other slimes' arrows land, danger
   * outlines, the arrows themselves, fences, and the tags already placed. Tags stay
   * below `top` (where the players' names sit over the board), and off the whole way
   * the pointing hand goes (`handPath`), which counts like another tag's words. The tide
   * and jelly, which have no spot of their own, are captioned under the island.
   */
  private placeIntro(kinds: ThingKind[], bodies: State['bodies'], turn: number, top: number, bottom: number, handPath: [Spot, Spot] | null): TagSpot[] {
    const keep = this.keepOut(bodies, turn, top, handPath);
    // The controls' words (the hint) overlap the bottom of the canvas on a short screen: keep off them.
    if (bottom < ISLAND_H) keep.push({ box: { x: -BOARD_W, y: bottom - 2, w: BOARD_W * 3, h: ISLAND_H }, weight: 10, hard: true });
    const props = this.level.props ?? [];
    const spots = props.map((p) => posAt(p, turn));

    const out: TagSpot[] = [];
    let under = BOARD_H + 3;
    // Tags stay on the board and on screen: on a narrow phone the board is wider than the screen.
    const left = Math.max(1, 1 - this.boardX);
    const right = Math.min(BOARD_W - 1, this.layout.w - this.boardX - 2); // the letters' outline takes a pixel more
    // The island-wide ones first: their captions have a fixed place, so the others make room for them.
    const ordered = [...kinds.filter((k) => !props.some((p) => p.kind === k)), ...kinds.filter((k) => props.some((p) => p.kind === k))];
    for (const k of ordered) {
      const { name, tag } = THING_INFO[k];
      const mine = props.flatMap((p, n) => (p.kind === k ? [n] : []));
      // The tide and jelly have no spot of their own: a caption under the island.
      if (!mine.length) {
        // On one line, centred, if it is clear there; else to one side, a little lower, wrapped
        // narrower, or over the island in the sky: clear of the hand's way and the other captions.
        let spot: TagSpot | null = null;
        let leastHere = Infinity;
        for (const [lines, extra] of [[[name, tag], 0], [[name, ...wrapTag(tag)], 8]] as const) {
          const w = Math.max(...lines.map((line) => textWidth(line)));
          const h = lines.length * 7 - 2;
          const mid = Math.max(left, Math.min(right - w, Math.round((BOARD_W - w) / 2)));
          const places: [number, number, number][] = [];
          for (const [drop, order] of [[0, 0], [12, 10], [24, 20]] as const) places.push([mid, under + drop, order], [left, under + drop, order + 6], [right - w, under + drop, order + 6]);
          places.push([mid, Math.max(top + 2, 2), 40]);
          for (const [x, y, order] of places) {
            const box = { x: x - 2, y: y - 2, w: w + 4, h: h + 4 };
            let cost: number = order + extra;
            for (const o of keep) cost += overlap(box, o.box) * (o.hard ? HARD : o.weight);
            for (const o of out) cost += overlap(box, { x: o.x - 3, y: o.y - 3, w: o.w + 6, h: o.h + 6 }) * HARD;
            if (cost < leastHere) {
              leastHere = cost;
              spot = { lines: [...lines], x, y, w, h, ax: 0, ay: 0 };
            }
          }
        }
        if (spot) {
          out.push(spot);
          under = spot.y + spot.h + 3;
        }
        continue;
      }
      // By a thing the tag is kept narrow (long words wrap), so it fits between slimes.
      const lines = [name, ...wrapTag(tag)];
      const w = Math.max(...lines.map((line) => textWidth(line)));
      const h = lines.length * 7 - 2;
      // How far along the tag's width, or up its side, the thing sits: the middle first.
      const slides = [w / 2];
      for (let dx = 4; dx <= w - 4; dx += 6) slides.push(dx);
      const rises = [h / 2];
      for (let dy = 2; dy <= h - 2; dy += 5) rises.push(dy);
      let best: TagSpot | null = null;
      let least = Infinity;
      for (const n of mine) {
        const at = spots[n]!;
        // Over it (higher when something floats there), under it, or beside it; each
        // also a little further off. Over and centred is the spot to beat.
        const lift = reachesUp(props[n]!.kind) ? 34 : 18;
        const tries: [number, number, Side, number][] = [];
        for (const far of [0, 8, 16, 26, 38]) {
          for (const dx of slides) {
            const off = Math.abs(dx - w / 2) + far * 2;
            tries.push([at.x - dx, at.y - lift - h - far, 'over', off], [at.x - dx, at.y + 14 + far, 'under', 40 + off]);
          }
          for (const dy of rises) {
            const off = 50 + Math.abs(dy - h / 2) + far * 2;
            tries.push([at.x + 14 + far, at.y - 4 - dy, 'right', off], [at.x - 14 - far - w, at.y - 4 - dy, 'left', off]);
          }
        }
        // Anywhere else close by, pointing at it from whichever side it sits.
        for (let gx = -64; gx <= 64; gx += 8)
          for (let gy = -56; gy <= 56; gy += 8) {
            const x0 = at.x + gx - w / 2;
            const y0 = at.y + gy - h / 2;
            const side: Side | null = y0 + h + 6 <= at.y - 8 ? 'over' : y0 - 6 >= at.y + 6 ? 'under' : x0 - 5 >= at.x + 8 ? 'right' : x0 + w + 5 <= at.x - 8 ? 'left' : null;
            if (side) tries.push([x0, y0, side, 70 + Math.abs(gx) + Math.abs(gy)]);
          }
        for (const [wantX, wantY, side, order] of tries) {
          const x = Math.round(Math.max(left, Math.min(right - w, wantX)));
          const y = Math.round(Math.max(top + 2, Math.min(BOARD_H + UNDER - h - 2, wantY)));
          // The tag with its pointer, and a little air round it.
          const box = { x: x - (side === 'right' ? 5 : 2), y: y - (side === 'under' ? 5 : 2), w: w + (side === 'left' || side === 'right' ? 7 : 4), h: h + (side === 'over' || side === 'under' ? 7 : 4) };
          let cost = order + Math.abs(x - wantX) * 2 + Math.abs(y - wantY) * 4;
          // A slime, the hand's way or a "!" sign is never covered while any other spot will do.
          for (const o of keep) cost += overlap(box, o.box) * (o.hard ? HARD : o.thing === n ? 8 : o.weight);
          for (const o of out) cost += overlap(box, { x: o.x - 3, y: o.y - 3, w: o.w + 6, h: o.h + 6 }) * HARD;
          if (cost < least) {
            least = cost;
            best = { lines, x, y, w, h, side, ax: Math.round(Math.max(x + 2, Math.min(x + w - 3, at.x))), ay: Math.round(Math.max(y + 2, Math.min(y + h - 3, at.y - 4))) };
          }
        }
      }
      if (best) out.push(best);
    }
    return out;
  }

  /** A thing's name (gold) over its few words (cream), each line centred in a tag `w` wide. */
  private drawTag(lines: string[], x: number, y: number, w: number) {
    lines.forEach((line, i) => {
      const lx = x + Math.round((w - textWidth(line)) / 2);
      drawText(this.ctx, line, lx, y + i * 7, i === 0 ? '#ffd23f' : '#fff3e3', INK);
      mark(`tag:${lines[0]}`, lx - 1, y + i * 7 - 1, textWidth(line) + 2, 7);
    });
  }

  private drawPopups() {
    const { ctx } = this;
    for (const p of this.popups) {
      // A slam's number lands big: one size larger for its first few frames, then settles.
      const size = p.hit ? HIT_LOOK[p.hit].size + (p.hit === 'slam' && p.t < 5 ? 1 : 0) : 1;
      const y = p.y - Math.min(10, p.t * 0.4) - (size - 1) * 5;
      // Kept inside the board, so a slime falling off the side still shows its whole popup.
      const w = textWidth(p.text, size);
      const x = Math.max(1 - this.boardX, Math.min(this.layout.w - this.boardX - w - 1, Math.round(p.x - w / 2)));
      drawText(ctx, p.text, x, Math.round(y), p.color, INK, size);
    }
  }
}
