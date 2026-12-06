import { lookOf } from './island';
import { drawRows, spriteSize } from './sprites';

/*
 * The backdrop: a dithered sky, a sun or moon, far-off islands, drifting clouds and
 * the three scalloped cloud banks the slimes fall into. The small clouds and the far
 * islands are hand-drawn sprites; the banks are built so they tile and scroll.
 * Dusk is the brand look; each ordinary island look has its own sky and one slow
 * ambient effect (see `skyOf`), so the card reads as a different place each day.
 */

type Ctx = CanvasRenderingContext2D;

const SKY = ['#1d1236', '#281646', '#3a1d55', '#542662', '#73306b', '#963c71', '#b94a72', '#d95e70', '#ee7a6f', '#f99d74', '#fdc184'];

export type CloudTones = { hi: string; base: string; shade: string };
export const CLOUD_FRONT: CloudTones = { hi: '#fff6ea', base: '#ffdcc8', shade: '#f6b9ad' };
export const CLOUD_MID: CloudTones = { hi: '#ffc6ba', base: '#ee9da6', shade: '#cf7f9c' };
export const CLOUD_BACK: CloudTones = { hi: '#d98aa5', base: '#b9698f', shade: '#96527f' };

const hash = (x: number, y: number, s = 0) => {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const px = (ctx: Ctx, x: number, y: number, color: string, w = 1, h = 1) => {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
};

const canvas = (w: number, h: number): [HTMLCanvasElement, Ctx] => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
};

const sprite = (rows: string[], colors: Record<string, string>): HTMLCanvasElement => {
  const [w, h] = spriteSize(rows);
  const [c, ctx] = canvas(w, h);
  drawRows(ctx, rows, 0, 0, colors);
  return c;
};

// ---- hand-drawn pieces ----
// h lit top, b body, s shaded underside.
const CLOUDS = [
  [
    '...........hhhhh',
    '.........hhbbbbbhh',
    '....hhh.hbbbbbbbbbh....hhh',
    '...hbbbhhbbbbbbbbbbh..hbbbh',
    '..hbbbbbbbbbbbbbbbbbhhbbbbbh',
    '.hbbbbbbbbbbbbbbbbbbbbbbbbbbh',
    'hbbbbbbbbbbbbbbbbbbbbbbbbbbbbh',
    'hbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'sbbbbsssbbbbbbbssssbbbbbbsssbb',
    '.ssssssssssssssssssssssssssss',
  ],
  [
    '......hhhh',
    '....hhbbbbh...hh',
    '..hhbbbbbbbhhhbbh',
    '.hbbbbbbbbbbbbbbbh',
    'hbbbbbbbbbbbbbbbbbh',
    'sbbbsssbbbbbsssbbbs',
    '.sssssssssssssssss',
  ],
  [
    '...hhh',
    '.hhbbbhh..hh',
    'hbbbbbbbhhbbh',
    'sbbssbbbbbbbs',
    '.sssssssssss',
  ],
  [
    '.......hhhh',
    '.....hhbbbbhh',
    '..hhhbbbbbbbbh..hhh',
    '.hbbbbbbbbbbbbhhbbbh',
    'hbbbbbbbbbbbbbbbbbbbh',
    'hbbbbbbbbbbbbbbbbbbbbh',
    'sbbbbbssssbbbbbbsssbbs',
    '.ssssssssssssssssssss',
  ],
];

// Far islands, washed out by distance: t tree, h lit top, b rock, d rock in shade.
const FAR = [
  [
    '.......tt',
    '......tttt',
    '......tttt',
    '.......bb',
    '..hhhhhhhhhhhhhhhhhh',
    '.bbbbbbbbbbbbbbbbbbbb',
    '..bbbbbbbbbbbbbbbbbb',
    '...bbbdbbbbbbbbdbbb',
    '....bbdbbbbbbbddbb',
    '.....bddbbbbbddb',
    '......ddbbbbdd',
    '.......ddbbdd',
    '........dddd',
    '.........dd',
  ],
  [
    '..hhhhhhhhh',
    '.bbbbbbbbbbb',
    '..bbbbdbbbb',
    '...bbddbbb',
    '....bddbb',
    '.....ddb',
    '......d',
  ],
  [
    '....tt',
    '...tttt',
    '....bb',
    '.hhhhhhhhhhhh',
    'bbbbbbbbbbbbbb',
    '.bbbdbbbbbdbb',
    '..bddbbbbddb',
    '...ddbbbdd',
    '....dddd',
    '.....dd',
  ],
];
const FAR_HIGH = { t: '#6d3a78', h: '#7d4a86', b: '#532a68', d: '#42215a' };
const FAR_LOW = { t: '#a04a74', h: '#c25f7c', b: '#9a4573', d: '#82396b' };

