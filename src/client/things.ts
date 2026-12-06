import { DIR } from '../shared/dirs';
import { PROP_SPECS } from '../shared/props';
import type { Prop, ThingKind } from '../shared/props';
import { BOARD_H, BOARD_W, CELL, COLS, ROWS, liveMask, posAt } from '../shared/sim';
import type { Body, Level } from '../shared/sim';
import { mark } from './marks';
import { INK, drawRows } from './sprites';

/*
 * How the things in shared/props.ts look. Same rules as the rest of the art: whole
 * pixels, a dark outline, light from the top-left. Ground things (mud, pads,
 * portals...) are drawn flat under the slimes; standing things (the mushroom, the
 * dragon, the UFO...) are sorted with the slimes and boulders by how far down they stand.
 * Most have a small idle animation, so the island looks alive before anyone moves.
 */

type Ctx = CanvasRenderingContext2D;

const px = (ctx: Ctx, x: number, y: number, color: string, w = 1, h = 1) => {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
};

/** A cheap fixed hash for speckles that don't flicker. */
const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const unit = (p: Prop): readonly [number, number] => DIR[(((p.d ?? 0) % DIR.length) + DIR.length) % DIR.length]!;

/** A filled disc in rings: outline, body, and an optional lit rim at the top-left. */
const disc = (ctx: Ctx, cx: number, cy: number, r: number, fill: (dx: number, dy: number, d: number) => string | null) => {
  const x0 = Math.round(cx);
  const y0 = Math.round(cy);
  for (let dy = -r - 1; dy <= r + 1; dy++)
    for (let dx = -r - 1; dx <= r + 1; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r + 0.5) continue;
      const c = fill(dx, dy, d);
      if (c) px(ctx, x0 + dx, y0 + dy, c);
    }
};

/**
 * A soft patch of ground: a wobbly edge (so it reads as flat, not as a ball), a dark
 * rim, speckles, a wet shine along the top-left and a few splashes round it.
 */
const patch = (ctx: Ctx, cx: number, cy: number, r: number, rim: string, body: string, dark: string, light: string, speckle = 0.12) => {
  const seed = Math.round(cx) * 7 + Math.round(cy) * 13;
  const edge = (dx: number, dy: number) => {
    const a = Math.atan2(dy, dx);
    return r * (0.93 + 0.04 * Math.sin(2 * a + seed) + 0.035 * Math.sin(5 * a + seed * 2));
  };
  disc(ctx, cx, cy, r + 1, (dx, dy, d) => {
    const rr = edge(dx, dy);
    if (d > rr) return null;
    if (d > rr - 1) return rim;
    // A curved shine inside the top-left edge.
    if (d > rr - 3 && d < rr - 1.5 && dx < 0 && dy < 0 && dx + dy < -rr * 0.7) return light;
    return hash(Math.round(cx) + dx, Math.round(cy) + dy) < speckle ? dark : body;
  });
  if (r >= 7)
    for (let k = 0; k < 4; k++) {
      const a = seed + k * 1.7;
      const rr = r + 2 + (k % 2);
      px(ctx, cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, k % 2 ? body : rim);
    }
};

/** A line of pixels from a to b. */
const line = (ctx: Ctx, x1: number, y1: number, x2: number, y2: number, color: string, w = 1) => {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1))));
  for (let i = 0; i <= n; i++) px(ctx, x1 + ((x2 - x1) * i) / n - (w - 1) / 2, y1 + ((y2 - y1) * i) / n - (w - 1) / 2, color, w, w);
};

/** An arrow head and shaft pointing along (ux, uy), `len` long, centred on (cx, cy). */
const arrow = (ctx: Ctx, cx: number, cy: number, ux: number, uy: number, len: number, color: string, w = 1) => {
  const tx = cx + ux * len;
  const ty = cy + uy * len;
  line(ctx, cx - ux * len, cy - uy * len, tx, ty, color, w);
  const head = Math.max(2, len * 0.7);
  line(ctx, tx, ty, tx - ux * head - uy * head, ty - uy * head + ux * head, color, w);
  line(ctx, tx, ty, tx - ux * head + uy * head, ty - uy * head - ux * head, color, w);
};

/** How far (x, y) is from the line a-b, how far along it (0-1), and which side (+ left of a-b). */
const seg = (x: number, y: number, x1: number, y1: number, x2: number, y2: number): [number, number, number] => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l2)) : 0;
  const ex = x - (x1 + dx * t);
  const ey = y - (y1 + dy * t);
  const side = l2 ? ((x - x1) * dy - (y - y1) * dx) / Math.sqrt(l2) : 0;
  return [Math.sqrt(ex * ex + ey * ey), t, side];
};

/**
 * A shape with a dark outline all round it: `fill` says the colour of each pixel in the
 * box (null outside), and any pixel next to the outside becomes outline.
 */
const outlined = (ctx: Ctx, x0: number, y0: number, x1: number, y1: number, fill: (x: number, y: number) => string | null, edge = INK) => {
  const X = Math.floor(x0) - 1;
  const Y = Math.floor(y0) - 1;
  const w = Math.ceil(x1) - X + 2;
  const h = Math.ceil(y1) - Y + 2;
  const grid: (string | null)[] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) grid.push(fill(X + i, Y + j));
  const at = (i: number, j: number) => (i < 0 || j < 0 || i >= w || j >= h ? null : grid[j * w + i]);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const c = grid[j * w + i];
      if (!c) continue;
      const out = !at(i + 1, j) || !at(i - 1, j) || !at(i, j + 1) || !at(i, j - 1);
      px(ctx, X + i, Y + j, out ? edge : c);
    }
};

/**
 * One dot of the outline round ground that knocks you out: red dashes marching round
 * while it's deadly, faint grey ones while it's safe. `k` counts along the outline.
 */
const doomDot = (ctx: Ctx, x: number, y: number, k: number, frame: number, live: boolean) => {
  if (live) px(ctx, x, y, (k + 6 - ((frame >> 2) % 6)) % 6 < 4 ? '#ff2a3a' : '#4a0812');
  else if (k % 4 < 2) px(ctx, x, y, 'rgba(255,255,255,0.5)');
};

/**
 * The one mark for "this knocks you out": a dotted outline traced round the deadly
 * ground, `r` round a point or, with `half`, round a bar from -half to +half along (ux, uy).
 * Everything deadly uses it, so players learn it once.
 */
const deadly = (ctx: Ctx, x: number, y: number, r: number, frame: number, live: boolean, ux = 1, uy = 0, half = 0) => {
  const R = r + 0.5;
  const nx = -uy;
  const ny = ux;
  const side = 2 * half;
  const arc = Math.PI * R;
  const per = 2 * side + 2 * arc;
  const steps = Math.ceil(per * 2);
  let k = 0;
  let lx = NaN;
  let ly = NaN;
  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * per;
    let cx: number;
    let cy: number;
    let ox: number;
    let oy: number;
    if (s < side) {
      const t = -half + s;
      [cx, cy, ox, oy] = [x + ux * t, y + uy * t, nx, ny];
    } else if (s < side + arc) {
      const a = (s - side) / R;
      [cx, cy] = [x + ux * half, y + uy * half];
      [ox, oy] = [nx * Math.cos(a) + ux * Math.sin(a), ny * Math.cos(a) + uy * Math.sin(a)];
    } else if (s < 2 * side + arc) {
      const t = half - (s - side - arc);
      [cx, cy, ox, oy] = [x + ux * t, y + uy * t, -nx, -ny];
    } else {
      const a = (s - 2 * side - arc) / R;
      [cx, cy] = [x - ux * half, y - uy * half];
      [ox, oy] = [-nx * Math.cos(a) - ux * Math.sin(a), -ny * Math.cos(a) - uy * Math.sin(a)];
    }
    const qx = Math.round(cx + ox * R);
    const qy = Math.round(cy + oy * R);
    if (qx === lx && qy === ly) continue;
    lx = qx;
    ly = qy;
    doomDot(ctx, qx, qy, k++, frame, live);
  }
};

/** A dashed ring that isn't deadly (a tornado's reach), turning slowly. */
const ring = (ctx: Ctx, x: number, y: number, r: number, color: string, frame: number) => {
  const n = Math.ceil(Math.PI * 2 * r);
  const spin = frame * 0.01;
  for (let k = 0; k < n; k++) {
    if (k % 4 > 1) continue;
    const a = (k / n) * Math.PI * 2 + spin;
    px(ctx, x + Math.cos(a) * r, y + Math.sin(a) * r, color);
  }
};

/** A dotted arrow on the grass, from a to b: where something goes next. */
const dotArrow = (ctx: Ctx, x1: number, y1: number, x2: number, y2: number, frame: number, color = 'rgba(255,255,255,0.9)') => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1) return;
  const ux = dx / len;
  const uy = dy / len;
  const dots: [number, number][] = [];
  for (let s = (frame >> 3) % 3; s < len - 2; s += 3) dots.push([x1 + ux * s, y1 + uy * s]);
  for (let i = 1; i <= 3; i++) dots.push([x2 - ux * i - uy * i, y2 - uy * i + ux * i], [x2 - ux * i + uy * i, y2 - uy * i - ux * i]);
  dots.push([x2, y2]);
  // A dark copy a pixel down, so it reads on light grass too.
  for (const [x, y] of dots) px(ctx, x, y + 1, 'rgba(18,40,30,0.45)');
  for (const [x, y] of dots) px(ctx, x, y, color);
};

