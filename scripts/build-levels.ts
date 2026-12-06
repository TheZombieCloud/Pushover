// Builds the daily island pool: src/shared/levels.json.
//
//   npm run levels
//
// Seven tiers, one per weekday (Monday easiest, Sunday hardest), 52 islands each.
// Every day but Monday has a rule of its own: Tuesday bumpers, Wednesday boulders,
// Thursday cracked grass, Friday ice and fences, Saturday wind and a bomb, Sunday
// boulders, ice and a bomb. On top of that every island features one thing from
// props.ts (mud, portals, a UFO...), dealt round in turn so each day of the week
// meets all of them; Monday leaves out the ones that can knock you out. Each island
// also gets a bonus star: two off with one push
// when the solver's line has such a push, otherwise clearing it with a turn to spare.
// Each candidate is generated from a seed and solved by beam search. It is kept only
// if every foe can be pushed off with turns to spare: the solver has to clear the
// island in `spare` fewer turns than the player gets, so there is room for a wasted
// push or a plan that is not the best one. The weekend is stricter: no turn to
// spare on Sunday, and on both days the island must not fall to a habit (take the
// best push right now, ram the nearest foe, never move), so it needs a plan.
//
// Each day has its own run of seeds and is saved to .levels-parts/ as soon as it is
// done, stamped with a fingerprint of the code that made it. A build that is stopped
// (a reboot) picks up where it was: days already saved by the same code are kept.
// DAYS=Mon,Sun builds only those days, so several builds can run side by side; the
// one that finishes the last day writes levels.json.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirFor } from '../src/shared/dirs.ts';
import { generate } from '../src/shared/gen.ts';
import type { GenOptions } from '../src/shared/gen.ts';
import { PROP_SPECS, THING_KINDS } from '../src/shared/props.ts';
import type { ThingKind } from '../src/shared/props.ts';
import { teach } from '../src/shared/show.ts';
import { solve } from '../src/shared/solve.ts';
import { AIM_MOVES, STAY, cloneState, createState, outs, playTurn, runLevel, youFell } from '../src/shared/sim.ts';
import type { Level, Move, State } from '../src/shared/sim.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PER_TIER = Number(process.env.PER_TIER ?? 52);

/** `pair`: two things on the island, not one (later in the week). */
type Tier = GenOptions & { day: string; spare: number; plan?: boolean; pair?: boolean };
const TIERS: Tier[] = [
  { day: 'Mon', foes: 2, turns: 4, spare: 2 },
  { day: 'Tue', foes: 3, turns: 4, spare: 2, bumpers: [2, 3] },
  { day: 'Wed', foes: 3, turns: 4, spare: 2, rocks: [2, 4] },
  { day: 'Thu', foes: 4, turns: 5, spare: 2, crumble: true, pair: true },
  { day: 'Fri', foes: 4, turns: 5, spare: 1, ice: true, fences: [2, 3], pair: true },
  { day: 'Sat', foes: 5, turns: 5, spare: 1, wind: true, bombs: 1, pair: true },
  { day: 'Sun', foes: 5, turns: 5, spare: 1, plan: true, rocks: [2, 3], ice: true, bombs: 1, pair: true },
];
const genOptions = ({ day: _day, spare: _spare, plan: _plan, pair: _pair, ...opt }: Tier): GenOptions => opt;

/** A way of playing that needs no thought: one rule, applied every turn. */
type Habit = (level: Level, state: State, turn: number) => Move;

const playHabit = (level: Level, habit: Habit): number => {
  const state = createState(level);
  for (let t = 0; t < level.turns; t++) {
    playTurn(state, level, t, habit(level, state, t));
    if (youFell(state)) return 0;
    if (outs(state) === level.foes.length) break;
  }
  return outs(state);
};

/** Take whichever push knocks the most off right away. */
const greedy: Habit = (level, state, turn) => {
  let best: Move = STAY;
  let most = -1;
  for (const m of AIM_MOVES) {
    const s = cloneState(state);
    playTurn(s, level, turn, m);
    if (!youFell(s) && outs(s) > most) {
      most = outs(s);
      best = m;
    }
  }
  return best;
};

/** Ram whoever is nearest, at a fixed strength. */
const ram =
  (p: number): Habit =>
  (_level, state) => {
    const me = state.bodies[0]!;
    let near: State['bodies'][number] | null = null;
    for (const b of state.bodies.slice(1)) {
      if (!b.alive) continue;
      if (!near || (b.x - me.x) ** 2 + (b.y - me.y) ** 2 < (near.x - me.x) ** 2 + (near.y - me.y) ** 2) near = b;
    }
    return near ? { d: dirFor(near.x - me.x, near.y - me.y), p } : STAY;
  };

