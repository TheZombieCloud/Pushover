import { makeIsland } from './island';
import { CLOUD_FRONT, CLOUD_MID, cloudSprites, makeBank } from './sky';
import { FOES, YOU, drawRows, drawSlime } from './sprites';
import type { Face, FrameName, Ramp } from './sprites';

/*
 * Brand images for the subreddit and the app listing. Not part of the game: the demo
 * build serves this page (demo/brand.html), scripts/brand.mjs screenshots the icon and
 * banner into docs/brand, and marketing/render.mjs the app's icon and the catalog
 * posters into marketing/.
 *
 * The icon and the banner show the game's verb: your slime, big, crowned and smug,
 * shoving a foe off the edge of its island. The foes are the game's own sprites; the
 * big slime is drawn here, pixel by pixel. The catalog posters show the icon's pair from
 * further back, on a sunburst.
 */

type Ctx = CanvasRenderingContext2D;

const INK = '#1a1026';
const GOLD = '#ffd23f';

const px = (ctx: Ctx, x: number, y: number, color: string, w = 1, h = 1) => {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), w, h);
};

/** A canvas of w x h art pixels shown at `scale` times that size, with crisp pixels. */
const artboard = (id: string, w: number, h: number, scale: number): Ctx => {
  const canvas = document.createElement('canvas');
  canvas.id = id;
  canvas.width = w;
  canvas.height = h;
  canvas.style.width = `${w * scale}px`;
  canvas.style.height = `${h * scale}px`;
  canvas.style.imageRendering = 'pixelated';
  canvas.style.display = 'block';
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.imageSmoothingEnabled = false;
  return ctx;
};

/** Alternating rays out from (ox, oy), brighter inside `glow`. */
const sunburst = (ctx: Ctx, w: number, h: number, ox: number, oy: number, glow: number) => {
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const ray = Math.floor(((Math.atan2(y - oy, x - ox) + Math.PI) / (Math.PI * 2)) * 16 + 0.5) % 2;
      const near = Math.sqrt((x - ox) ** 2 + (y - oy) ** 2) < glow;
      px(ctx, x, y, ray ? (near ? '#b94a72' : '#73306b') : near ? '#963c71' : '#542662');
    }
};

const foe = (ctx: Ctx, x: number, footY: number, ramp: Ramp, frame: FrameName, face: Face) =>
  drawSlime(ctx, x, footY, ramp, { frame, lookX: 1, lookY: 0, blink: false, crown: false, face });

// ---- the name, the islets and the sun: shared by the banner and the posters ----
const LETTERS: Record<string, string[]> = {
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
};

/** The name in chunky gold letters: each letter pixel is 3 x 3, inked and shaded. */
const wordmark = (ctx: Ctx, text: string, x0: number, y0: number, pitch = 18) => {
  const cells: [number, number, boolean, boolean][] = [];
  [...text].forEach((ch, i) => {
    const rows = LETTERS[ch];
    if (!rows) return;
    rows.forEach((row, r) =>
      [...row].forEach((on, c) => {
        if (on === '1') cells.push([x0 + i * pitch + c * 3, y0 + r * 3, rows[r - 1]?.[c] !== '1', rows[r + 1]?.[c] !== '1']);
      })
    );
  });
  for (const [x, y] of cells) px(ctx, x - 1, y - 1, INK, 5, 8); // outline and drop shadow
  for (const [x, y] of cells) px(ctx, x, y + 3, '#d4902a', 3, 2);
  for (const [x, y, topEdge, bottomEdge] of cells) {
    px(ctx, x, y, GOLD, 3, 3);
    if (topEdge) px(ctx, x, y, '#fff3a8', 3, 1);
    if (bottomEdge) px(ctx, x, y + 2, '#e09a26', 3, 1);
  }
};

/** A small floating island, cols x rows cells of lawn, drawn by the game's own island renderer. */
const islet = (ctx: Ctx, x: number, y: number, cols: number, rows: number, ice = false, look = 0) => {
  const shape = Array.from({ length: 22 }, (_, r) =>
    r >= 2 && r < 2 + rows ? '..' + '#'.repeat(cols) + '.'.repeat(20 - cols) : '.'.repeat(22)
  );
  const img = makeIsland(shape, ice, [], false, look);
  ctx.drawImage(img, 14, 14, cols * 8 + 4, rows * 8 + 44, x - 2, y - 2, cols * 8 + 4, rows * 8 + 44);
};