/** A shadow under something standing, like the boulders'. */
const shadow = (ctx: Ctx, x: number, y: number, r: number) => {
  ctx.fillStyle = 'rgba(18, 56, 34, 0.4)';
  ctx.fillRect(Math.round(x) - r, Math.round(y), r * 2, 1);
  ctx.fillRect(Math.round(x) - r - 1, Math.round(y) + 1, r * 2 + 2, 1);
  ctx.fillRect(Math.round(x) - r + 1, Math.round(y) + 2, r * 2 - 2, 1);
};

// ---- standing things, as rows of palette keys ----

const MAGNET = [
  '..ooooooooo..',
  '.oRRRRRRRRRo.',
  'oRLRRRRRRRRdo',
  'oRLRoooooRRdo',
  'oRLRo...oRRdo',
  'oRLRo...oRRdo',
  'oRRRo...oRddo',
  'oSSSo...oSSSo',
  'oWSSo...oWSSo',
  'oSSSo...oSSSo',
  'ooooo...ooooo',
];
const MAGNET_C = { o: INK, R: '#e03a4e', L: '#ff9aa4', d: '#9a1f30', S: '#c9bcb8', W: '#ffffff' };

const PIN = [
  '...ooo...',
  '..oWWWo..',
  '.oWLWWSo.',
  '.oWWWWSo.',
  '..oWWSo..',
  '..oRRRo..',
  '..oWWWo..',
  '..oRRRo..',
  '.oWWWWSo.',
  'oWLWWWWSo',
  'oWLWWWWSo',
  'oWWWWWWSo',
  'oWWWWWWSo',
  'oWWWWWWSo',
  '.oWWWWSo.',
  '..ooooo..',
];
/** The pin knocked over: the same rows turned on their side. */
const PIN_DOWN = PIN[0]!.split('').map((_, c) =>
  PIN.map((r) => r[c])
    .reverse()
    .join('')
);
const PIN_C = { o: INK, W: '#ffffff', L: '#ffffff', S: '#c4cce0', R: '#e0413a' };

/** A big bouncy toadstool: a spotted red cap on a pale stem. `squash` flattens it. */
const drawMushroom = (ctx: Ctx, x: number, foot: number, pip: boolean, squash: number) => {
  const rx = (pip ? 7 : 10) + squash;
  const ry = (pip ? 5 : 8) - squash;
  const sh = pip ? 4 : 6 - squash;
  const sw = pip ? 2 : 3;
  // The stem.
  for (let yy = foot - sh; yy <= foot; yy++)
    for (let dx = -sw; dx <= sw; dx++) {
      const edge = Math.abs(dx) === sw || yy === foot;
      px(ctx, x + dx, yy, edge ? INK : dx > 0 ? '#d8c4a0' : '#f6ead2');
    }
  // The cap: the top of an ellipse, cut flat underneath with a pale rim.
  const cy = foot - sh - 1;
  const spots = pip ? [[-3, -3, 1], [2, -2, 1]] : [[-5, -4, 2], [2, -6, 1.5], [5, -2, 1.5], [-1, -1, 1]];
  for (let dy = -ry; dy <= 1; dy++)
    for (let dx = -rx; dx <= rx; dx++) {
      const e = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
      if (e > 1) continue;
      let c: string;
      if (e > 0.78 || dy === 1) c = INK;
      else if (dy === 0) c = '#f3c9b0';
      else if (spots.some(([sx, sy, sr]) => (dx - sx!) ** 2 + (dy - sy!) ** 2 <= sr! * sr!)) c = dx + dy < -2 ? '#ffffff' : '#f6e6e6';
      else c = dx + dy < -rx * 0.6 ? '#ff8a7a' : dx > rx * 0.45 || dy > -2 ? '#b8323a' : '#e0413a';
      px(ctx, x + dx, cy + dy, c);
    }
};

/** Rows drawn with their bottom row on (x, foot), centred across. */
const stand = (ctx: Ctx, rows: string[], x: number, foot: number, colors: Record<string, string>) =>
  drawRows(ctx, rows, Math.round(x - rows[0]!.length / 2), Math.round(foot) - rows.length + 1, colors);

/** A tiny "z", for things asleep. */
const zee = (ctx: Ctx, x: number, y: number, color: string) =>
  ['####', '..#.', '.#..', '####'].forEach((r, j) => r.split('').forEach((ch, i) => ch === '#' && px(ctx, x + i, y + j, color)));

/**
 * A little purple dragon curled up asleep, its head the way it faces and its tail
 * round the back. `k` shrinks it for a pip. `mood`: fast asleep; stirring (it breathes
 * fire next turn: eyes peeking, smoke billowing); awake (eyes wide, mouth open, roaring).
 */
const drawDragon = (ctx: Ctx, x: number, y: number, ux: number, uy: number, k: number, mood: 'sleep' | 'stir' | 'awake', frame: number, index: number) => {
  const awake = mood === 'awake';
  const r = Math.round(7 * k);
  const bx = x - ux * k;
  const by = y - 4 * k;
  const green = (dx: number, dy: number, rr: number) => (dx + dy < -rr * 0.6 ? '#c9a6ff' : dx - dy > rr * 0.5 || dy > rr * 0.45 ? '#5a2fa8' : '#8a55e0');
  // The tail, wrapping round from behind, thinning to an orange tip.
  const th = Math.atan2(uy, ux) + Math.PI;
  const tail: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const a = th + i * 0.3;
    tail.push([x + Math.cos(a) * 8 * k, y - k + Math.sin(a) * 5 * k, i < 3 ? 2 : i < 6 ? 1.5 : 1]);
  }
  const tip = tail[tail.length - 1]!;
  outlined(ctx, x - 12, y - 10, x + 12, y + 8, (px_, py_) => {
    for (const [tx, ty, tr] of tail) if ((px_ - tx) ** 2 + (py_ - ty) ** 2 <= (tr * k + 0.6) ** 2) return '#7444c8';
    return null;
  });
  px(ctx, tip[0] - 1, tip[1] - 1, '#ffd23f', 2, 2);
  // The head: a round head and a snout, horns, nostrils and eyes.
  const hx = x + ux * 8 * k;
  const hy = y - 4 * k + uy * 6 * k;
  const hr = 4.5 * k;
  const sx = hx + ux * 3 * k;
  const sy = hy + 1 + uy * 2 * k;
  const head = () => {
    outlined(ctx, hx - 9, hy - 9, hx + 9, hy + 9, (px_, py_) => {
      const dh = Math.sqrt((px_ - hx) ** 2 + (py_ - hy) ** 2);
      const ds = Math.sqrt((px_ - sx) ** 2 + (py_ - sy) ** 2);
      if (ds <= 2.6 * k + 0.3) return ds < 1.5 && py_ < sy ? '#dcc4ff' : '#b48cf0';
      if (dh <= hr + 0.5) return green(px_ - hx, py_ - hy, hr);
      return null;
    });
    // Little cream horns.
    for (const s of [-1, 1]) {
      const hx2 = hx - ux * k + s * 2 * k * (Math.abs(uy) > 0.7 ? 1 : 0.6);
      px(ctx, hx2, hy - hr - 1, '#fff3a8');
      px(ctx, hx2 + (s > 0 ? 1 : -1) * 0.5, hy - hr - 2, INK);
    }
    // Nostrils, and the eyes: shut tight, or wide and yellow.
    if (uy > -0.6) {
      px(ctx, sx + ux * 1.5 * k - uy, sy + uy * k, INK);
      px(ctx, sx + ux * 1.5 * k + uy, sy + uy * k - (Math.abs(ux) > 0.5 ? 1 : 0), INK);
      const eyes = Math.abs(ux) > 0.7 ? [[ux * k - 0.5, -1.5 * k]] : [[-2 * k, -1.5 * k], [1.2 * k, -1.5 * k]];
      for (const [ex, ey] of eyes) {
        if (awake) {
          px(ctx, hx + ex!, hy + ey!, '#ffd23f', 2, 2);
          px(ctx, hx + ex! + (ux > 0 ? 1 : 0), hy + ey! + 1, INK);
        } else if (mood === 'stir') {
          // Peeking: a heavy lid over a sliver of yellow eye, glancing about.
          const look = (frame + index * 19) % 120 < 60 ? 0 : 1;
          px(ctx, hx + ex!, hy + ey!, INK, 2, 1);
          px(ctx, hx + ex!, hy + ey! + 1, '#ffd23f', 2, 1);
          px(ctx, hx + ex! + look, hy + ey! + 1, INK);
        } else px(ctx, hx + ex!, hy + ey! + 1, INK, 2, 1);
      }
      if (awake) px(ctx, sx + ux * 2 * k, sy + 1, '#7a1020', 2, 1);
    }
  };
  if (uy < -0.3) head();
  // The body, with a folded wing and orange spines on its back.
  outlined(ctx, bx - r - 1, by - r - 1, bx + r + 1, by + r + 1, (px_, py_) => {
    const d = Math.sqrt((px_ - bx) ** 2 + (py_ - by) ** 2);
    return d <= r + 0.5 ? green(px_ - bx, py_ - by, r) : null;
  });
  for (const a of [-2.5, -1.9, -1.3]) {
    const spx = bx + Math.cos(a - ux * 0.4) * (r + 0.5);
    const spy = by + Math.sin(a - ux * 0.4) * (r + 0.5);
    px(ctx, spx, spy, '#ffd23f');
    px(ctx, spx, spy - 1, INK);
  }
  const wx = bx - ux * 2 * k;
  const wy = by - k;
  line(ctx, wx, wy, wx - 3 * k, wy + 2 * k, '#5a2fa8');
  line(ctx, wx, wy, wx + 3 * k, wy + 2 * k, '#5a2fa8');
  line(ctx, wx, wy, wx, wy + 3 * k, '#5a2fa8');
  if (uy >= -0.3) head();
  if (k < 1) return;
  if (mood === 'stir') {
    // About to wake: thick smoke billowing from its nose, with a spark in it now and then.
    for (let j = 0; j < 3; j++) {
      const t = (frame + j * 18 + index * 23) % 54;
      const s = t / 54;
      const r = s < 0.3 ? 1 : 2;
      // Out of the nostrils and up beside the head, never over its face.
      const side = ux > 0.3 ? 1 : ux < -0.3 ? -1 : j % 2 ? 1 : -1;
      const cx = sx + side * (3 + s * 5) + Math.sin(s * 5 + j) * 1.2;
      const cy = sy - 1 - s * 10;
      disc(ctx, cx, cy, r + 1, (_dx, _dy, d) => (d > r + 0.3 ? (s < 0.7 ? 'rgba(74,62,92,0.5)' : 'rgba(74,62,92,0.25)') : s < 0.5 ? '#ece8f4' : s < 0.75 ? '#bdb5d0' : 'rgba(189,181,208,0.5)'));
      if (j === 0 && s < 0.3 && (frame >> 2) % 3 === 0) px(ctx, cx, cy + 1, '#ff8a2a');
    }
  } else if (!awake) {
    // Snoring: z's float up, and smoke curls from its nose.
    for (let j = 0; j < 2; j++) {
      const t = (frame + j * 45 + index * 17) % 90;
      zee(ctx, hx + 4 + t / 12, hy - 8 - t / 7, t < 60 ? '#ffffff' : 'rgba(255,255,255,0.5)');
    }
    const t = (frame + index * 23) % 70;
    if (t < 42) {
      const s = t / 42;
      disc(ctx, sx + ux * (3 + s * 5), sy - 1 - s * 6, s < 0.5 ? 1 : 2, () => (s < 0.7 ? '#d8d2e6' : '#a49cb8'));
    }
  }
};