// A broken stone arch on a far islet, for the misty dawn over the ruins (t is the stone).
const FAR_ARCH = [
  '.........tttttt',
  '.......tttttttttt....t',
  '......ttt......ttt...t',
  '.....ttt........tt..tt',
  '.....tt.........tt',
  '.....tt.........tt',
  '.....tt.........tt......t',
  '.....tt.........tt.....tt',
  '..hhhhhhhhhhhhhhhhhhhhhhhhh',
  '.bbbbbbbbbbbbbbbbbbbbbbbbbbb',
  '..bbbbbbbdbbbbbbbbbbbdbbbbb',
  '...bbbbbddbbbbbbbbbbddbbbb',
  '....bbbbddbbbbbbbbbddbbb',
  '.....bbbbdbbbbbbbbddbb',
  '......bbddbbbbbbbddb',
  '........ddbbbbbdd',
  '..........ddbdd',
  '...........dd',
];
/** The arch islet stands out a little from the mist. */
const FAR_RUIN = { t: '#6a5c80', h: '#8c7c9c', b: '#76668a', d: '#67597c' };

// ---- the skies ----
type Far = { t: string; h: string; b: string; d: string };
type Orb = {
  kind: 'sun' | 'moon';
  /** Across the view, 0..1. */
  fx: number;
  /** Down from the top as a share of the horizon, or (negative) pixels above it. */
  fy: number;
  /** In a narrow view (the game on a phone) the island hides the sides: pixels above the horizon instead. */
  narrow?: number;
  /** Core, rim, inner halo, dithered outer halo. */
  colors: [string, string, string, string];
  /** Radii of the same. */
  radii: [number, number, number, number];
};

/** One kind of weather in the background, slow and sparse, always behind the island. */
export type Ambient = 'pollen' | 'leaves' | 'fireflies' | 'hawk' | 'fog';

export type SkyTheme = {
  /** Dithered bands from the top of the view down to the horizon. */
  bands: string[];
  /** How fast the bands go by: above 1 keeps the dark top longer. */
  curve: number;
  stars: { per: number; reach: number; color: string; cross: string } | null;
  orb: Orb;
  /** A dithered haze laid over the bottom of the sky. */
  haze: { color: string; rise: number } | null;
  farHigh: Far;
  farLow: Far;
  /** The far islet low on the left carries a broken arch. */
  arch: boolean;
  /** The small drifting clouds, and the three banks back to front. */
  drift: CloudTones;
  back: CloudTones;
  mid: CloudTones;
  front: CloudTones;
  ambient: Ambient | null;
};

/** Dusk, the brand look: meadow, ice and jelly days and the hall. */
export const DUSK: SkyTheme = {
  bands: SKY,
  curve: 1.2,
  stars: { per: 900, reach: 0.5, color: '#fff1cf', cross: '#c9a2d8' },
  orb: { kind: 'sun', fx: 0.76, fy: -34, colors: ['#fff6d2', '#ffe6a3', '#fed295', '#fdc184'], radii: [13, 16, 22, 29] },
  haze: null,
  farHigh: FAR_HIGH,
  farLow: FAR_LOW,
  arch: false,
  drift: CLOUD_FRONT,
  back: CLOUD_BACK,
  mid: CLOUD_MID,
  front: CLOUD_FRONT,
  ambient: null,
};

const MEADOW: SkyTheme = { ...DUSK, ambient: 'pollen' };

// Late afternoon over the autumn island: amber high up, peach by the clouds.
const GOLD: SkyTheme = {
  bands: ['#94501f', '#a35a23', '#b16528', '#be712e', '#c97e36', '#d38b40', '#dc994c', '#e4a85b', '#ebb76c', '#f1c57f', '#f6d293'],
  curve: 1.1,
  stars: null,
  orb: { kind: 'sun', fx: 0.72, fy: -26, colors: ['#fffbe6', '#fff0b8', '#fbdc96', '#f6cc84'], radii: [14, 17, 23, 31] },
  haze: { color: '#f8d9a0', rise: 26 },
  farHigh: { t: '#7a4026', h: '#8a4c2c', b: '#6a3620', d: '#5a2d1b' },
  farLow: { t: '#b0643a', h: '#c47744', b: '#a95e38', d: '#954f30' },
  arch: false,
  drift: { hi: '#fff6e0', base: '#ffe2b4', shade: '#f2bd88' },
  back: { hi: '#e3a466', base: '#cf8a52', shade: '#b97443' },
  mid: { hi: '#ffd8a2', base: '#f2b67c', shade: '#de9a66' },
  front: { hi: '#fff6e2', base: '#ffe1b8', shade: '#f6c294' },
  ambient: 'leaves',
};