/** The low sun, dithered at its rim. */
const sun = (ctx: Ctx, cx: number, cy: number) => {
  for (let y = -20; y <= 20; y++)
    for (let x = -20; x <= 20; x++) {
      const d = Math.sqrt(x * x + y * y);
      const color = d <= 11 ? '#fff6d2' : d <= 14 ? '#ffe6a3' : d <= 19 && (x + y) % 2 === 0 ? '#fdc184' : null;
      if (color) px(ctx, cx + x, cy + y, color);
    }
};

// ---- the catalog posters ----
// The pictures Reddit shows in its games catalog (marketing/): the icon's pair from
// further back, on the banner's sky, at a pixel size big enough to read when the
// placement is small. The king has just hit the nearest foe and the others are already
// on their way off. `x0`, `y0` is the top-left of the king's body; each of the cast is
// x, the y of its feet, its colour and its pose.
type Cast = [number, number, number, FrameName][];
const poster = (id: string, W: number, H: number, scale: number, x0: number, y0: number, wordX: number, wordY: number, cols: number, rows: number, cast: Cast) => {
  const ctx = artboard(id, W, H, scale);
  sunburst(ctx, W, H, x0 + 40, y0 + 16, 54);
  const clouds = cloudSprites();
  ctx.drawImage(clouds[1]!, W - 46, 33);
  const mid = makeBank(256, 60, 22, CLOUD_MID);
  for (let x = -30; x < W; x += 256) ctx.drawImage(mid, x, H - 20);

  islet(ctx, x0 + 82 - cols * 8, y0 + 27, cols, rows);
  wordmark(ctx, 'PUSHOVER', wordX, wordY, 17);
  shove(ctx, x0, y0, RIM, true);
  for (const [x, footY, ramp, frame] of cast) {
    if (footY < 80) px(ctx, x - 13, footY - 5, '#fff3e3', 4, 1);
    foe(ctx, x, footY, FOES[ramp]!, frame, 'scared');
  }

  const front = makeBank(256, 60, 33, CLOUD_FRONT);
  for (let x = -90; x < W; x += 256) ctx.drawImage(front, x, H - 8);
};

const H_FALL = 94;

/**
 * The featuring video's opening and closing card, 150 x 100 at 10x. Reddit crops the
 * video to a wider shape in some places, so everything that matters sits in the middle
 * band (rows 17 to 83): the king on his islet at the left, running off the edge as he
 * does in the icon, the name stacked at the right, and room under the name for a line
 * of text added in the video.
 */
const videoCard = (id: string, cast = true) => {
  const W = 150;
  const H = 100;
  const ctx = artboard(id, W, H, 10);
  const x0 = -8;
  const y0 = 32;
  sunburst(ctx, W, H, 38, 51, 54);
  const clouds = cloudSprites();
  if (!cast) ctx.drawImage(clouds[2]!, 2, 18);
  ctx.drawImage(clouds[1]!, W - 30, 8);
  const mid = makeBank(256, 60, 22, CLOUD_MID);
  for (let x = -30; x < W; x += 256) ctx.drawImage(mid, x, H - 16);
  if (cast) {
    islet(ctx, x0 + 82 - 88, y0 + 27, 11, 3);
    wordmark(ctx, 'PUSH', 81, 17, 17);
    wordmark(ctx, 'OVER', 81, 39, 17);
    shove(ctx, x0, y0, RIM, true);
  }
  const front = makeBank(256, 60, 33, CLOUD_FRONT);
  for (let x = -90; x < W; x += 256) ctx.drawImage(front, x, H - 6);
};

// ---- the shove ----
// The game's verb in one picture: the king throwing his whole weight into a foe at the
// edge of his island, and the foe leaving it. Everything here is placed by hand as rows
// of palette keys, the way sprites.ts draws the game's slimes, and lit like them from the
// top-left. The banner shows the whole king; the icon comes in close on a bigger drawing
// of him, so his face still reads at the size of a thumbnail.