/** Dragon fire roaring down its lane, from `from` to `to` px in front of (x, y). */
const flames = (ctx: Ctx, x: number, y: number, ux: number, uy: number, from: number, to: number, r: number, frame: number) => {
  const len = to - from;
  // A glow on the ground under it.
  outlined(ctx, x + Math.min(ux * from, ux * to) - r, y + Math.min(uy * from, uy * to) - r, x + Math.max(ux * from, ux * to) + r, y + Math.max(uy * from, uy * to) + r, (px_, py_) => {
    const [d] = seg(px_, py_, x + ux * from, y + uy * from, x + ux * to, y + uy * to);
    return d <= r - 1 ? 'rgba(255,120,40,0.35)' : null;
  }, 'rgba(255,90,30,0.5)');
  for (let k = 0; k < 44; k++) {
    const along = from - 2 + ((frame * 1.4 + k * 9.3) % (len + 2));
    const life = (along - from) / len;
    const across = (hash(k, 3) - 0.5) * 2 * (1.5 + life * (r - 2)) + Math.sin(frame * 0.3 + k) * 0.8;
    const lift = life * 2;
    const c = life < 0.15 ? '#ffffff' : life < 0.35 ? '#fff3a8' : life < 0.6 ? '#ffd23f' : life < 0.85 ? '#ff8a2a' : '#e0413a';
    const s = life < 0.25 ? 2 : 3;
    px(ctx, x + ux * along - uy * across - s / 2, y + uy * along + ux * across - lift - s / 2, c, s, s);
  }
};

/** A puffy cloud from circles (dx, dy, r), dark and stormy, flashing when `flash`. */
const drawCloud = (ctx: Ctx, x: number, y: number, k: number, flash: boolean) => {
  const parts = [[-7, 1, 4], [-2, -2, 6], [5, -1, 5], [1, 2, 5], [9, 2, 3]].map(([dx, dy, r]) => [x + dx! * k, y + dy! * k, r! * k] as const);
  outlined(ctx, x - 12 * k, y - 9 * k, x + 13 * k, y + 8 * k, (px_, py_) => {
    if (!parts.some(([cx, cy, r]) => (px_ - cx) ** 2 + (py_ - cy) ** 2 <= (r + 0.4) ** 2)) return null;
    const dy = py_ - y;
    if (flash) return dy < -3 * k ? '#f4f0ff' : '#c9c2e8';
    // Lit along the top-left of each puff, dark underneath.
    if (parts.some(([cx, cy, r]) => (px_ - cx + 1.2) ** 2 + (py_ - cy + 1.6) ** 2 <= (r - 1.4) ** 2 && py_ - cy < -r * 0.45)) return '#9d97ba';
    return dy > 3 * k ? '#3a3654' : '#5d5878';
  });
  if (flash) {
    // A bolt crackling inside it.
    const zz = [[-2, -3], [1, -1], [-1, 0], [2, 3]];
    for (let i = 0; i < zz.length - 1; i++) line(ctx, x + zz[i]![0]! * k, y + zz[i]![1]! * k, x + zz[i + 1]![0]! * k, y + zz[i + 1]![1]! * k, '#ffd23f');
  }
};

/** A twister, `h` tall, its tip on (x, foot): striped grey, swaying, with bits flying round it. */
const drawTornado = (ctx: Ctx, x0: number, foot0: number, h: number, frame: number, index: number, still: boolean) => {
  const x = Math.round(x0);
  const foot = Math.round(foot0);
  const rows: [number, number][] = [];
  for (let i = 0; i < h; i++) {
    const k = 1 - i / h;
    // Narrowing to its tip, with ripples running down its sides.
    const rx = 1.5 + h * 0.34 * k ** 1.4 + (still ? 0 : Math.sin(i * 0.9 - frame * 0.25) * 0.7 * k);
    const sway = still ? 0 : Math.sin(frame * 0.09 + i * 0.22 + index) * 2 * (1 - k * 0.6);
    rows.push([x + sway, rx]);
  }
  const top = foot - h + 1;
  outlined(ctx, x - h, top, x + h, foot, (px_, py_) => {
    const i = py_ - top;
    const row = rows[i];
    if (!row) return null;
    const dx = px_ - row[0];
    if (Math.abs(dx) > row[1]) return null;
    // Stripes slanting across that run sideways, so it spins.
    const s = (((dx * 1.2 + i * 0.7 + (still ? 0 : frame * 0.5)) % 6) + 6) % 6;
    if (i < 2) return '#7d86a4';
    if (dx > row[1] * 0.45) return s < 2 ? '#b4bed6' : '#7d86a4';
    return s < 2 ? '#ffffff' : dx < -row[1] * 0.4 ? '#dfe5f2' : '#a8b3cc';
  });
  if (still) return;
  // Bits of grass and dirt caught in it.
  for (let j = 0; j < 3; j++) {
    const a = frame * 0.14 + j * 2.1 + index;
    const i = Math.round(h * 0.25 + j * h * 0.22);
    const row = rows[i]!;
    px(ctx, row[0] + Math.cos(a) * (row[1] + 2), top + i + Math.sin(a) * 1.5, j === 1 ? '#8a5634' : '#3fae5a', 2, 1);
  }
};

/**
 * A red boxing glove on a springy arm from a post, punching along (ux, uy): a padded fist
 * with the thumb on the upper side, a white cuff, knuckle creases at the front. `jab`
 * moves the glove along its arm (back to wind up, forward to punch).
 */
const drawGlove = (ctx: Ctx, x: number, y: number, ux: number, uy: number, k: number, jab: number) => {
  const nx = -uy;
  const ny = ux;
  // Which way across is "thumb side": the top of the screen, or the left going up or down.
  const s = Math.abs(ny) > 0.3 ? (ny > 0 ? 1 : -1) : nx > 0 ? 1 : -1;
  const cx = x + ux * jab;
  const cy = y + uy * jab;
  const to = (a: number, c: number): [number, number] => [cx + (ux * a + nx * s * c) * k, cy + (uy * a + ny * s * c) * k];
  // The metal plate it's bolted to, and the coiled spring out to the cuff.
  const bx = x - ux * 15 * k;
  const by = y - uy * 15 * k;
  const [ex, ey] = to(-6, 0);
  const pr = 1.6 * k;
  outlined(ctx, bx - pr, by - pr, bx + pr, by + pr, (X, Y) => (X - bx + Y - by < 0 ? '#c4cce0' : '#7d8aa8'));
  px(ctx, bx, by, '#3a3550');
  const al = Math.sqrt((ex - bx) ** 2 + (ey - by) ** 2);
  const coil = (t: number, lift: number): [number, number] => {
    const z = Math.sin(t * al * 1.6) * 2.6 * k;
    return [bx + (ex - bx) * t + nx * s * z - lift, by + (ey - by) * t + ny * s * z - lift];
  };
  for (const [lift, c] of [
    [-0.5, INK],
    [0.5, INK],
    [0, '#e6ecf5'],
  ] as const) {
    let [lx, ly] = coil(0, lift);
    for (let t = 0.02; t <= 1.001; t += 0.02) {
      const [qx, qy] = coil(t, lift);
      line(ctx, lx, ly, qx, qy, c);
      [lx, ly] = [qx, qy];
    }
  }
  const box = 10 * k;
  outlined(ctx, cx - box, cy - box, cx + box, cy + box, (X, Y) => {
    const dx = (X - cx) / k;
    const dy = (Y - cy) / k;
    const a = dx * ux + dy * uy;
    const c = (dx * nx + dy * ny) * s;
    const lit = dx + dy < -3;
    const dark = dx + dy > 3.5;
    if (a >= -6.8 && a <= -2.8 && Math.abs(c - 0.2) <= 4.6) {
      // The cuff, laced up the middle.
      if (Math.abs(c - 0.2) < 0.6 && Math.round(a) % 2 === 0) return '#e0413a';
      return a < -5.8 ? '#c4cce0' : dark ? '#d6dcec' : '#ffffff';
    }
    const fist = ((a - 0.6) / 4.6) ** 2 + ((c - 0.6) / 5) ** 2 <= 1;
    const knuckle = [-1.8, 0.6, 3].some((kc) => (a - 4.2) ** 2 + (c - kc) ** 2 <= 1.7 ** 2);
    if (fist || knuckle) return lit ? '#ff8a7a' : dark ? '#b8283a' : '#e0413a';
    if (((a - 0.6) / 3.4) ** 2 + ((c + 4.7) / 2.2) ** 2 <= 1) return lit ? '#ff8a7a' : '#e0413a';
    return null;
  });
  // The thumb's seam, the creases between the fingers and a shine.
  line(ctx, ...to(-2, -3), ...to(2.6, -3), '#7a1020');
  line(ctx, ...to(2.6, -3), ...to(3.6, -2.4), INK);
  for (const c of [-0.6, 1.8]) line(ctx, ...to(3.2, c), ...to(5.2, c), '#9a1f30');
  const [hx, hy] = to(0, -0.5);
  px(ctx, hx - 1.5 * k, hy - 1.5 * k, '#ffd0d0', k < 1 ? 1 : 2, 1);
};

