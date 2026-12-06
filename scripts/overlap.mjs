// Looks for words that cover each other on the play screen, for someone playing for the
// first time and for someone meeting a thing for the first time, on every daily island:
//   npx vite build --config demo/vite.config.ts && node scripts/overlap.mjs
//   node scripts/overlap.mjs --days Sat,Sun --weeks 0-9 --sizes 390x750@3 --jobs 6 --out recordings/overlap
// Sizes are the game's window in CSS pixels, with the screen's pixel ratio after an @.
// The demo build publishes what the scene draws each frame (src/client/marks.ts): the
// name tags of new things, the "!" signs, the pointing hand. This script reads those and
// the page's own text, and reports every pair that shares pixels, any tag that is cut off
// by the edge of the picture, and any tag that moves while the hand is showing its drag.
// Writes recordings/overlap/report.json and a still of each kind of fault it finds.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = join(root, 'dist-demo');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const out = join(root, arg('out', 'recordings/overlap'));
const DAYS = arg('days', 'Mon,Tue,Wed,Thu,Fri,Sat,Sun').split(',');
const [weekFrom, weekTo] = arg('weeks', '0-51').split('-').map(Number);
const SIZES = arg('sizes', '360x640@3,390x750@3,1000x700@1,760x500@1').split(',').map((s) => {
  const [size, ratio = '1'] = s.split('@');
  const [w, h] = size.split('x').map(Number);
  return { w, h, ratio: Number(ratio), name: size };
});
const JOBS = Number(arg('jobs', '6'));
const STILLS = Number(arg('stills', '4'));

const browserPath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((p) => p && existsSync(p));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const server = createServer((req, res) => {
  const path = join(site, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!path.startsWith(site) || !existsSync(path)) return void res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

/** Everything with words or a sign on it right now, in page pixels. Runs in the page. */
const snapshot = () => {
  const canvas = document.querySelector('canvas.scene');
  if (!canvas) return null;
  const [bx, by, scale] = canvas.dataset.board.split(',').map(Number);
  const c = canvas.getBoundingClientRect();
  const toPage = (m) => ({ ...m, x: c.left + (bx + m.x) * scale, y: c.top + (by + m.y) * scale, w: m.w * scale, h: m.h * scale });
  const boxes = (window.__marks ?? []).map(toPage);
  JSON.parse(canvas.dataset.slimes).forEach((s, i) => {
    if (s.alive) boxes.push(toPage({ what: i === 0 ? 'your slime' : 'slime', x: s.x - 7, y: s.y - (i === 0 ? 16 : 11), w: 14, h: i === 0 ? 19 : 14 }));
  });
  const walker = document.createTreeWalker(document.querySelector('.play'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.textContent.trim();
    if (!text || getComputedStyle(node.parentElement).visibility === 'hidden') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const cls = node.parentElement.closest('[class]')?.className.split(' ')[0] ?? node.parentElement.tagName.toLowerCase();
    // A line's box is taller than its letters: keep the middle three fifths.
    for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) boxes.push({ what: `page:${cls}`, text: text.slice(0, 48), x: r.left, y: r.top + r.height * 0.2, w: r.width, h: r.height * 0.6 });
  }
  return { boxes, scale, canvas: { x: c.left, y: c.top, w: c.width, h: c.height }, view: { w: innerWidth, h: innerHeight } };
};

const shared = (a, b) => [Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)];
const kindOf = (b) => (b.what.startsWith('tag:') ? 'tag' : b.what.startsWith('page:') ? 'page' : b.what.startsWith('name:') ? 'name' : b.what);
const label = (b) => (b.what.startsWith('tag:') ? `the ${b.what.slice(4)} tag` : b.what.startsWith('page:') ? `"${b.text}"` : b.what === 'badge' ? 'a "!" sign' : b.what === 'hand' ? 'the hand' : b.what.startsWith('name:') ? `the name ${b.what.slice(5)}` : b.what);

/** The faults in one snapshot, as short sentences keyed by kind. */
const faults = (snap) => {
  const found = [];
  const { boxes, scale, view } = snap;
  // More than a pixel of art shared each way: the dark edge round every letter may touch.
  const hit = (a, b) => {
    const [w, h] = shared(a, b);
    return w > scale && h > scale;
  };
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    const ka = kindOf(a);
    if ((ka === 'tag' || ka === 'name') && (a.x < 0 || a.y < 0 || a.x + a.w > view.w || a.y + a.h > view.h)) found.push(['cut off', `${label(a)} runs off the screen`]);
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      const kb = kindOf(b);
      if (a.what === b.what && ka !== 'page') continue; // lines of one tag, or two signs
      if (!hit(a, b)) continue;
      const pair = [ka, kb].sort().join('+');
      // Words on words, and words on the signs and the hand.
      if (pair === 'tag+tag') found.push(['tag on tag', `${label(a)} and ${label(b)}`]);
      else if (pair === 'badge+tag') found.push(['tag on "!"', `${label(ka === 'tag' ? a : b)} covers a "!" sign`]);
      else if (pair === 'hand+tag') found.push(['hand on tag', `the hand passes over ${label(ka === 'tag' ? a : b)}`]);
      else if (pair === 'page+tag') found.push(['tag on page text', `${label(ka === 'tag' ? a : b)} and ${label(ka === 'page' ? a : b)}`]);
      else if (pair === 'name+name') found.push(['name on name', `${label(a)} and ${label(b)}`]);
      else if (pair === 'badge+name') found.push(['name on "!"', `${label(ka === 'name' ? a : b)} covers a "!" sign`]);
      else if (pair === 'hand+name') found.push(['hand on name', `the hand passes over ${label(ka === 'name' ? a : b)}`]);
      else if (pair === 'name+slime' || pair === 'name+your slime') found.push(['name on slime', `${label(ka === 'name' ? a : b)} covers ${ka === 'your slime' || kb === 'your slime' ? 'your slime' : 'another slime'}`]);
      else if (pair === 'name+tag') found.push(['tag on name', `${label(ka === 'tag' ? a : b)} covers a player name`]);
      else if (pair === 'page+page' && a.text !== b.text) found.push(['page text on page text', `${label(a)} and ${label(b)}`]);
      else if (pair === 'badge+page' || pair === 'name+page') found.push(['page text on the board', `${label(ka === 'page' ? a : b)} covers ${label(ka === 'page' ? b : a)}`]);
      else if (pair === 'page+slime' || pair === 'page+your slime') found.push(['page text on slime', `${label(ka === 'page' ? a : b)} covers ${ka === 'your slime' || kb === 'your slime' ? 'your slime' : 'a slime'}`]);
      else if (pair === 'slime+tag' || pair === 'tag+your slime') found.push(['tag on slime', `${label(ka === 'tag' ? a : b)} covers ${ka === 'your slime' || kb === 'your slime' ? 'your slime' : 'a slime'}`]);
    }
  }
  return found;
};