/** The king mid-shove, as the banner shows him. W shine; l b p m his cream from light to shade; n o his outline, lit side and dark; c blush; k ink; r light coming back up his shadow side. */
const KING = [
  '....................ooooooooo.........',
  '................nnnnllllbbbppoo.......',
  '.............nnnllllllllpppbbppo......',
  '...........nnlllllllppppbbbbbbppo.....',
  '.........nnlppppppppbbbbbbbbbbbppo....',
  '.......nnllWWWbbbbbbbbbbbbbbbbbbppo...',
  '......nllWWWWWkkbbbbbbbbbbbbbbbbbppo..',
  '.....nllWWWWbbkkkkkbbbbbbbbbbbbkkppo..',
  '....nllWWWbbbbbbkkkkkkbbbbbbbkkkkkppo.',
  '...nllWWbbbbbbbbbbbkkkkbbbbkkkkkbbppo.',
  '...nlllbbbbbbbbbbbkkkkkbbbkkkkbbbbppo.',
  '..nllWWbbbbbbbbbbkkkkkbbbbkkbbbbbbppmo',
  '..nllWbbbbbbbbbbbkWWkkbbbbbbbkkkkpppmo',
  '.nlllbbbbbbbbbbbbkWkkkbbbbbbbkWkkppmmo',
  '.nllbbbbbbbbbbbbbkkkkkbbbbbbbkkkkppmmo',
  '.nlbbbbbbbbbbbbbbkkknkbbbbbbbkknkpmmro',
  'nlbbbbbbbbbbbbbbbbkkkbbbbbbbbbkkppmmro',
  'nbbbbbbbbbbbbccccbbbbbbbbbbbbbppccmmro',
  'nbbbbbbbbbbbccccbbbbkkbbbbbbbkkppmmro.',
  'nbbbbbbbbbbbbbbbbbbbbkkkkkkkkkppmmmro.',
  'opbbbbbbbbbbbbbbbbbbbkWWWWWWWkpmmmmro.',
  'opppbbbbbbbbbbbbbbbbbbkkWWWkkpmmmmro..',
  'oppppppbbbbbbbbbbbppppppkkkppmmmmmro..',
  '.opppppppppppppppppppppmmmmmmmmmmro...',
  '.oppppppppppppppppmmmmmmpbbbbpmmmro...',
  '..ooopppppmmmmmmmmmmppbbbppmmmmmmo....',
  '.....oooooommmmmmmmmmmmmmmmmmmmmo.....',
  '...........ooooooooooooooooooooo......',
];

/** His crown, tipped back. h y g gold from pale to deep; u q its outline, lit side and dark; t T and R D the gems. */
const CROWN = [
  '........u...........',
  '.......uhq.....uq...',
  '.......uhyq...uhgq..',
  '..u....uhyyq..uyygq.',
  '.uhq...uhyyquqyyygq.',
  '.uhyquqhyyygqqyyygq.',
  'uhhyyqqhhyyyyyyyyggq',
  'uhyyyyyyyyRyyyyWtggq',
  'qyyyyyyyyWRDyyytTguq',
  'qyyWtyyyyyDyyygguqq.',
  '.qytTyyyygggggqqq...',
  '.qggggggguqqqq......',
  '..qqqqqqqq..........',
];

/**
 * The king again for the icon: half as big again and squashed a little by the shove, with
 * brows, eyes and teeth heavy enough that two dark wedges and a grin are still there at
 * 32 pixels. Same keys as KING, and o is also the sky coming back up the lower edge of
 * each eye.
 */