/**
 * A desk fan on a stand facing (ux, uy): a round cage turned that way, blades spinning in
 * it, the motor behind and puffs of air in front. Its foot is on (x, foot).
 */
const drawFan = (ctx: Ctx, x: number, foot: number, ux: number, uy: number, k: number, spin: number, frame: number) => {
  const R = 6 * k;
  const cy = foot - Math.round(9 * k);
  const cx = x + ux * 1.5 * k;
  const rx = R * (0.55 + 0.45 * Math.abs(uy));
  // The base and the neck up to the cage.
  outlined(ctx, x - 6 * k, cy, x + 6 * k, foot + 2 * k, (X, Y) => {
    const dx = X - x;
    const dy = Y - foot;
    if ((dx / (5 * k)) ** 2 + (dy / (1.9 * k)) ** 2 <= 1) return dy < 0 ? '#e6ecf5' : '#9aa6bd';
    if (Math.abs(dx) <= 1 && Y > cy && Y < foot) return dx < 0 ? '#e6ecf5' : '#9aa6bd';
    return null;
  });
  const motor = () => {
    const mx = x - ux * 3.5 * k;
    const my = cy - uy * 2 * k;
    outlined(ctx, mx - 4, my - 4, mx + 4, my + 4, (X, Y) => {
      const d = Math.sqrt((X - mx) ** 2 + (Y - my) ** 2);
      return d <= 2.8 * k + 0.3 ? (X - mx + Y - my < -1 ? '#ffffff' : '#c4cce0') : null;
    });
  };
  if (uy >= -0.3) motor();
  // The cage: a rim, blades turning, a ring of grille and a yellow hub.
  outlined(ctx, cx - R - 1, cy - R - 1, cx + R + 1, cy + R + 1, (X, Y) => {
    const ex = (X - cx) / (rx + 0.4);
    const ey = (Y - cy) / (R + 0.4);
    const d = Math.sqrt(ex * ex + ey * ey);
    if (d > 1) return null;
    if (d > 0.8) return ex + ey < -0.4 ? '#ffffff' : '#c4cce0';
    if (d < 0.24) return '#ffd23f';
    const a = Math.atan2(ey, ex) + spin;
    const blade = Math.sin(a * 3 + d * 1.6) > 0.05;
    if (Math.abs(d - 0.58) < 0.07 && !blade) return '#9aa6bd';
    return blade ? (ex + ey < -0.2 ? '#9fd8ff' : '#4f8dff') : '#24304e';
  });
  if (uy < -0.3) motor();
  if (k < 1) return;
  // Puffs of air leaving the front, bowed the way it blows.
  const vx = -uy;
  const vy = ux;
  for (let j = 0; j < 2; j++) {
    const along = R + 2 + j * 3 + ((frame >> 3) % 2);
    for (let i = -2; i <= 2; i++) {
      const a = along - i * i * 0.35;
      px(ctx, cx + ux * a + vx * i * 1.2, cy + uy * a * 0.8 + vy * i * 1.2, j ? 'rgba(255,255,255,0.55)' : '#ffffff');
    }
  }
};


// ---- ground things ----

type Opts = { frame: number; turn: number; broken: number[]; index: number; pip: boolean; level: Level | null; glide?: number };

/**
 * Where a moving thing is drawn: on its spot for this turn, or part of the way there
 * from last turn's spot while it glides over (`glide` runs 0 to 1 after a turn ends).
 */
const seat = (p: Prop, turn: number, glide = 1) => posAt(p, turn > 0 && glide < 1 ? turn - 1 + glide : turn);

