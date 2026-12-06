import { DIRS } from './dirs.ts';
import { PROP_SPECS } from './props.ts';
import { MAX_POWER, STAY, beginTurn, createState, doomed, endTurn, feels, isMoving, liveTerrain, movesAt, outs, step, youFell } from './sim.ts';
import type { Level, Move, SimEvent, State } from './sim.ts';

/**
 * Whether the island's thing does its trick later than the push (a dragon's fire and a
 * trapdoor on turn 2, the tide after it, a storm cloud or tornado that moves on):
 * then the feed card plays turn 2 as well, so you see it happen.
 */
export const actsLater = (level: Level): boolean =>
  !!level.tide ||
  (level.props ?? []).some((p) => {
    const spec = PROP_SPECS[p.kind];
    return spec.doom?.when === 'odd' || !!spec.move;
  });

/** Whether anything in these events is the island's thing at work. */
const thingAt = (level: Level, events: SimEvent[], turn: number): boolean =>
  events.some((e) => {
    switch (e.kind) {
      case 'bonk':
        return e.prop !== undefined;
      case 'fling':
        return true;
      case 'fall':
        return doomed(level, e.x, e.y, turn, e.vx === 0 && e.vy === 0);
      case 'sink':
        return true;
      case 'hit':
        return !!level.jelly;
      default:
        return false;
    }
  });

/** Plays one turn on `s`, saying whether the island's thing touched anyone in it. */
const turnUses = (level: Level, s: State, turn: number, yours: Move): boolean => {
  let used = thingAt(level, beginTurn(s, level, movesAt(level, s, turn, yours)), turn);
  while (isMoving(s)) {
    const before = s.bodies.map((b) => ({ x: b.x, y: b.y, v: Math.abs(b.vx) + Math.abs(b.vy) }));
    if (thingAt(liveTerrain(level, s), step(s, level), turn)) used = true;
    // Through a portal: a jump further than the slide could carry it in one tick.
    if (!used && s.bodies.some((b, i) => b.alive && Math.abs(b.x - before[i]!.x) + Math.abs(b.y - before[i]!.y) > before[i]!.v + 4)) used = true;
    if (!used && s.bodies.some((b) => b.alive && (b.vx !== 0 || b.vy !== 0) && feels(liveTerrain(level, s).props, b.x, b.y, turn))) used = true;
  }
  for (const b of s.bodies) {
    b.vx = 0;
    b.vy = 0;
  }
  if (thingAt(level, endTurn(s, level), turn)) used = true;
  return used;
};

/**
 * The push shown to teach the game (on the feed card, and by the hand the first time
 * someone plays). Daily islands carry it worked out ahead (`show`); see showOf. Above all it shows the island's thing at work: a push whose slide
 * (or the turn after, for things that act later) runs into the thing. Then, as
 * before, one that sends one foe off and keeps you on, the gentlest such, so it gives
 * little of the island away. Null if no push does either.
 */
/** The same island with its thing taken away. */
const bare = (level: Level): Level => {
  const { props: _props, tide: _tide, jelly: _jelly, ...rest } = level;
  return rest;
};

/** Plays the card's turns (one, or two when the thing acts later) and says where everyone ends up. */
const playCard = (level: Level, move: Move, turns: number) => {
  const s = createState(level);
  let used = turnUses(level, s, 0, move);
  const fell = youFell(s);
  const off = outs(s);
  if (turns > 1 && !fell && turnUses(level, s, 1, STAY)) used = true;
  return { s, used, fell, off };
};

/**
 * How much the thing changed what happened: the same push played with and without it,
 * and how far apart everyone ends up (going off the island in one and not the other
 * counts a lot). A slime that only grazes the thing changes little.
 */
const difference = (a: State, b: State): number =>
  a.bodies.reduce((sum, x, i) => {
    const y = b.bodies[i]!;
    if (x.alive !== y.alive) return sum + 80;
    return sum + (x.alive ? Math.abs(x.x - y.x) + Math.abs(x.y - y.y) : 0);
  }, 0);

/** A push whose result the thing changes by at least this much shows the thing at work. */
const SHOWS = 16;

export const teach = (level: Level): { move: Move; used: boolean } | null => {
  const thing = !!level.tide || !!level.jelly || !!level.props?.length;
  const turns = thing && actsLater(level) ? 2 : 1;
  const plain = bare(level);
  let best: { move: Move; used: boolean } | null = null;
  let bestRank = -Infinity;
  for (let p = 3; p <= MAX_POWER; p++)
    for (let d = 0; d < DIRS; d += 2) {
      const move = { d, p };
      const run = playCard(level, move, turns);
      if (run.fell) continue;
      // How much the thing mattered: nothing at all if nobody met it.
      const change = thing && run.used ? difference(run.s, playCard(plain, move, turns).s) : 0;
      // A tide island always shows the tide (the card plays turn 2).
      const shows = !!level.tide || change >= SHOWS;
      if (!shows && run.off === 0) continue;
      // Showing the thing counts most, then sending off one foe (more gives more away),
      // then how much the thing changed.
      const rank = (shows ? 1000 : 0) + (run.off === 0 ? 0 : 300 - run.off * 10) + Math.min(change, 250);
      if (rank <= bestRank) continue;
      bestRank = rank;
      best = { move, used: shows };
    }
  return best;
};

export const showPush = (level: Level): Move | null => teach(level)?.move ?? null;

/** The island's teaching push: worked out ahead for daily islands, here for the rest. */
export const showOf = (level: Level): Move | null => level.show ?? showPush(level);