const KING_NEAR = [
  '...............................oooooooooooo..............',
  '..............................olllllllbbbbboo............',
  '........................nnnooollllllbbbbpppppoo..........',
  '....................nnnnlllppppppppppppppppppppo.........',
  '..................nnpppppppppppppppppppbbbbbppppo........',
  '................nnlllpppppppppbbbbbbbbbbbbbbbppppo.......',
  '..............nnllllllbbbbbbbbbbbbbbbbbbbbbbbbppppo......',
  '............nnllllllbbbbbbbbbbbbbbbbbbbbbbbbbbbppppo.....',
  '..........nnlllWWWllbkkbbbbbbbbbbbbbbbbbbbbbbbbbppppo....',
  '.........nlllWWWWllbkkkkkkbbbbbbbbbbbbbbbbbbbbbbbppppo...',
  '........nlllWWWWllbbbkkkkkkkkkbbbbbbbbbbbbbbbbbbkkpppo...',
  '.......nlllWWWWllbbbbbbbkkkkkkkkkbbbbbbbbbbbkkkkkkkpppo..',
  '......nlllWWWWlbbbbbbbbbbbkkkkkkkkkbbbbbbkkkkkkkkkbpppo..',
  '.....nllllWWWlbbbbbbbbbbbkkkkkkkkkkbbbkkkkkkkkkbbbbpppo..',
  '.....nlllWWlbbbbbbbbbbbbbkkkkkkkkkbbbbkkkkkkkbbbbbbppppo.',
  '....nlllllbbbbbbbbbbbbbbbkWWWkkkkkbbbbbbkkkkkkkbbbbppppo.',
  '....nlllllbbbbbbbbbbbbbbbkWWWkkkkkbbbbbbbkkkkkkkbbbppppo.',
  '...nllllWWbbbbbbbbbbbbbbbkWWkkkkkkbbbbbbbkWWkkkkbbbpppmmo',
  '...nllllWbbbbbbbbbbbbbbbbkkkkkkkkkbbbbbbbkWWkkkkbbppppmmo',
  '..nlllllbbbbbbbbbbbbbbbbbkkkkkkkokbbbbbbbkWkkkkkbbpppmmmo',
  '..nllllbbbbbbbbbbbbbbbbbbkkkkkknokbbbbbbbkkkkkokbbpppmmmo',
  '..nlllbbbbbbbbbbbbbbbbbbbkkkkkookbbbbbbbbkkkknokbbppmmmmo',
  '.nlllbbbbbbbbbbbbbbbbbbbbbkkkkkkbbbbbbbbbbkkookbbpppmmmmo',
  '.nllbbbbbbbbbbbbbbbbbbbbbbbkkkkbbbbbbbbbbbbkkkbbbppmmmmro',
  '.nlbbbbbbbbbbbbbbbcclcclbbbbbbbbbbbbbbbbbbbbbbbbpcccmmmro',
  'nbbbbbbbbbbbbbbbbcclcclcbbbbbkkbbbbbbbbbbbbbbkkppccmmmmro',
  'nbbbbbbbbbbbbbbbcclcclbbbbbbbkkkbbbbbbbbbbbbkkkppmmmmmro.',
  'obbbbbbbbbbbbbbbbbbbbbbbbbbbbbkkkkkkkkkkkkkkkkppmmmmmro..',
  'opppbbbbbbbbbbbbbbbbbbbbbbbbbbkWWWWpWWWWpWWWWkpmmmmmmro..',
  'opppppbbbbbbbbbbbbbbbbbbbbbbbbbkWWWpWWWWpWWWkpmmmmmmro...',
  'oppppppppbbbbbbbbbbbbbbbbbbbbbbkkWWWWWWWWWWkkmmmmmmmro...',
  '.oppppppppppbbbbbbbbbbbbbbbbbbbbkkkWWWWWWkkkmmmmmmmro....',
  '.oppppppppppppppbbbbbbbbbbbbbbbbbbkkkkkkkkmmmmmmmmmro....',
  '..opppppppppppppppppppppppppppppppmmmmmmmmmmmmmmmmro.....',
  '..opppppppppppppppppppppppppmmmmmmmmppppppmmmmmmmmro.....',
  '...ooooppppppppppppmmmmmmmmmmmmmmpppppmmmmmmmmmmmro......',
  '.......ooppppppmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmro.......',
  '.........oooooooommmmmmmmmmmmmmmmmmmmmmmmmmmmmmmo........',
  '.................ooooooooooooooooooooooooooooooo.........',
];

/** The icon's crown: three spikes with the far rim showing between them, tipped back by the shove. Same keys as CROWN. */
const CROWN_NEAR = [
  '.............u.............',
  '............uhq............',
  '............uhq.......u....',
  '...........uhhyq.....uhq...',
  '....u......uhyyq..q..uyq...',
  '...uhq....uhyyygqqgquhygq..',
  '...uhq..q.uhyyygqggguyygq..',
  '..uhyyqqguhhyyyygqguhyyggq.',
  '..uhygqgguhyyyyygqyyyyygggq',
  '.uhyyygqgyyyRRyyyyyyWtyyggq',
  'uhhhyyyyyyyWRRDyyyyyttTyggq',
  'uhyyWtyyyyyRRDDyyyyyytTgggq',
  'uyyyttTyyyyyDDyyyygggggggq.',
  'qyyyytTyygggggggggqqqqqqq..',
  'qggggggggqqqqqqqqq.........',
  '.qqqqqqqq..................',
];

/** A glint off the crown. */
const GLINT = ['.W.', 'WWW', '.W.'];