const drawGroundThing = (ctx: Ctx, p: Prop, o: Opts) => {
  const { frame } = o;
  const spec = PROP_SPECS[p.kind];
  // A pip is 16 across: big patches are drawn smaller to fit.
  const fit = (r: number) => (o.pip ? Math.min(r, 7) : r);
  const [ux, uy] = unit(p);
  switch (p.kind) {
    case 'mud': {
      const r = fit(spec.pad?.r ?? 11);
      patch(ctx, p.x, p.y, r, '#3a2414', '#6b4426', '#4e2f1a', '#8a5a34', 0.18);
      // A bubble rises now and then and pops.
      const t = (frame + o.index * 37) % 90;
      if (!o.pip && t < 24) {
        const bx = p.x + ((o.index * 5) % 7) - 3;
        const by = p.y + 2 - t / 8;
        px(ctx, bx, by, t < 20 ? '#a87a4e' : '#c9a27a', t < 20 ? 2 : 1, t < 20 ? 2 : 1);
      }
      break;
    }
    case 'lava': {
      // A jagged fissure split into the grass: a zig-zag of charred broken edges, the
      // far wall lit orange, molten rock glowing and churning in the bottom, embers and
      // smoke rising out of it.
      const half = o.pip ? 7 : (spec.doom?.bar ?? 12);
      const k = o.pip ? 0.8 : 1;
      const nx = -uy;
      const ny = ux;
      const zig: [number, number][] = [];
      for (let i = 0, n = Math.round((half * 2) / 3); i <= n; i++) {
        const t = -half + (i * half * 2) / n;
        const j = (i % 2 ? 1.1 : -1.1) * k + (hash(i + 3, o.index) - 0.5) * 0.6;
        zig.push([p.x + ux * t + nx * j, p.y + uy * t + ny * j]);
      }
      const near = (X: number, Y: number): [number, number, number] => {
        let best: [number, number, number] = [99, 0, 0];
        for (let i = 0; i < zig.length - 1; i++) {
          const [d, t] = seg(X, Y, zig[i]![0], zig[i]![1], zig[i + 1]![0], zig[i + 1]![1]);
          if (d < best[0]) best = [d, (i + t) / (zig.length - 1), zig[i]![1] + (zig[i + 1]![1] - zig[i]![1]) * t];
        }
        return best;
      };
      const pad = half + 6;
      const churn = o.pip ? 0 : frame * 0.08;
      for (let Y = Math.floor(p.y - pad); Y <= p.y + pad; Y++)
        for (let X = Math.floor(p.x - pad); X <= p.x + pad; X++) {
          const [d, t, ly] = near(X, Y);
          // Wide in the middle, pinching shut at the ends, with ragged edges.
          const w = (2.1 - Math.abs(t - 0.5) * 2.4) * k + (hash(X, Y) - 0.5) * 0.7;
          if (d > w + 2.4) continue;
          if (d > w + 1.2) {
            if (hash(X + 5, Y) < 0.55) px(ctx, X, Y, 'rgba(40,20,10,0.4)');
            continue;
          }
          if (d > w) {
            px(ctx, X, Y, hash(X, Y + 9) < 0.3 ? '#2a1410' : INK);
            continue;
          }
          // Inside: the far (upper) wall lit by the glow, then the molten floor.
          if (Y < ly - w * 0.35 && d > w - 1.4) {
            px(ctx, X, Y, '#8a2a10');
            continue;
          }
          const heat = d / Math.max(0.6, w) + Math.sin(t * 9 - churn * 3) * 0.18;
          px(ctx, X, Y, heat < 0.3 ? '#fff3a8' : heat < 0.55 ? '#ffd23f' : heat < 0.8 ? '#ff8a2a' : '#e0413a');
        }
      if (o.pip) break;
      // Embers and wisps of smoke rising.
      for (let e = 0; e < 4; e++) {
        const life = ((frame + e * 23 + o.index * 11) % 70) / 70;
        const t = (hash(e, o.index + Math.floor((frame + e * 23) / 70)) - 0.5) * half * 1.4;
        const ex = p.x + ux * t + Math.sin(life * 6 + e) * 1.2;
        const ey = p.y + uy * t - life * 14;
        if (e % 2) px(ctx, ex, ey, life < 0.4 ? '#ffd23f' : life < 0.75 ? '#ff8a2a' : '#8a2a10');
        else if (life > 0.15) disc(ctx, ex, ey - 2, life < 0.55 ? 1 : 0, () => (life < 0.6 ? 'rgba(120,110,120,0.55)' : 'rgba(160,150,160,0.35)'));
      }
      deadly(ctx, p.x, p.y, spec.doom?.r ?? 3, frame, true, ux, uy, spec.doom?.bar ?? 12);
      break;
    }
    case 'arrow': {
      const r = 6;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const edge = Math.abs(dx) === r || Math.abs(dy) === r;
          px(ctx, p.x + dx, p.y + dy, edge ? INK : dx + dy < -6 ? '#c9bcb8' : '#8d8199');
        }
      const glow = !o.pip && (frame >> 4) % 2 === 0;
      arrow(ctx, p.x + 0.5, p.y + 0.5, ux, uy, 3, glow ? '#fff3a8' : '#ffd23f', 2);
      break;
    }
    case 'trapdoor': {
      const r = 7;
      const open = o.turn % 2 === 1;
      // Opening next turn: the doors rattle open a crack now and then.
      const rattle = !o.pip && !!o.level && comesNext(o.level, o.turn) && (frame + o.index * 17) % 50 < 8 && (frame >> 1) % 2 === 0;
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const edge = Math.abs(dx) === r || Math.abs(dy) === r;
          if (edge) px(ctx, p.x + dx, p.y + dy, INK);
          else if (open) px(ctx, p.x + dx, p.y + dy, dy < -r + 3 ? '#2a1630' : '#120a18');
          else if (rattle && Math.abs(dx) <= 1) px(ctx, p.x + dx, p.y + dy, '#120a18');
          else px(ctx, p.x + dx, p.y + dy, dx === 0 ? '#5e3820' : (dy + r) % 4 === 0 ? '#8a5634' : dx < 0 ? '#c98a55' : '#a0683a');
        }
      if (open) {
        // The two doors hang open at the sides.
        px(ctx, p.x - r - 2, p.y - r, '#a0683a', 2, r * 2 + 1);
        px(ctx, p.x + r + 1, p.y - r, '#a0683a', 2, r * 2 + 1);
      } else {
        px(ctx, p.x - 3, p.y - 1, '#ffd23f', 2, 2);
        px(ctx, p.x + 2, p.y - 1, '#ffd23f', 2, 2);
      }
      if (!o.pip) deadly(ctx, p.x, p.y, spec.doom?.r ?? 7, frame, open);
      break;
    }
    case 'portal': {
      const r = 6;
      const spin = frame * 0.12 + o.index * 1.7;
      disc(ctx, p.x, p.y, r, (dx, dy, d) => {
        if (d > r - 0.8) return INK;
        if (d > r - 2) return '#7b3fe4';
        const a = Math.atan2(dy, dx) + spin - d * 0.6;
        return Math.sin(a * 2) > 0.3 ? '#d5abff' : d < 2 ? '#14061f' : '#3a1466';
      });
      if (!o.pip && (frame + o.index * 20) % 40 < 20) px(ctx, p.x + Math.cos(spin) * (r + 2), p.y + Math.sin(spin) * (r + 2), '#f6ecff');
      break;
    }
    case 'blackhole': {
      const pull = spec.pad?.r ?? 34;
      if (!o.pip) {
        // Where its pull reaches: a faint ring of dust drifting inwards.
        for (let k = 0; k < 18; k++) {
          const a = (k / 18) * Math.PI * 2 + frame * 0.004;
          const rr = pull - ((frame * 0.25 + k * 7) % (pull - 8));
          px(ctx, p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr, 'rgba(213,171,255,0.6)');
        }
      }
      const spin = frame * 0.08;
      disc(ctx, p.x, p.y, 8, (dx, dy, d) => {
        if (d < 4.5) return '#05020a';
        const a = Math.atan2(dy, dx) + spin;
        if (d < 6.5) return Math.sin(a * 3) > 0 ? '#ff9df0' : '#8a55e0';
        return d < 7.5 ? '#3a1466' : null;
      });
      px(ctx, p.x - 1, p.y - 1, '#2a1046', 2, 2);
      if (!o.pip) deadly(ctx, p.x, p.y, spec.doom?.r ?? 5, frame, true);
      break;
    }
    case 'ufo': {
      // The patch of light under the beam. The saucer itself stands with the slimes.
      if (o.pip) break;
      const r = spec.doom?.r ?? 12;
      disc(ctx, p.x, p.y, r, () => 'rgba(182,255,154,0.28)');
      deadly(ctx, p.x, p.y, r, frame, true);
      break;
    }
    case 'cannon': {
      // Chevrons on the ground ahead show where it fires; then a big wheel, a black
      // barrel with a gold muzzle, and a puff of smoke now and then.
      if (!o.pip) {
        const step = (frame * 0.2) % 5;
        for (let k = 0; k < 3; k++) {
          const a = 14 + k * 5 + step;
          const cx = p.x + ux * a;
          const cy = p.y + uy * a;
          const c = k === 2 ? 'rgba(255,210,63,0.45)' : 'rgba(255,210,63,0.8)';
          line(ctx, cx, cy, cx - ux * 2 - uy * 3, cy - uy * 2 + ux * 3, c);
          line(ctx, cx, cy, cx - ux * 2 + uy * 3, cy - uy * 2 - ux * 3, c);
        }
        shadow(ctx, p.x, p.y + 5, 7);
      }
      const len = o.pip ? 5 : 9;
      const bx = p.x - ux * 2;
      const by = p.y - uy * 2 - (o.pip ? 0 : 2);
      line(ctx, bx, by, bx + ux * len, by + uy * len, INK, o.pip ? 6 : 8);
      line(ctx, bx, by, bx + ux * len, by + uy * len, '#3a3550', o.pip ? 4 : 6);
      line(ctx, bx - uy * 1.5 - ux, by + ux * 1.5 - 2 + (o.pip ? 1 : 0), bx + ux * (len - 1) - uy * 1.5, by + uy * (len - 1) + ux * 1.5 - 2 + (o.pip ? 1 : 0), '#7d77a0', 1);
      disc(ctx, bx + ux * (len + 1), by + uy * (len + 1), o.pip ? 2 : 3, (_dx, _dy, d) => (d > (o.pip ? 1.4 : 2.3) ? '#ffd23f' : '#05020a'));
      // The wheel, in front of the barrel.
      const wx = p.x - uy * 3;
      const wy = p.y + (o.pip ? 3 : 2) + ux * 1;
      const wr = o.pip ? 3 : 4;
      disc(ctx, wx, wy, wr, (dx, dy, d) => (d > wr - 0.8 ? INK : d < 1.2 ? '#ffd23f' : dx === 0 || dy === 0 ? '#5e3820' : '#c98a55'));
      const t = (frame + o.index * 29) % 90;
      if (!o.pip && t < 30)
        for (let k = 0; k < 3; k++) {
          const a = len + 4 + t / 4 + k * 2;
          disc(ctx, bx + ux * a + (k - 1) * uy * 2, by + uy * a - (k - 1) * ux * 2 - t / 8, t < 20 ? 2 : 1, () => (t < 20 ? '#f0ecf8' : '#c6bfd8'));
        }
      break;
    }
    case 'log': {
      const half = o.pip ? 6 : (spec.bar?.half ?? 14);
      for (const [r, c] of [
        [4, INK],
        [3, '#8a5634'],
      ] as const)
        for (let t = -half; t <= half; t++) disc(ctx, p.x + ux * t, p.y + uy * t, r, () => c);
      // Bark lines along the top, rings at both ends.
      for (let t = -half; t <= half; t += 2) px(ctx, p.x + ux * t - 1, p.y + uy * t - 2, (t / 2) % 2 === 0 ? '#c98a55' : '#a86e40');
      for (const s of [-1, 1])
        disc(ctx, p.x + ux * half * s, p.y + uy * half * s, 3, (_dx, _dy, d) => (d > 2.4 ? '#5e3820' : d > 1.2 ? '#e8bd85' : '#a9743f'));
      break;
    }
    case 'dragon': {
      // Its fire lane: ablaze on turns 2 and 4, dotted faintly while it sleeps.
      if (o.pip) break;
      const doom = spec.doom;
      if (!doom) break;
      const live = o.turn % 2 === 1;
      const ahead = doom.ahead ?? 0;
      const bar = doom.bar ?? 0;
      if (live) flames(ctx, p.x, p.y, ux, uy, 8, ahead + bar, doom.r, frame);
      deadly(ctx, p.x + ux * ahead, p.y + uy * ahead, doom.r, frame, live, ux, uy, bar);
      break;
    }
    case 'cloud': {
      // Its shadow is where lightning strikes; an arrow shows where it drifts next.
      if (o.pip) break;
      const at = seat(p, o.turn, o.glide);
      const next = posAt(p, o.turn + 1);
      const r = spec.doom?.r ?? 9;
      disc(ctx, at.x, at.y, r, () => 'rgba(20,16,50,0.3)');
      dotArrow(ctx, at.x, at.y, next.x, next.y, frame);
      deadly(ctx, at.x, at.y, r, frame, true);
      break;
    }
    case 'tornado': {
      // Where it flings (a swirl on the grass) and an arrow to where it goes next.
      if (o.pip) break;
      const at = seat(p, o.turn, o.glide);
      const next = posAt(p, o.turn + 1);
      const r = spec.fling?.r ?? 12;
      const spin = frame * 0.06;
      for (let k = 0; k < 3; k++)
        for (let i = 0; i < 14; i++) {
          const a = spin + (k * Math.PI * 2) / 3 + i * 0.16;
          const rr = r - i * 0.45;
          px(ctx, at.x + Math.cos(a) * rr, at.y + Math.sin(a) * rr, i < 7 ? 'rgba(240,244,255,0.85)' : 'rgba(240,244,255,0.4)');
        }
      ring(ctx, at.x, at.y, r, 'rgba(240,244,255,0.45)', frame);
      dotArrow(ctx, at.x, at.y, next.x, next.y, frame);
      break;
    }
    case 'fan': {
      // Wind streaming over the grass in its beam, away from the fan the way it blows:
      // wavy streaks, faint as they set off, bright at their heads, fading at the end.
      if (o.pip) break;
      const beam = spec.beam;
      if (!beam) break;
      const grass = (X: number, Y: number) => {
        if (!o.level) return true;
        const ch = o.level.shape[Math.floor(Y / CELL)]?.[Math.floor(X / CELL)];
        return ch === '#' || ch === '%';
      };
      const run = beam.len - 8;
      for (let k = 0; k < 9; k++) {
        const across = ((((k * 5) % 9) - 4) / 4) * (beam.half - 2);
        const head = 8 + ((frame * 0.8 + k * 13) % run);
        const fade = head > beam.len - 10 ? 0.45 : 1;
        for (let i = 0; i < 11; i++) {
          const a = head - i;
          if (a < 7) break;
          const c = across + Math.sin(a * 0.4 + k * 2) * 1.3;
          const X = Math.round(p.x + ux * a - uy * c);
          const Y = Math.round(p.y + uy * a + ux * c);
          if (!grass(X, Y)) continue;
          const alpha = (i < 4 ? 1 : i < 8 ? 0.65 : 0.3) * fade;
          px(ctx, X, Y + 1, `rgba(18,40,30,${(alpha * 0.3).toFixed(2)})`);
          px(ctx, X, Y, `rgba(255,255,255,${alpha.toFixed(2)})`);
        }
      }
      break;
    }
    default:
      break;
  }
};