// Night over the moor: deep navy, a big moon, many stars.
const NIGHT: SkyTheme = {
  bands: ['#080b1f', '#0b0f27', '#0e142f', '#121a38', '#162042', '#1b274c', '#212f57', '#283862', '#2f416c', '#384b76', '#425680'],
  curve: 1.05,
  stars: { per: 320, reach: 0.92, color: '#eef0ff', cross: '#7d8cc8' },
  orb: { kind: 'moon', fx: 0.78, fy: 0.34, narrow: 50, colors: ['#f3f0da', '#d8d3b6', '#3a4a86', '#2c3a72'], radii: [11, 12, 16, 21] },
  haze: null,
  farHigh: { t: '#1c2547', h: '#253058', b: '#18203e', d: '#131a34' },
  farLow: { t: '#2c3864', h: '#384675', b: '#28335c', d: '#212b50' },
  arch: false,
  drift: { hi: '#5d6b98', base: '#3f4b78', shade: '#323d68' },
  back: { hi: '#3d4876', base: '#2f3964', shade: '#262f56' },
  mid: { hi: '#56648f', base: '#434f7c', shade: '#38436e' },
  front: { hi: '#8494be', base: '#65739f', shade: '#535f8c' },
  ambient: 'fireflies',
};

// Noon over the steppe: clear blue, paler toward the horizon, a small high sun.
const NOON: SkyTheme = {
  bands: ['#3c84d6', '#438cdb', '#4b95df', '#549ee3', '#5fa8e7', '#6bb2ea', '#79bced', '#88c6f0', '#98cff2', '#a9d8f4', '#bbe0f5'],
  curve: 1,
  stars: null,
  orb: { kind: 'sun', fx: 0.88, fy: 0.3, colors: ['#ffffff', '#fffbe0', '#d4eefc', '#b4e0fa'], radii: [6, 8, 12, 17] },
  haze: { color: '#e6f3f6', rise: 40 },
  farHigh: { t: '#5d8fbe', h: '#6c9cc8', b: '#5383b3', d: '#4a78a8' },
  farLow: { t: '#86b2d6', h: '#97bfde', b: '#7da9cf', d: '#729ec6' },
  arch: false,
  drift: { hi: '#ffffff', base: '#f2f8fc', shade: '#cfe0ee' },
  back: { hi: '#cfe3f3', base: '#b4d0ea', shade: '#9dbee0' },
  mid: { hi: '#ecf5fb', base: '#d6e7f4', shade: '#bcd5ea' },
  front: { hi: '#ffffff', base: '#f3f8fc', shade: '#d6e5f1' },
  ambient: 'hawk',
};

// Misty dawn over the ruins: grey-lilac above, pale pink low down.
const DAWN: SkyTheme = {
  bands: ['#4c4466', '#574e70', '#63587a', '#706284', '#7e6d8d', '#8d7996', '#9c859e', '#ab92a6', '#b9a0ad', '#c6aeb4', '#d2bcbc'],
  curve: 1.1,
  stars: { per: 1400, reach: 0.3, color: '#ece6f4', cross: '#8f84a8' },
  orb: { kind: 'sun', fx: 0.74, fy: -22, colors: ['#fff3ec', '#fbe2dc', '#e9cccb', '#dcbdbf'], radii: [11, 13, 18, 25] },
  haze: { color: '#dccbcf', rise: 34 },
  farHigh: { t: '#5d5274', h: '#685d7e', b: '#52486a', d: '#473e5f' },
  farLow: { t: '#8a7896', h: '#9c89a4', b: '#83708f', d: '#776585' },
  arch: true,
  drift: { hi: '#f7eef2', base: '#e6d6df', shade: '#cdb9c9' },
  back: { hi: '#b7a4bd', base: '#a08ea9', shade: '#8b7a98' },
  mid: { hi: '#dac8d6', base: '#c6b2c6', shade: '#b19db5' },
  front: { hi: '#fbf4f5', base: '#ecdde3', shade: '#d6c3cf' },
  ambient: 'fog',
};