/** The foe he has just hit: the game's slime, tipped over and leaving. B C D E red from light to shade; o outline and brows; r the sky's gloss. */
const VICTIM = [
  '............oo.......',
  '...........oBCo......',
  '........oooBBCCoo....',
  '......ooBWWBCCCCDo...',
  '.....oBWWBBCCCCCCDo..',
  '....oBWBBBCCCCCCCCDo.',
  '...oBBBooCCCCCCCCCDo.',
  '...oBooCCCCCooCCCCDDo',
  '..oBWBCCCCCCCCooCCDDo',
  '..oBBCWWkCCCCCCCCDDEo',
  '..oBCCWkkCCCWWkCCDDEo',
  '..oCCCkkkCCCWkkCDDDEo',
  '..oDCCkkkCCCkkkCDDro.',
  '.oBCCCCCCCCCkkkDDDro.',
  'oBCCCCCCCkkCDDCCDEro.',
  'oCCCCCCCCkkDCCCDEro..',
  '.oooDDDDDDDDDEEEro...',
  '....oooooooEEEEoo....',
  '...........oooo......',
];

/** The same foe for the icon, half as big again and knocked sideways by the shove: its peak swung over, brows up, eyes wide, mouth open. Same keys as VICTIM. */
const SLIME_TILT = [
  '.............ooo...............',
  '.............oBo...............',
  '...........ooBBCo..............',
  '..........oBBBCCCo.............',
  '........ooBWWBCCCo.............',
  '.......oBWWWBBCCCCooo..........',
  '.....ooBWWBBCCCCCCCCo..........',
  '.....oBWBoooCCCCCCCCCoo........',
  '...ooBBooCCCCCCCCCCCCCCo.......',
  '...oBBCCCCCCCCCCCCCCCCCCo......',
  '.ooBBCCCWWkkkCCCCCCCCCCCCo.....',
  '.oBBCCCCWWkkkCCCCooooCCCCCoo...',
  '.oBCCCCCkkkkkCCCCCCCCooCCCCo...',
  'oBCCCCCCkkkkkCCCCCCCCCCCCCCDo..',
  'oBCCCCCCkkkkkCCCCWWkkkCCCCCDDo.',
  'oBCCCCCCCkkkCCCCCWWkkkCCCCDDDo.',
  'oCCCCCCCCCCCCCCCCkkkkkCCCDDDDo.',
  '.oCCCCCCCCCCCCCCCkkkkkCCDDDDDEo',
  '.oCCCCCCCCCCCCCCCkkkkkCDDDDDDEo',
  '..oCCCCCCCCCkkkCCCkkkDDDDDDDEro',
  '..oCCCCCCCCkkkkkCCCCDDDDDDDEEro',
  '...oCCCCCCCkkkkkCCCDDDDDDDEEEro',
  '....oCCCCCCkEEEkCCDDDDDDDEEEro.',
  '.....oCCCCCCkkkCDDDDDDDDEEEEro.',
  '......oCCCCCCDDDDDDDDDEEEEEro..',
  '.......ooCCCDDDDDDDDDEEEEEEro..',
  '.........ooDDDDDDDDEEEEEEEro...',
  '...........oooDDDDEEEEEEEoo....',
  '..............ooooooooooo......',
];

/** Where the shove landed: white at the heart, gold at the tips. */
const FLASH = [
  '........g......',
  '........y......',
  '........yy.....',
  '..g....yhy...g.',
  '..yy...yhy..yy.',
  '...yhy.yhhyyy..',
  '....yhhhWhhy...',
  '..gyhhWWWWhh...',
  '....hhWWWWWhyyg',
  '....yhhWWWhhy..',
  '...yyyhhWhyhy..',
  '..yy..yhhy.yyy.',
  '.g....yhy....g.',
  '......yy.......',
  '......g........',
];

/**
 * The end of his island, close: lawn (e f g L, dark to pale) over an uneven lip, the first
 * courses of earth (o 2 3, dark to lit), a daisy, a pebble, a blossom, and a vine over the edge.
 */
const LEDGE = [
  '...........................................e.e..e.....',
  '.........................................fefeeffefe...',
  '........................................gfggfgggLggf..',
  'ffgffgffffffffffffffffffffffffffffffffffgggfggggLgLLf.',
  'ggfgffffefeefeeeeefeeeeeefeeeeeefeeeefeffgggLggggLLLgf',
  'gLgggfgggwggggLgggfggggggLgggfgcgggggLgggfggggLggLLLgf',
  'ggLggggLwywgLggggggLlppggLgggLcycgLggggLgggLggggLLLLgf',
  'LLLLLggLLwLLLLLLgggLppmmLLLLLggcLLLLLLLLgggLLLLLLLLLfe',
  'ffeffLLLffefffffLLLLffeffffffLLLfeffffffLLLLfffeffffe.',
  'eoeeoffeoeoeoooeffffeooeoeoooffeoeoeoooeffffeooeoeof..',
  '33o333e3o33333o33ee333o33333o3e33o33333o3ee33o332o.f..',
  '222o22222o222222o22222o22222o222222o22222o22222o...fg.',
  '33o33333o33333o333333o33333o33333o333333o3333o.....e..',
];