// ---- standing things ----

const drawStandingThing = (ctx: Ctx, p: Prop, o: Opts) => {
  const { frame } = o;
  const broken = o.broken.includes(o.index);
  // Where the bottom row of the sprite goes: `off` below its middle, or the bottom of a pip.
  const base = (off: number) => (o.pip ? 15 : p.y + off);
  const foot = o.pip ? 13 : p.y;
  const x = p.x;
  switch (p.kind) {
    case 'mushroom': {
      if (!o.pip) shadow(ctx, x, foot + 6, 8);
      // It squashes down and springs back now and then.
      const squash = !o.pip && (frame + o.index * 31) % 100 < 5 ? 1 : 0;
      drawMushroom(ctx, x, base(6), o.pip, squash);
      break;
    }
    case 'pin':
      if (!o.pip) shadow(ctx, x, foot + 4, broken ? 8 : 4);
      stand(ctx, broken ? PIN_DOWN : PIN, x, base(4), PIN_C);
      break;
    case 'magnet': {
      if (!o.pip) {
        shadow(ctx, x, foot + 4, 6);
        // Its pull, as rings closing in on it.
        const reach = PROP_SPECS.magnet.pad?.r ?? 40;
        const rr = reach - ((frame * 0.5 + o.index * 9) % (reach - 8));
        for (let k = 0; k < 40; k++) {
          if (k % 4 > 1) continue;
          const a = (k / 40) * Math.PI * 2;
          px(ctx, x + Math.cos(a) * rr, p.y + Math.sin(a) * rr, `rgba(255,154,164,${(0.7 * (1 - rr / reach)).toFixed(2)})`);
        }
      }
      stand(ctx, MAGNET, x, base(4), MAGNET_C);
      break;
    }
    case 'fan': {
      const [ux, uy] = unit(p);
      if (!o.pip) shadow(ctx, x, foot + 3, 6);
      // Face-on in a pip, so its blades show.
      const [fx, fy] = o.pip ? [0, 1] : [ux, uy];
      drawFan(ctx, x, o.pip ? 14 : foot + 1, fx, fy, o.pip ? 0.85 : 1, o.pip ? 0.3 : frame * 0.19, frame);
      break;
    }
    case 'glove': {
      const [ux, uy] = unit(p);
      if (!o.pip) shadow(ctx, x, foot + 4, 6);
      // A wind-up and a jab now and then: ready to punch.
      const t = (frame + o.index * 37) % 110;
      const jab = o.pip ? 0 : t < 8 ? -(t / 8) * 1.5 : t < 12 ? 2.5 : t < 19 ? (2.5 * (19 - t)) / 7 : 0;
      drawGlove(ctx, o.pip ? x + 1.5 : x, o.pip ? 8.5 : p.y, ux, uy, o.pip ? 0.78 : 1.1, jab);
      if (!o.pip && t >= 8 && t < 14)
        for (const c of [-3, 0, 3]) {
          const sx = x + ux * (8 + Math.abs(c) * -0.3) - uy * c;
          const sy = p.y + uy * (8 + Math.abs(c) * -0.3) + ux * c;
          line(ctx, sx, sy, sx + ux * 2, sy + uy * 2, '#ffffff');
        }
      break;
    }
    case 'ufo': {
      const bob = o.pip ? 0 : Math.round(Math.sin(frame * 0.06 + o.index) * 1.5);
      const sy = o.pip ? 6 : p.y - 26 + bob;
      if (!o.pip) {
        // The beam, wider at the ground.
        for (let yy = sy + 3; yy < p.y + 8; yy++) {
          const k = (yy - sy) / (p.y + 8 - sy);
          const w = Math.round(4 + k * 10);
          ctx.fillStyle = (yy + (frame >> 2)) % 4 === 0 ? 'rgba(220,255,200,0.35)' : 'rgba(182,255,154,0.18)';
          ctx.fillRect(Math.round(x) - w, yy, w * 2, 1);
        }
      }
      // The saucer: a dome, a wide rim, lights that run round it.
      for (let dy = -4; dy <= 4; dy++)
        for (let dx = -9; dx <= 9; dx++) {
          const rim = (dx * dx) / 81 + (dy * dy) / 9;
          const dome = (dx * dx) / 16 + ((dy + 3) * (dy + 3)) / 9;
          let c: string | null = null;
          if (rim <= 1 && dy >= -1) c = rim > 0.7 ? INK : dy <= 0 ? '#e6ecf5' : '#9aa6bd';
          if (dome <= 1 && dy < 0) c = dome > 0.6 ? INK : dx + dy < -3 ? '#e8fffb' : '#9cf3e3';
          if (c) px(ctx, x + dx, sy + dy, c);
        }
      for (let k = 0; k < 5; k++) {
        const lit = (k + (frame >> 3)) % 5 === 0 || o.pip;
        px(ctx, x - 6 + k * 3, sy + 1, lit ? '#ffd23f' : '#ff7a3a');
      }
      break;
    }
    case 'dragon': {
      const [ux, uy] = unit(p);
      if (!o.pip) shadow(ctx, x, foot + 3, 9);
      const mood = o.pip || !o.level ? 'sleep' : o.turn % 2 === 1 ? 'awake' : comesNext(o.level, o.turn) ? 'stir' : 'sleep';
      drawDragon(ctx, x, o.pip ? 11 : p.y, ux, uy, o.pip ? 0.75 : 1, mood, frame, o.index);
      break;
    }
    case 'cloud': {
      // A storm cloud floating high over its shadow, raining a little, flashing now and then.
      const bob = o.pip ? 0 : Math.round(Math.sin(frame * 0.05 + o.index) * 1.5);
      const cy = o.pip ? 6 : p.y - 24 + bob;
      const t = (frame + o.index * 53) % 110;
      const flash = !o.pip && (t < 3 || (t >= 6 && t < 9));
      if (!o.pip)
        for (let k = 0; k < 7; k++) {
          const dx = ((k * 5) % 15) - 7;
          const dy = (frame * 1.5 + k * 11) % (p.y - cy - 4);
          px(ctx, x + dx, cy + 5 + dy, 'rgba(159,216,255,0.75)', 1, 2);
        }
      drawCloud(ctx, x, cy, o.pip ? 0.6 : 1, flash);
      if (o.pip) {
        line(ctx, 8, 10, 6, 13, '#ffd23f');
        line(ctx, 6, 13, 9, 13, '#ffd23f');
        line(ctx, 9, 13, 7, 15, '#ffd23f');
      }
      break;
    }
    case 'tornado':
      if (!o.pip) shadow(ctx, x, foot + 1, 5);
      drawTornado(ctx, x, o.pip ? 15 : p.y + 2, o.pip ? 15 : 26, frame, o.index, o.pip);
      break;
    default:
      break;
  }
};

/** Kinds drawn standing, sorted with the slimes. */
const STANDING: readonly ThingKind[] = ['mushroom', 'magnet', 'fan', 'glove', 'ufo', 'pin', 'dragon', 'cloud', 'tornado'];
const isStanding = (k: ThingKind) => STANDING.includes(k);