const HABITS: Habit[] = [greedy, ram(6), ram(4), ram(2), () => STAY];

export type PoolLevel = Level & { id: string; tier: number; rate: number; solution: Move[] };

/** Things that can knock you out (or wash or shake you off), kept off Monday islands. */
const risky = (k: ThingKind) => k === 'tide' || PROP_KINDS_RISKY.some((p) => p === k);
const PROP_KINDS_RISKY = Object.entries(PROP_SPECS).flatMap(([k, spec]) => (spec.hazard ? [k] : []));
/** After this many seeds without the wanted thing fitting, move on to the next thing. */
const GIVE_UP = 600;

/** The code an island depends on: a saved day is kept only if none of it has changed. */
const SOURCES = ['scripts/build-levels.ts', 'src/shared/gen.ts', 'src/shared/sim.ts', 'src/shared/solve.ts', 'src/shared/props.ts', 'src/shared/show.ts', 'src/shared/dirs.ts'];
const stamp = createHash('sha1')
  .update(SOURCES.map((f) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n')).join('|') + PER_TIER)
  .digest('hex');
const parts = join(root, '.levels-parts');
mkdirSync(parts, { recursive: true });
type Part = { stamp: string; levels: PoolLevel[] };
const partFile = (tier: Tier) => join(parts, `${tier.day}.json`);
const saved = (tier: Tier): PoolLevel[] | null => {
  if (!existsSync(partFile(tier))) return null;
  const part: Part = JSON.parse(readFileSync(partFile(tier), 'utf8'));
  return part.stamp === stamp ? part.levels : null;
};
const only = process.env.DAYS?.split(',');

const started = Date.now();
for (const [ti, tier] of TIERS.entries()) {
  if (only && !only.includes(tier.day)) continue;
  if (saved(tier)) {
    console.log(`${tier.day}: already built`);
    continue;
  }
  let seed = 1000 + ti * 1_000_000;
  const kept: PoolLevel[] = [];
  let tried = 0;
  const things = THING_KINDS.filter((k) => ti > 0 || !risky(k));
  let turn = ti * 7;
  let misses = 0;
  while (kept.length < PER_TIER) {
    seed++;
    tried++;
    if (misses >= GIVE_UP) {
      console.log(`  ${tier.day}: no island for ${things[turn % things.length]}${tier.pair ? ' and its partner' : ''} after ${GIVE_UP} seeds, skipping it`);
      turn++;
      misses = 0;
    }
    misses++;
    const thing = things[turn % things.length]!;
    // Later in the week a second thing joins it, a different one each island.
    const second = things[(turn * 7 + 3) % things.length]!;
    const also = tier.pair ? (second === thing ? things[(turn * 7 + 4) % things.length]! : second) : undefined;
    const raw = generate(seed, { ...genOptions(tier), thing, ...(also ? { also } : {}) });
    if (!raw) continue;
    // Solve it in fewer turns than the player will get.
    const best = solve({ ...raw, turns: tier.turns - tier.spare }, 24);
    if (best.score < tier.foes) continue;
    // One push that clears everything is no puzzle, even on a Monday.
    if (best.moves.length < 2) continue;
    if (tier.plan && (solve(raw, 1).score >= tier.foes || HABITS.some((h) => playHabit(raw, h) >= tier.foes))) continue;
    // The bonus star: a double knock-off if the solver's line has one, else a spare turn.
    const combo = runLevel({ ...raw, star: 'combo' }, best.moves).star === true;
    const level: Level = { ...raw, par: best.score, star: combo ? 'combo' : 'spare' };
    const rate = 0;
    // The feed card must show the thing at work: skip islands where no push uses it.
    const show = teach(level);
    if (thing && !show?.used) continue;
    kept.push({ id: `${tier.day.toLowerCase()}-${seed}`, tier: ti, rate, ...level, ...(show ? { show: show.move } : {}), solution: best.moves });
    turn++;
    misses = 0;
  }
  const part: Part = { stamp, levels: kept };
  writeFileSync(partFile(tier), JSON.stringify(part));
  console.log(`${tier.day}: ${kept.length} kept of ${tried} tried (${Math.round((Date.now() - started) / 1000)}s)`);
}

const pool = TIERS.map(saved);
const missing = TIERS.filter((_, i) => !pool[i]).map((t) => t.day);
if (missing.length) console.log(`levels.json not written yet: still to build ${missing.join(', ')}`);
else {
  writeFileSync(join(root, 'src/shared/levels.json'), JSON.stringify(pool));
  rmSync(parts, { recursive: true, force: true });
  console.log('wrote src/shared/levels.json');
}