/** Blades of that lawn standing in front of him: one pixel each, as x, y and key. */
const BLADES: [number, number, string][] = [
  [5, 59, 'f'], [6, 59, 'g'], [6, 58, 'g'], [7, 59, 'g'], [18, 59, 'g'], [19, 59, 'L'], [19, 58, 'g'], [27, 59, 'g'], [28, 59, 'g'], [28, 58, 'L'], [29, 59, 'f'],
];

/** The moon, lit from the top-left like everything else. */
const MOON = [
  '..lll..',
  '.llllh.',
  'lllllhh',
  'llhlllh',
  'llllhhh',
  '.lhhhh.',
  '..hhh..',
];

/** A night sky's stars, one pixel each, as x, y and key: W bright, a faint. */
const STARS: [number, number, string][] = [
  [4, 3, 'W'], [12, 5, 'a'], [22, 2, 'a'], [30, 6, 'W'], [38, 3, 'a'], [45, 9, 'a'], [60, 14, 'W'], [57, 22, 'a'], [28, 11, 'a'], [61, 48, 'a'], [52, 56, 'W'], [58, 60, 'a'],
];

const RED = FOES[0]!;
// The king's r is one warm line of light coming back up his shadow side.
const KING_INK = { W: '#ffffff', l: YOU.l, b: YOU.b, p: '#efc7a2', m: '#c98f94', n: '#94607a', o: YOU.o, c: YOU.cheek, k: INK, r: '#efc7a2' };
const CROWN_INK = { W: '#ffffff', h: '#fff3a8', y: GOLD, g: '#e09a26', u: '#a85a22', q: '#5a3a14', t: '#36d6c8', T: '#1b9a94', R: '#ee4b5a', D: '#b02a4a' };
const VICTIM_INK = { W: '#ffffff', B: RED.l, C: RED.b, D: RED.d, E: '#7c1a3c', o: RED.o, k: INK };
const FLASH_INK = { W: '#ffffff', h: '#fff3a8', y: GOLD, g: '#e09a26' };
// The ledge borrows from the king to keep the icon's palette small: his dark outline for its deepest earth, his creams for the pebble, his blush for the blossom.
const LEDGE_INK = { e: '#1f4a2e', f: '#2f7838', g: '#5cb848', L: '#8ee060', o: YOU.o, 2: '#7d4a44', 3: '#a8694f', w: '#ffffff', y: GOLD, c: YOU.cheek, l: YOU.l, p: '#efc7a2', m: '#c98f94' };

// In the icon the spark is white, so that it is not taken for part of the crown beside it.
const HIT_INK = { W: '#ffffff', h: '#ffffff', y: '#fff3a8', g: GOLD };
const STAR_INK = { l: '#fff3c4', h: '#e6d59a', W: '#ffffff', a: '#9db0f5' };