/** By island look (meadow, autumn, moor, steppe, ruins). */
const BY_LOOK = [MEADOW, GOLD, NIGHT, NOON, DAWN];

/** The sky over an island: from its look, or dusk for ice and jelly days. */
export const skyOf = (level: { shape: string[]; ice?: boolean; jelly?: boolean; look?: number }): SkyTheme =>
  level.ice || level.jelly ? DUSK : BY_LOOK[level.look ?? lookOf(level.shape)] ?? DUSK;

// ---- sky ----
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x: number, y: number) => (BAYER[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;

/** A far-off island (0..2), in the colours of the high dark sky or the low warm sky. */
export const drawFarIsland = (ctx: Ctx, which: number, x: number, y: number, high: boolean) =>
  drawRows(ctx, FAR[which % FAR.length]!, x, y, high ? FAR_HIGH : FAR_LOW);

const drawOrb = (ctx: Ctx, orb: Orb, sx: number, sy: number) => {
  const [r0, r1, r2, r3] = orb.radii;
  const [c0, c1, c2, c3] = orb.colors;
  for (let y = -r3; y <= r3; y++)
    for (let x = -r3; x <= r3; x++) {
      const d = Math.sqrt(x * x + y * y);
      const color = d <= r0 ? c0 : d <= r1 ? c1 : d <= r2 ? (orb.kind === 'moon' ? ((x + y) % 2 === 0 ? c2 : null) : c2) : d <= r3 && (x + y) % 2 === 0 ? (orb.kind === 'moon' ? ((x ^ y) & 2 ? c3 : null) : c3) : null;
      if (color) px(ctx, sx + x, sy + y, color);
    }
  if (orb.kind !== 'moon') return;
  // Craters and a shaded lower-left edge, so it reads as a moon and not a light.
  for (const [cx, cy, r] of [[-4, -3, 2.2], [3, 2, 2.8], [-2, 5, 1.5], [5, -5, 1.2]] as const)
    for (let y = -3; y <= 3; y++)
      for (let x = -3; x <= 3; x++) if (x * x + y * y <= r * r) px(ctx, sx + cx + x, sy + cy + y, c1);
  for (let y = -r0; y <= r0; y++)
    for (let x = -r0; x <= r0; x++) {
      const d = Math.sqrt(x * x + y * y);
      if (d <= r0 && d > r0 - 2.2 && x - y < -4) px(ctx, sx + x, sy + y, c1);
    }
};

/** The sky, sun or moon and stars. `far` adds the far-off islands where the game wants them. */
export const drawSky = (ctx: Ctx, w: number, h: number, horizon: number, far = true, theme: SkyTheme = DUSK) => {
  const bands = theme.bands.length - 1;
  for (let y = 0; y < h; y++) {
    const t = Math.min(1, Math.pow(y / Math.max(1, horizon), theme.curve)) * bands;
    const i = Math.floor(t);
    const f = t - i;
    for (let x = 0; x < w; x++) px(ctx, x, y, theme.bands[Math.min(bands, f > bayer(x, y) ? i + 1 : i)]!);
  }
  // Haze: thicker toward the horizon, in the same ordered dither.
  if (theme.haze) {
    const top = horizon - theme.haze.rise;
    for (let y = Math.max(0, top); y < h; y++) {
      const a = Math.min(1, (y - top) / theme.haze.rise) * 0.6;
      for (let x = 0; x < w; x++) if (a > bayer(x, y)) px(ctx, x, y, theme.haze.color);
    }
  }
  // Stars: mostly single pixels, a few little crosses, only in the dark part.
  const { stars, orb } = theme;
  if (stars) {
    const n = Math.round((w * h) / stars.per);
    for (let i = 0; i < n; i++) {
      const x = Math.floor(hash(i, 1, 3) * w);
      const y = Math.floor(Math.pow(hash(i, 2, 3), 1.8) * horizon * stars.reach);
      px(ctx, x, y, stars.color);
      if (i % 9 === 0) {
        px(ctx, x - 1, y, stars.cross);
        px(ctx, x + 1, y, stars.cross);
        px(ctx, x, y - 1, stars.cross);
        px(ctx, x, y + 1, stars.cross);
      }
    }
  }
  const fy = w <= 300 && orb.narrow !== undefined ? -orb.narrow : orb.fy;
  drawOrb(ctx, orb, Math.round(w * orb.fx), Math.round(fy < 0 ? horizon + fy : horizon * fy));
  if (!far) return;
  // Far islands, low in the sky where the board never covers them.
  if (theme.arch) drawRows(ctx, FAR_ARCH, Math.round(w / 2) - 92, Math.round(horizon * 0.8) - 10, FAR_RUIN);
  else drawRows(ctx, FAR[0]!, Math.round(w / 2) - 84, Math.round(horizon * 0.8), theme.farLow);
  drawRows(ctx, FAR[2]!, Math.round(w / 2) - 8, Math.round(horizon * 0.9), theme.farLow);
  if (w > 300) {
    drawRows(ctx, FAR[2]!, Math.round(w / 2) - 150, Math.round(horizon * 0.3), theme.farHigh);
    drawRows(ctx, FAR[0]!, Math.round(w / 2) + 120, Math.round(horizon * 0.42), theme.farHigh);
  }
};

// ---- clouds ----
export const cloudSprites = (tones: CloudTones = CLOUD_FRONT): HTMLCanvasElement[] =>
  CLOUDS.map((rows) => sprite(rows, { h: tones.hi, b: tones.base, s: tones.shade }));

/** One tileable strip of scalloped cloud tops, solid below. */
export const makeBank = (tile: number, h: number, seed: number, tones: CloudTones): HTMLCanvasElement => {
  const [c, ctx] = canvas(tile, h);
  const blobs: [number, number, number][] = [];
  for (let x = 0; x < tile; ) {
    const r = 7 + Math.floor(hash(seed, x) * 8);
    blobs.push([x, r + 2 + Math.floor(hash(seed, x, 2) * 5), r]);
    x += Math.round(r * (1.1 + hash(seed, x, 3) * 0.5));
  }
  const tops = Array.from({ length: tile }, (_, x) =>
    Math.min(
      20,
      ...blobs.map(([bx, by, r]) => {
        // Wrap so the strip tiles.
        const dx = Math.min(Math.abs(x - bx), tile - Math.abs(x - bx));
        return dx <= r ? by - Math.sqrt(r * r + r * 0.5 - dx * dx) : 20;
      })
    )
  );
  // Lit along the top contour, shaded low down.
  for (let x = 0; x < tile; x++) {
    const top = Math.round(tops[x]!);
    for (let y = top; y < h; y++) {
      const depth = y - top;
      px(ctx, x, y, depth < 2 ? tones.hi : depth >= 14 ? tones.shade : tones.base);
    }
  }
  return c;
};

// ---- ambient: a few slow things in the sky, drawn behind the island ----
// a leaf, b its dark edge and stem; four turns of a tumbling leaf.
const LEAF = [
  ['...bb', '.aaab', 'aaaa.', 'baa..'],
  ['.aaa..', 'baaaab', '..aaa.'],
  ['bb...', 'baaa.', '.aaaa', '..aab'],
  ['..b', '.aa', 'aaa', 'aaa', '.a.'],
];
const LEAF_COLORS = [
  { a: '#ffd83c', b: '#8a4a14' },
  { a: '#f2a22c', b: '#7a3c10' },
];
const HAWK = [
  ['.h.h.', 'h.h.h'],
  ['h...h', '.hhh.'],
  ['.....', 'hhhhh'],
];

/** Where the fireflies hover, across the view: the last one low under the island. */
const FIREFLY_X = [0.06, 0.16, 0.27, 0.74, 0.85, 0.94, 0.52];

const fogStrips = new Map<string, HTMLCanvasElement>();
/** A tileable wisp of dithered mist: its middle wanders and it swells and thins along the way. */
const fogStrip = (color: string): HTMLCanvasElement => {
  const have = fogStrips.get(color);
  if (have) return have;
  const W = 256;
  const H = 16;
  const [c, ctx] = canvas(W, H);
  for (let x = 0; x < W; x++) {
    const u = (x / W) * Math.PI * 2;
    const mid = H / 2 + Math.sin(u * 2 + 0.7) * 2.5 + Math.sin(u * 5) * 1;
    const half = Math.max(0, 1.5 + 3.5 * (0.5 + 0.3 * Math.sin(u * 3 + 2) + 0.2 * Math.sin(u * 7)));
    for (let y = 0; y < H; y++) {
      const a = (1 - Math.abs(y + 0.5 - mid) / Math.max(0.1, half)) * 0.6;
      if (a > bayer(x, y)) px(ctx, x, y, color);
    }
  }
  fogStrips.set(color, c);
  return c;
};

/** Wraps a position that moves at `v` pixels a frame across a span of `span`. */
const drift = (start: number, v: number, frame: number, span: number) => (((start + frame * v) % span) + span) % span;

/** The sky's ambient effect for this frame: sparse, slow, and only ever behind the island. */
export const drawAmbient = (ctx: Ctx, theme: SkyTheme, frame: number, w: number, horizon: number) => {
  switch (theme.ambient) {
    case 'pollen':
      // Pollen and dandelion fluff, drifting up and along on the evening air.
      for (let i = 0; i < 7; i++) {
        const x = drift(hash(i, 5) * (w + 20), 0.05 + hash(i, 6) * 0.05, frame, w + 20) - 10;
        const y0 = horizon * (0.3 + hash(i, 7) * 0.6);
        const y = y0 - drift(0, 0.012, frame + i * 997, 40) + Math.sin(frame * 0.02 + i * 1.7) * 3;
        px(ctx, x, y, '#fff6dc');
        if (i % 3 === 0) {
          px(ctx, x - 1, y - 1, '#f4d6b8');
          px(ctx, x + 1, y - 1, '#f4d6b8');
        }
      }
      return;
    case 'leaves':
      // A few leaves blowing across, tumbling as they go.
      for (let i = 0; i < 4; i++) {
        const x = drift(hash(i, 8) * (w + 30), 0.22 + hash(i, 9) * 0.12, frame, w + 30) - 15;
        const y = horizon * (0.22 + hash(i, 10) * 0.55) + Math.sin(frame * 0.03 + i * 2.1) * 5;
        drawRows(ctx, LEAF[(Math.floor(frame / 12) + i) % LEAF.length]!, Math.round(x), Math.round(y), LEAF_COLORS[i % 2]!);
      }
      return;
    case 'fireflies':
      // Fireflies low over the moor, out to the sides where the island leaves sky, each
      // glowing for a while and then going dark.
      for (let i = 0; i < FIREFLY_X.length; i++) {
        const cx = w * FIREFLY_X[i]! + (hash(i, 11) - 0.5) * 12;
        const cy = horizon - 36 - hash(i, 12) * horizon * (i === FIREFLY_X.length - 1 ? 0.04 : 0.35);
        const x = Math.round(cx + Math.sin(frame * 0.009 * (1 + hash(i, 13)) + i) * 10);
        const y = Math.round(cy + Math.sin(frame * 0.013 * (1 + hash(i, 14)) + i * 2) * 5);
        const phase = (frame + Math.floor(hash(i, 15) * 260)) % 260;
        if (phase >= 160) continue;
        if (phase < 16 || phase >= 144) {
          px(ctx, x, y, '#a8d64a');
          continue;
        }
        px(ctx, x - 1, y, '#6f9a3a');
        px(ctx, x + 1, y, '#6f9a3a');
        px(ctx, x, y - 1, '#6f9a3a');
        px(ctx, x, y + 1, '#6f9a3a');
        px(ctx, x, y, '#f0ff96');
      }
      return;
    case 'hawk': {
      // One far-off hawk circling slowly, a few pixels across, flapping now and then.
      const a = (frame / 1500) * Math.PI * 2;
      const x = Math.round(w * 0.2 + Math.cos(a) * 18);
      const y = Math.round(horizon * 0.5 + Math.sin(a) * 5);
      const t = frame % 420;
      const shape = t < 36 ? HAWK[Math.floor(t / 6) % 2]! : HAWK[0]!;
      drawRows(ctx, shape, x - 2, y, { h: '#3b4f6e' });
      return;
    }
    case 'fog': {
      // Low mist drifting past the far islets.
      const bands: [number, number, string][] = [
        [horizon - 112, 0.05, theme.drift.base],
        [horizon - 86, -0.08, theme.drift.hi],
      ];
      for (const [y, v, color] of bands) {
        const strip = fogStrip(color);
        const off = drift(0, v, frame, strip.width);
        for (let x = -off; x < w; x += strip.width) ctx.drawImage(strip, Math.round(x), y);
      }
      return;
    }
    default:
      return;
  }
};