/** The edge of the island as it stands, for the tide's foam. */
const coast = (level: Level, gone: number[] | undefined): [number, number, number, number][] => {
  const live = (r: number, c: number) => (level.shape[r]?.[c] === '#' || level.shape[r]?.[c] === '%') && !gone?.includes(r * COLS + c);
  const out: [number, number, number, number][] = [];
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++) {
      if (!live(r, c)) continue;
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) if (!live(r + dr, c + dc)) out.push([r, c, dr, dc]);
    }
  return out;
};

/** The ground as it stands (1 = island), kept for the last few shapes drawn. */
const masks = new Map<string, Uint8Array>();
const maskOf = (level: Level, gone: number[] | undefined): Uint8Array => {
  const key = `${level.shape.join('/')}|${(gone ?? []).join(',')}`;
  const hit = masks.get(key);
  if (hit) return hit;
  const m = liveMask(level.shape, gone ?? []);
  if (masks.size > 8) masks.clear();
  masks.set(key, m);
  return m;
};
const onMask = (m: Uint8Array, x: number, y: number) => x >= 0 && y >= 0 && x < BOARD_W && y < BOARD_H && m[y * BOARD_W + x] === 1;

/** How far each pixel of a mask is from its edge (a two-pass chamfer), kept per mask. */
const dists = new WeakMap<Uint8Array, Float32Array>();
const distOf = (m: Uint8Array): Float32Array => {
  const hit = dists.get(m);
  if (hit) return hit;
  const W = BOARD_W;
  const H = BOARD_H;
  const dist = new Float32Array(W * H);
  for (let i = 0; i < dist.length; i++) dist[i] = m[i] ? 1e6 : 0;
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : dist[y * W + x]!);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      if (m[y * W + x]) dist[y * W + x] = Math.min(at(x, y), at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.414, at(x + 1, y - 1) + 1.414);
  for (let y = H - 1; y >= 0; y--)
    for (let x = W - 1; x >= 0; x--)
      if (m[y * W + x]) dist[y * W + x] = Math.min(at(x, y), at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.414, at(x - 1, y + 1) + 1.414);
  dists.set(m, dist);
  return dist;
};

/**
 * The tide: the sea lapping in over the edge cells, which are the next to sink. Clear
 * blue water washes in from the sea side and back, wave lines rolling in under a line
 * of foam, and the coast itself is a blue waterline instead of a dark rim. On a turn
 * they sink after (2 and 4), the deadly outline runs round the inside of that band.
 */
const drawTide = (ctx: Ctx, level: Level, frame: number, turn: number, gone: number[] | undefined) => {
  const sides = coast(level, gone);
  const m = maskOf(level, gone);
  const dist = distOf(m);
  const band = new Set(sides.map(([r, c]) => r * COLS + c));
  const live = (r: number, c: number) => (level.shape[r]?.[c] === '#' || level.shape[r]?.[c] === '%') && !gone?.includes(r * COLS + c);
  const sinks = turn % 2 === 1;
  for (const cell of band) {
    const r = Math.floor(cell / COLS);
    const c = cell % COLS;
    for (let j = 0; j < CELL; j++)
      for (let i = 0; i < CELL; i++) {
        const x = c * CELL + i;
        const y = r * CELL + j;
        // How far in from the sea this pixel is.
        const s = dist[y * BOARD_W + x]!;
        if (s <= 0) continue;
        // The waterline: blue instead of the island's dark rim, foam flecks running along it.
        if (s < 1.5) {
          px(ctx, x, y, hash(x, y + (frame >> 3)) < 0.3 ? '#e6f6ff' : '#2f7fd8');
          continue;
        }
        // How far the water reaches in just now: it laps in and out, in waves along the coast.
        const along = (x + y) * 0.13 + (x - y) * 0.05;
        const reach = 4 + 3 * (0.5 + 0.5 * Math.sin(frame * 0.05 - along));
        if (s < reach - 1) {
          // Wavy, broken wave lines rolling in towards the grass.
          const ph = (((s + Math.sin(along * 3) * 0.7 - frame * 0.04) % 4) + 4) % 4;
          const wave = ph < 0.8 && hash(Math.round(along * 4), Math.floor(s)) < 0.75;
          px(ctx, x, y, wave ? 'rgba(160,214,255,0.85)' : s < 3 ? 'rgba(36,118,218,0.72)' : 'rgba(52,140,236,0.6)');
        } else if (s < reach) px(ctx, x, y, hash(x * 3, y + (frame >> 2)) < 0.7 ? 'rgba(244,252,255,0.95)' : 'rgba(120,196,255,0.8)');
        else px(ctx, x, y, 'rgba(60,140,235,0.22)');
      }
  }
  // Spray just off the coast: light flecks on the sea side of the waterline.
  for (const [r, c, dr, dc] of sides)
    for (let k = 0; k < CELL; k += 2) {
      if ((k + r * 3 + c * 5 + (frame >> 3)) % 6 > 1) continue;
      const x = dc === 0 ? c * CELL + k : dc < 0 ? c * CELL : c * CELL + CELL - 1;
      const y = dr === 0 ? r * CELL + k : dr < 0 ? r * CELL : r * CELL + CELL - 1;
      if (onMask(m, x, y)) px(ctx, x + dc, y + dr, 'rgba(200,236,255,0.85)');
    }
  // The inner side of the band: where it meets grass that stays.
  for (const cell of band) {
    const r = Math.floor(cell / COLS);
    const c = cell % COLS;
    for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      if (!live(r + dr, c + dc) || band.has((r + dr) * COLS + c + dc)) continue;
      for (let k = 0; k < CELL; k++) {
        const x = dc === 0 ? c * CELL + k : dc < 0 ? c * CELL : c * CELL + CELL - 1;
        const y = dr === 0 ? r * CELL + k : dr < 0 ? r * CELL : r * CELL + CELL - 1;
        doomDot(ctx, x, y, x + y, frame, sinks);
      }
    }
  }
};

type JellyArt = { base: HTMLCanvasElement; mask: HTMLCanvasElement; shine: HTMLCanvasElement; glints: [number, number][] };
const jellies = new Map<string, JellyArt>();

/** Builds jelly day's top once per island shape: see drawJelly. */
const jellyArt = (level: Level, gone: number[] | undefined): JellyArt | null => {
  const key = `${level.shape.join('/')}|${(gone ?? []).join(',')}`;
  const hit = jellies.get(key);
  if (hit) return hit;
  const W = BOARD_W;
  const H = BOARD_H;
  const make = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return c;
  };
  const base = make();
  const mask = make();
  const shine = make();
  const b = base.getContext('2d');
  const mk = mask.getContext('2d');
  if (!b || !mk) return null;
  const m = maskOf(level, gone);
  const dist = distOf(m);
  const glints: [number, number][] = [];
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const d = dist[y * W + x]!;
      if (d < 1.5) continue;
      // Cracked cells stay see-through, so their cracks still show.
      const cracked = level.shape[Math.floor(y / CELL)]?.[Math.floor(x / CELL)] === '%';
      const a = cracked ? 0.55 : 1;
      let rgb: [number, number, number];
      if (d < 2.5) rgb = [176, 30, 84];
      else if (d < 5 && onMask(m, x + 4, y + 4) && !onMask(m, x - 4, y - 4)) rgb = d < 3.8 ? [255, 244, 248] : [255, 168, 198];
      else if (d < 6 && !onMask(m, x, y + 5)) rgb = d < 3.5 ? [255, 150, 186] : [255, 120, 160];
      else {
        // Thicker jelly is deeper red, the way light gets through less of it.
        const t = Math.min(1, (d - 2.5) / 16);
        rgb = [Math.round(255 - 30 * t), Math.round(112 - 66 * t), Math.round(152 - 52 * t)];
        // A faint ripple following the shape, like jelly from a mould.
        if (Math.abs(d - 9) < 0.5 || Math.abs(d - 17) < 0.5) rgb = [rgb[0] - 18, rgb[1] - 16, rgb[2] - 10];
      }
      b.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
      b.fillRect(x, y, 1, 1);
      mk.fillStyle = '#000';
      mk.fillRect(x, y, 1, 1);
      if (d > 10 && x % 30 === (Math.floor(y / 30) * 13) % 30 && y % 30 === 12 && hash(x, y) < 0.8) glints.push([x, y]);
    }
  const art = { base, mask, shine, glints };
  if (jellies.size > 8) jellies.clear();
  jellies.set(key, art);
  return art;
};

/**
 * Jelly day: the island's top is see-through strawberry jelly. Deep red where it's
 * thick, pale where it's thin, a glossy rim along the top-left, light glowing through
 * the near edge, white glints that wobble, and a shine sweeping across now and then.
 */