/** The icon's sky at one time of day: its bands, top to bottom, and whether there are stars and a moon. */
type Air = { sky: string[]; night: boolean };
// A deep blue, so the icon keeps its edge on a white page and on a dark one.
const DAY: Air = { sky: ['#2152b5', '#2c68cc', '#3a80df'], night: false };
const NIGHT: Air = { sky: ['#141a40', '#1b2452', '#243064'], night: true };

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Whether the game's ordered dither lets `amount` (0 to 1) through at (x, y). */
const dither = (x: number, y: number, amount: number) => amount > (BAYER[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;

/** Flat bands of sky, each melting into the next over `soft` of a band's height in the game's ordered dither. */
const bandedSky = (ctx: Ctx, w: number, h: number, bands: string[], soft: number) => {
  const last = bands.length - 2;
  for (let y = 0; y < h; y++) {
    const t = ((y + 0.5) / h) * bands.length - 0.5;
    const i = Math.max(0, Math.min(last, Math.floor(t)));
    const f = (t - i - 0.5) / soft + 0.5;
    for (let x = 0; x < w; x++) px(ctx, x, y, bands[dither(x, y, f) ? i + 1 : i]!);
  }
};

/** The foe's shadow side on the sunburst: the pink of the sky coming back up it. */
const RIM = '#d98aa5';

/**
 * The icon's pair, the king's body with its top-left at (x, y): the king close up, the foe
 * he has just hit, tipped over beside him, and the spark where they met. `rim` is the
 * light coming back up the foe's shadow side; `grounded` lays his shadow on the lawn.
 */
const shove = (ctx: Ctx, x: number, y: number, rim: string, grounded = false) => {
  if (grounded) {
    ctx.fillStyle = 'rgba(26, 16, 38, 0.45)';
    ctx.fillRect(x + 5, y + 37, 47, 2);
    ctx.fillRect(x + 11, y + 39, 39, 1);
  }
  drawRows(ctx, KING_NEAR, x, y, KING_INK);
  drawRows(ctx, CROWN_NEAR, x + 18, y - 12, CROWN_INK);
  drawRows(ctx, GLINT, x + 24, y - 12, KING_INK);
  drawRows(ctx, SLIME_TILT, x + 51, y - 1, { ...VICTIM_INK, r: rim });
  drawRows(ctx, FLASH, x + 49, y - 6, HIT_INK);
};

/** The banner's king (his body's top-left at x, y) with his crown riding behind. */
const shover = (ctx: Ctx, x: number, y: number) => {
  drawRows(ctx, KING, x, y, KING_INK);
  drawRows(ctx, CROWN, x + 9, y - 9, CROWN_INK);
};

/** The foe he has just hit, its top-left at (x, y); `rim` is the light coming back up its shadow side. */
const flier = (ctx: Ctx, x: number, y: number, rim: string) => drawRows(ctx, VICTIM, x, y, { ...VICTIM_INK, r: rim });

/** Where the shove landed, centred on (x, y). */
const burst = (ctx: Ctx, x: number, y: number) => drawRows(ctx, FLASH, x - 7, y - 7, FLASH_INK);

// ---- the icon ----
// 64 x 64 art pixels: the shove from close in. The king fills the left of the picture and
// runs off its edge; the red foe he has just hit fills the right, tipped over and wide-eyed,
// with one white spark where they met. Both faces sit inside the circle Reddit crops icons
// to. By day it is 30 colours.
const icon = (id: string, scale: number, air: Air) => {
  const S = 64;
  const ctx = artboard(id, S, S, scale);
  bandedSky(ctx, S, S, air.sky, 0.5);
  if (air.night) {
    for (const [x, y, key] of STARS) drawRows(ctx, [key], x, y, STAR_INK);
    drawRows(ctx, MOON, 51, 4, STAR_INK);
  }
  drawRows(ctx, LEDGE, -7, 53, LEDGE_INK);
  // The foe's shadow side keeps its own red here: there is no room for another colour.
  shove(ctx, -18, 21, RED.b);
  for (const [x, y, key] of BLADES) drawRows(ctx, [key], x, y, LEDGE_INK);
};

// ---- the banner ----
// 320 x 64 art pixels at 6x = 1920 x 384: a chain of floating islands, every one a
// different land, the name, and the king shoving a foe off the first of them.
const banner = (id: string, scale: number) => {
  const W = 320;
  const H = 64;
  const ctx = artboard(id, W, H, scale);
  sunburst(ctx, W, H, 92, 40, 44);
  sun(ctx, 292, 22);
  const clouds = cloudSprites();
  ctx.drawImage(clouds[2]!, 2, 6);
  ctx.drawImage(clouds[1]!, 250, 2);
  const mid = makeBank(256, 60, 22, CLOUD_MID);
  for (let x = -30; x < W; x += 256) ctx.drawImage(mid, x, 46);

  // Every islet a different land: golden meadow, the king's green one, ruins, moor, ice, steppe.
  islet(ctx, 4, 42, 3, 2, false, 1);
  islet(ctx, 44, 33, 8, 3, false, 0);
  islet(ctx, 140, 41, 5, 2, false, 4);
  islet(ctx, 192, 34, 4, 2, false, 2);
  islet(ctx, 236, 40, 5, 2, true);
  islet(ctx, 284, 45, 4, 2, false, 3);

  wordmark(ctx, 'PUSHOVER', 107, 4, 17);

  // The one he's just hit, leaving over the edge; the rest watching, waiting their turn or falling.
  flier(ctx, 115, 31, '#d98aa5');
  shover(ctx, 68, 24);
  burst(ctx, 111, 45);
  drawSlime(ctx, 20, 52, FOES[5]!, { frame: 'idle', lookX: 1, lookY: 0, blink: false, crown: false });
  drawSlime(ctx, 164, 52, FOES[1]!, { frame: 'idle', lookX: -1, lookY: 0, blink: false, crown: false, face: 'scared' });
  drawSlime(ctx, 209, 45, FOES[3]!, { frame: 'idle', lookX: -1, lookY: 0, blink: false, crown: false });
  foe(ctx, 230, 62, FOES[5]!, 'tall', 'scared');
  drawSlime(ctx, 252, 50, FOES[2]!, { frame: 'idle', lookX: -1, lookY: 0, blink: false, crown: false });
  drawSlime(ctx, 272, 51, FOES[4]!, { frame: 'low', lookX: -1, lookY: 0, blink: false, crown: false });
  drawSlime(ctx, 300, 56, FOES[0]!, { frame: 'idle', lookX: -1, lookY: 0, blink: true, crown: false });

  const front = makeBank(256, 60, 33, CLOUD_FRONT);
  for (let x = -90; x < W; x += 256) ctx.drawImage(front, x, 57);
};

// The same scene cut to Reddit's desktop banner, 1072 x 128 or bigger: 335 x 40 art pixels
// at 8x = 2680 x 320. The king and his shove on the left, the name in the middle, the
// waiting foes on their islets to the right.
const bannerWide = (id: string, scale: number) => {
  const W = 335;
  const H = 40;
  const ctx = artboard(id, W, H, scale);
  sunburst(ctx, W, H, 70, 22, 40);
  sun(ctx, 318, 12);
  const clouds = cloudSprites();
  ctx.drawImage(clouds[2]!, 6, 1);
  ctx.drawImage(clouds[1]!, 262, 0);
  const mid = makeBank(256, 60, 22, CLOUD_MID);
  for (let x = -30; x < W; x += 256) ctx.drawImage(mid, x, 33);

  islet(ctx, 2, 27, 3, 2, false, 1);
  islet(ctx, 34, 21, 8, 3, false, 0);
  islet(ctx, 168, 27, 4, 2, false, 4);
  islet(ctx, 238, 24, 4, 2, false, 2);
  islet(ctx, 284, 27, 5, 2, true);

  wordmark(ctx, 'PUSHOVER', 112, 4, 17);

  flier(ctx, 105, 18, '#d98aa5');
  shover(ctx, 58, 11);
  burst(ctx, 101, 32);
  drawSlime(ctx, 18, 37, FOES[5]!, { frame: 'idle', lookX: 1, lookY: 0, blink: false, crown: false });
  drawSlime(ctx, 192, 38, FOES[1]!, { frame: 'idle', lookX: -1, lookY: 0, blink: false, crown: false, face: 'scared' });
  drawSlime(ctx, 255, 35, FOES[3]!, { frame: 'idle', lookX: -1, lookY: 0, blink: false, crown: false });
  drawSlime(ctx, 298, 38, FOES[2]!, { frame: 'idle', lookX: -1, lookY: 0, blink: false, crown: false });
  drawSlime(ctx, 318, 38, FOES[4]!, { frame: 'low', lookX: -1, lookY: 0, blink: true, crown: false });

  const front = makeBank(256, 60, 33, CLOUD_FRONT);
  for (let x = -90; x < W; x += 256) ctx.drawImage(front, x, 37);
};

const start = () => {
  document.body.style.margin = '0';
  document.body.style.background = '#1d1236';
  icon('icon', 8, DAY); // 512 x 512, the subreddit's icon
  banner('banner', 6); // 1920 x 384
  bannerWide('banner-wide', 8); // 2680 x 320, Reddit's desktop banner
  icon('icon-large', 16, DAY); // 1024 x 1024, the app's own icon
  icon('icon-night', 8, NIGHT); // the same after dark, kept as an alternate
  icon('icon-night-large', 16, NIGHT);
  poster('featuring', 150, 100, 10, 4, 42, 8, 3, 11, 2, [[104, 70, 1, 'squash'], [134, 56, 2, 'tall'], [114, H_FALL, 5, 'tall']]); // 1500 x 1000
  poster('tile', 220, 100, 8, 6, 32, 80, 5, 14, 3, [[110, 50, 1, 'squash'], [134, 66, 2, 'tall'], [160, 47, 4, 'squash'], [142, H_FALL, 5, 'tall'], [184, 80, 3, 'tall']]); // 1760 x 800
  videoCard('backdrop', false); // 1500 x 1000, behind the video: sky only, so the words stand clear
  videoCard('video-card'); // 1500 x 1000, opens and closes the video
  document.body.dataset.ready = '1';
};
start();