const browser = await chromium.launch({ executablePath: browserPath });
const jobs = [];
for (const size of SIZES) for (const day of DAYS) for (let week = weekFrom; week <= weekTo; week++) jobs.push({ size, day, week });
const report = { checked: 0, broken: [], faults: [], moved: [], names: { slimes: 0, shown: 0, short: [] } };
const stills = {};
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const still = async (page, kind, where) => {
  stills[kind] = (stills[kind] ?? 0) + 1;
  if (stills[kind] > STILLS) return;
  await page.screenshot({ path: join(out, `${kind.replace(/[^a-z]+/gi, '-')}-${where.replace(/[^a-z0-9]+/gi, '-')}.png`) });
};

const run = async ({ size, day, week }) => {
  const where = `${day} ${week} at ${size.name}`;
  const context = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.ratio });
  const page = await context.newPage();
  let crashed = null;
  page.on('pageerror', (e) => (crashed = e.message));
  const note = async (who, when, snap) => {
    const seen = new Set();
    for (const [kind, what] of faults(snap)) {
      const line = `${kind}|${what}`;
      if (seen.has(line)) continue;
      seen.add(line);
      report.faults.push({ where, who, when, kind, what });
      await still(page, kind, `${where} ${who} ${when}`);
    }
  };
  try {
    // who: someone on their first push ever (the hand shows) or a regular, meeting this
    // island's things for the first time; then the same two on an island whose slimes
    // stand for real players (names over the slimes and listed at the top), first with
    // nothing new to meet, then with.
    const WHO = [['new player', ''], ['regular', '&newcomer=0'], ['new player, named slimes', '&names=1&met=1'], ['regular, named slimes, new things', '&names=1&newcomer=0']];
    for (const [who, query] of WHO) {
      await page.goto(`${base}/game.html?s=fresh&day=${day}&week=${week}${query}`);
      await page.waitForFunction(() => window.__demo, null, { timeout: 8000 });
      await page.getByRole('button', { name: /^Play$/ }).click();
      await page.waitForFunction(() => window.__marks && document.querySelector('.hint'), null, { timeout: 8000 });
      await page.waitForTimeout(250);
      // Named slimes with nothing new to meet: how many of the names made it onto the island?
      if (query.includes('met=1')) {
        const [named, shown] = await page.evaluate(() => [document.querySelectorAll('.roster span').length, new Set((window.__marks ?? []).filter((m) => m.what.startsWith('name:')).map((m) => m.what)).size]);
        report.names.slimes += named;
        report.names.shown += shown;
        if (shown < named) report.names.short.push({ where, named, shown });
      }
      // Before touching anything. A new player watches the hand's whole loop (170 frames).
      const range = {};
      // A new player's hand: watch it go out and be put away again, however fast the frames come.
      const hands = who.startsWith('new player');
      const until = Date.now() + (hands ? 7000 : 200);
      let n = 0;
      let seen = false;
      let gone = false;
      do {
        const snap = await page.evaluate(snapshot);
        const shown = snap.boxes.some((b) => b.what === 'hand');
        if (shown) seen = true;
        else if (seen) gone = true;
        // Tags bob a pixel up and down: what counts as moving is a new place.
        const tags = snap.boxes.filter((b) => b.what.startsWith('tag:'));
        for (const name of new Set(tags.map((b) => b.what))) {
          const first = tags.find((b) => b.what === name);
          const [x, y] = [first.x / snap.scale, first.y / snap.scale];
          const r = (range[name] ??= { x0: x, x1: x, y0: y, y1: y });
          Object.assign(r, { x0: Math.min(r.x0, x), x1: Math.max(r.x1, x), y0: Math.min(r.y0, y), y1: Math.max(r.y1, y) });
        }
        if (n++ % 6 === 0 || snap.boxes.some((b) => b.what === 'hand')) await note(who, 'before aiming', snap);
        await page.waitForTimeout(45);
      } while (Date.now() < until && !(hands && gone));
      if (hands && !seen) report.faults.push({ where, who, when: 'before aiming', kind: 'no hand', what: 'the hand never showed' });
      const jumped = Object.entries(range).filter(([, r]) => r.x1 - r.x0 > 0.5 || r.y1 - r.y0 > 2.5).map(([name]) => name.slice(4));
      if (jumped.length) {
        report.moved.push({ where, who, tags: jumped.join(', ') });
        await still(page, 'tags move', `${where} ${who}`);
      }
      // Aim at the nearest slime, half power: the tags make way for your arrow.
      const aim = await page.evaluate(() => {
        const canvas = document.querySelector('canvas.scene');
        const [bx, by, scale] = canvas.dataset.board.split(',').map(Number);
        const c = canvas.getBoundingClientRect();
        const [you, ...foes] = JSON.parse(canvas.dataset.slimes);
        const near = foes.filter((f) => f.alive).sort((a, b) => Math.hypot(a.x - you.x, a.y - you.y) - Math.hypot(b.x - you.x, b.y - you.y))[0] ?? { x: you.x + 1, y: you.y };
        const d = Math.hypot(near.x - you.x, near.y - you.y) || 1;
        const at = (r) => [c.left + (bx + you.x + ((near.x - you.x) / d) * r) * scale, c.top + (by + you.y + ((near.y - you.y) / d) * r) * scale];
        return [at(4), at(40)];
      });
      await page.mouse.move(...aim[0]);
      await page.mouse.down();
      await page.mouse.move(...aim[1], { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(120);
      await note(who, 'while aiming', await page.evaluate(snapshot));
      if (who.startsWith('new player')) {
        // Hold still: the turn plays out as a preview, under its own label.
        const shown = await page.waitForSelector('.preview-tag', { timeout: 6000 }).catch(() => null);
        if (shown) {
          await page.waitForTimeout(300);
          await note(who, 'during the preview', await page.evaluate(snapshot));
        }
      }
    }
    report.checked++;
  } catch (e) {
    report.broken.push({ where, why: (crashed ?? e.message).split('\n')[0].slice(0, 160) });
  }
  await context.close();
};

let next = 0;
const started = Date.now();
await Promise.all(
  Array.from({ length: JOBS }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      await run(job);
      if (next % 50 === 0) console.log(`${next} of ${jobs.length} (${Math.round((Date.now() - started) / 1000)}s)`);
    }
  })
);
await browser.close();
server.close();

writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1));
const byKind = {};
for (const f of report.faults) (byKind[f.kind] ??= []).push(f);
console.log(`\n${report.checked} of ${jobs.length} island screens checked, ${report.broken.length} would not load`);
for (const b of report.broken.slice(0, 5)) console.log(`  would not load: ${b.where}: ${b.why}`);
for (const [kind, list] of Object.entries(byKind)) {
  const islands = new Set(list.map((f) => f.where)).size;
  console.log(`${kind}: ${list.length} times on ${islands} screens`);
  for (const f of list.slice(0, 4)) console.log(`  ${f.where}, ${f.who}, ${f.when}: ${f.what}`);
}
console.log(`players' names shown by their slimes: ${report.names.shown} of ${report.names.slimes} (${report.names.short.length} screens leave one out)`);
console.log(`tags that move before you touch anything: ${report.moved.length} screens`);
for (const m of report.moved.slice(0, 4)) console.log(`  ${m.where}, ${m.who}: ${m.tags}`);
if (!report.faults.length && !report.moved.length && !report.broken.length) console.log('nothing overlaps');