const drawJelly = (ctx: Ctx, level: Level, frame: number, gone: number[] | undefined) => {
  const art = jellyArt(level, gone);
  if (!art) return;
  ctx.drawImage(art.base, 0, 0);
  // Glossy glints: a soft oval of reflected light with a bright core and a dot beside
  // it, squashing and stretching as the jelly wobbles.
  art.glints.forEach(([gx, gy], i) => {
    const wob = Math.sin(frame * 0.08 + i * 1.7);
    const rx = 5.5 + wob * 1.2;
    const ry = 1.9 - wob * 0.4;
    const y0 = gy - Math.round(wob);
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -7; dx <= 7; dx++) {
        if ((dx / rx) ** 2 + (dy / ry) ** 2 > 1) continue;
        px(ctx, gx + dx, y0 + dy, dy <= 0 && Math.abs(dx) < rx - 2 ? 'rgba(255,255,255,0.85)' : 'rgba(255,240,246,0.4)');
      }
    px(ctx, gx + Math.round(rx) + 2, y0 + 2, 'rgba(255,255,255,0.8)', 2, 2);
  });
  // Every few seconds a band of shine slides across it, corner to corner.
  const t = (frame % 260) * 4 - 60;
  if (t > BOARD_W + BOARD_H + 20) return;
  const s = art.shine.getContext('2d');
  if (!s) return;
  s.globalCompositeOperation = 'source-over';
  s.clearRect(0, 0, BOARD_W, BOARD_H);
  for (let y = 0; y < BOARD_H; y++) {
    s.fillStyle = 'rgba(255,240,246,0.35)';
    s.fillRect(t - y, y, 7, 1);
    s.fillStyle = 'rgba(255,255,255,0.5)';
    s.fillRect(t - y + 10, y, 2, 1);
  }
  s.globalCompositeOperation = 'destination-in';
  s.drawImage(art.mask, 0, 0);
  s.globalCompositeOperation = 'source-over';
  ctx.drawImage(art.shine, 0, 0);
};

/** The cells gone from each island as last drawn, for the tide's warnings over the slimes. */
const seenGone = new WeakMap<Level, number[] | undefined>();

/**
 * Everything flat on the ground, under the slimes: pads and patches, the marks standing
 * things leave on the grass (beams, lanes, trails, where they go next), and the tide.
 */
export const drawThingsGround = (ctx: Ctx, level: Level, frame: number, turn: number, broken: number[] | undefined, gone: number[] | undefined, glide = 1) => {
  seenGone.set(level, gone);
  if (level.jelly) drawJelly(ctx, level, frame, gone);
  if (level.tide) drawTide(ctx, level, frame, turn, gone);
  (level.props ?? []).forEach((p, index) => drawGroundThing(ctx, p, { frame, turn, broken: broken ?? [], index, pip: false, level, glide }));
};

type Standing = { y: number; draw: (ctx: Ctx, frame: number) => void };

/**
 * Standing things, each with the depth it sorts at among the slimes and boulders, as
 * they stand on `turn` (turns finished): things that move where they've got to.
 */
export const standingThings = (level: Level, broken: number[] | undefined, turn: number, glide = 1): Standing[] =>
  (level.props ?? []).flatMap((p, index): Standing[] => {
    const opts = (frame: number): Opts => ({ frame, turn, broken: broken ?? [], index, pip: false, level, glide });
    if (!isStanding(p.kind)) return [];
    const at: Prop = PROP_SPECS[p.kind].move ? { ...p, ...seat(p, turn, glide) } : p;
    // Things hanging overhead sort below the slimes under them.
    const y = p.kind === 'ufo' ? p.y + 12 : p.kind === 'cloud' ? at.y + 10 : at.y;
    return [{ y, draw: (ctx: Ctx, frame: number) => drawStandingThing(ctx, at, opts(frame)) }];
  });

/**
 * Whether a thing that acts only on turns 2 and 4 (the trapdoor, the dragon, the tide)
 * comes on after the push being played now, so it should warn.
 */
const comesNext = (level: Level, turn: number) => turn % 2 === 0 && turn + 1 < level.turns;

/** A yellow warning sign with a black "!": this comes on next turn. */
const BADGE = [
  '....oo....',
  '...oLyo...',
  '...oLyo...',
  '..oLkkyo..',
  '..oykkyo..',
  '.oLykkyyo.',
  '.oyykkyyo.',
  'oLyyyyyyyo',
  'oyyykkyyyo',
  'oooooooooo',
];
const BADGE_C = { o: INK, y: '#ffd23f', L: '#fff3a8', k: INK };
const BADGE_FLASH = { o: INK, y: '#fff3a8', L: '#ffffff', k: INK };

/** The badge floating with its bottom on (x, y), bobbing; `seed` keeps several out of step. */
const badge = (ctx: Ctx, x: number, y: number, frame: number, seed: number) => {
  const bob = Math.round(Math.sin(frame * 0.1 + seed) * 1.2);
  const flash = (frame + seed * 7) % 48 < 4;
  const top = Math.round(y) - BADGE.length + 1 + bob;
  // A soft shadow on the grass under it, so it reads as floating.
  ctx.fillStyle = 'rgba(18,40,30,0.3)';
  ctx.fillRect(Math.round(x) - 4, Math.round(y) + 3, 8, 1);
  drawRows(ctx, BADGE, Math.round(x) - 5, top, flash ? BADGE_FLASH : BADGE_C);
  mark('badge', Math.round(x) - 5, top, 10, BADGE.length);
};

/** A few coast cells of the tide's band, spread round the island, for its warnings. */
const tideMarks = (level: Level, gone: number[] | undefined): [number, number][] => {
  const cells = [...new Set(coast(level, gone).map(([r, c]) => r * COLS + c))];
  if (!cells.length) return [];
  let sx = 0;
  let sy = 0;
  for (const cell of cells) {
    sx += cell % COLS;
    sy += Math.floor(cell / COLS);
  }
  const mx = sx / cells.length;
  const my = sy / cells.length;
  // The cell nearest each of four directions out from the middle (top, right, bottom, left),
  // with the top one leaning left so it doesn't sit over the turn counter's column.
  const out: [number, number][] = [];
  for (const [ax, ay] of [[-0.5, -1], [1, 0.2], [0.4, 1], [-1, 0.1]] as const) {
    let best = -1;
    let score = -Infinity;
    for (const cell of cells) {
      const dx = (cell % COLS) - mx;
      const dy = Math.floor(cell / COLS) - my;
      const v = dx * ax + dy * ay;
      if (v > score) {
        score = v;
        best = cell;
      }
    }
    if (best >= 0 && !out.some(([x, y]) => x === (best % COLS) * CELL + 4 && y === Math.floor(best / COLS) * CELL + 2)) out.push([(best % COLS) * CELL + 4, Math.floor(best / COLS) * CELL + 2]);
  }
  return out;
};

/**
 * Drawn on top of the slimes: the "!" warnings over things that come on next turn (the
 * trapdoor opens, the dragon breathes fire, the tide takes the edge), so nobody misses
 * them behind a slime.
 */
export const drawThingsOver = (ctx: Ctx, level: Level, frame: number, turn: number, _bodies: Body[], _aiming: boolean, top = 0) => {
  for (const [x, y, seed] of badgeSpots(level, turn, top)) badge(ctx, x, y, frame, seed);
};

/**
 * Where each "!" sign floats this turn, as the middle of its bottom edge and the seed
 * that keeps it out of step with the others. None when nothing comes on next turn. The
 * scene's labels read this too, to keep off the signs. A sign stays below `top` (how far
 * down the board the screen's own labels reach), so the list of players never hides one.
 */
export const badgeSpots = (level: Level, turn: number, top = 0): [number, number, number][] => {
  if (!comesNext(level, turn)) return [];
  const out: [number, number, number][] = [];
  (level.props ?? []).forEach((p, index) => {
    if (p.kind === 'trapdoor') out.push([p.x, p.y - 11, index]);
    else if (p.kind === 'dragon') {
      const [ux, uy] = unit(p);
      // Over its head, or over its back when it faces down.
      out.push([p.x + ux * 8, Math.min(p.y - 4 + uy * 6 - 8, p.y - 13), index]);
    }
  });
  if (level.tide) tideMarks(level, seenGone.get(level)).forEach(([x, y], k) => out.push([x, y, 20 + k * 3]));
  return top > 0 ? out.map(([x, y, seed]) => [x, Math.max(y, top + BADGE.length + 2), seed]) : out;
};

const pips = new Map<ThingKind, string>();
/** A 16 x 16 picture of a thing, for the "?" sheet and the editor's picker. */
export const thingPip = (kind: ThingKind): string => {
  const hit = pips.get(kind);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = 16;
  c.height = 16;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  const o: Opts = { frame: 0, turn: 0, broken: [], index: 0, pip: true, level: null };
  if (kind === 'tide') {
    for (let k = 0; k < 3; k++) {
      const y = 4 + k * 4;
      for (let x = 0; x < 16; x++) {
        const up = (x + k * 2) % 6 < 3;
        px(ctx, x, y + (up ? 0 : 1), INK);
        px(ctx, x, y + (up ? 1 : 2), k === 0 ? '#ffffff' : '#7fb6e8');
      }
    }
  } else if (kind === 'jelly') {
    // A wobbly dome of strawberry jelly on a plate: deep red, glossy, lit through its foot.
    px(ctx, 1, 14, INK, 14, 1);
    px(ctx, 2, 13, '#e6ecf5', 12, 1);
    outlined(ctx, 2, 3, 13, 13, (X, Y) => {
      const dx = X - 7.5;
      const dy = Y - 13;
      if (Y > 12 || (dx / 5.6) ** 2 + (dy / 9.5) ** 2 > 1) return null;
      return Y > 10 ? '#ff8ab0' : dx < -1.5 && Y < 9 ? '#ff7aa2' : '#e0386a';
    }, '#7a1030');
    px(ctx, 4, 6, '#ffffff', 1, 3);
    px(ctx, 5, 5, '#ffffff');
    px(ctx, 6, 10, '#ffd0de', 4, 1);
  } else {
    const p: Prop = { kind, x: 8, y: 8, ...(PROP_SPECS[kind].aimed ? { d: 0 } : {}) };
    if (isStanding(kind)) drawStandingThing(ctx, p, o);
    else drawGroundThing(ctx, p, o);
  }
  const url = c.toDataURL();
  pips.set(kind, url);
  return url;
};
