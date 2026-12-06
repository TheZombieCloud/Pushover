/*
 * Things that can sit on an island, besides boulders, bumpers and fences. Each one
 * does what its name says, and is put together from a few kinds of physics (see
 * sim.ts), so the server replays them exactly like everything else:
 *
 *   solid   a round obstacle slimes bounce off, as hard as `bounce` says. `breaks`
 *           goes after its first real hit; `punch` throws whatever touches it the
 *           way the thing points.
 *   bar     a straight obstacle the way the thing points, `half` long each side.
 *   pad     a patch of ground, `r` across from its middle, that acts on anything
 *           sliding over it: `drag` slows it, `boost` speeds it on, `pull` draws it to
 *           the middle (or away, below 0), `spin` swirls it clockwise, `steer` turns
 *           it to go the way the thing points, `warp` sends it out of the other portal.
 *   beam    a stream of air in front of the thing, `len` long and `half` wide.
 *   doom    ground a slime can't survive: its body over the outline `r` round the
 *           thing (or round its line, for a bar, which can sit `ahead` of it). `when`
 *           = 'odd' only on turns 2 and 4; 'rest' only for a slime that comes to rest.
 *
 * Most of these only act on slimes already sliding. The tornado also flings when you
 * push (`fling`), and the tornado and the storm cloud move a step along the way they
 * point every turn (`move`). Two things change the whole island instead (tide, jelly):
 * they are fields of the level, like ice and wind.
 */

export const PROP_KINDS = [
  // Things that belong on a floating island.
  'mud',
  'log',
  'mushroom',
  // A stretch: magic, gadgets and beasts.
  'lava',
  'magnet',
  'fan',
  'arrow',
  'trapdoor',
  'portal',
  'blackhole',
  'dragon',
  'cloud',
  'tornado',
  // Things that don't belong at all.
  'ufo',
  'glove',
  'cannon',
  'pin',
] as const;
export type PropKind = (typeof PROP_KINDS)[number];

/** One thing on an island. `d` is the way it points (0-71, a multiple of 9), for those that point. */
export type Prop = { kind: PropKind; x: number; y: number; d?: number };

export type PropSpec = {
  solid?: { r: number; bounce: number; breaks?: boolean; punch?: number };
  bar?: { half: number; bounce: number };
  pad?: { r: number; drag?: number; boost?: number; pull?: number; spin?: number; steer?: boolean; warp?: boolean };
  beam?: { len: number; half: number; push: number };
  doom?: { r: number; bar?: number; ahead?: number; when?: 'odd' | 'rest' };
  /** When you push: flings away anyone within `r` of where it now stands. */
  fling?: { r: number; kick: number };
  /** Moves this far the way it points at the end of every turn. */
  move?: number;
  /** It points a way, and the editor turns it. */
  aimed?: boolean;
  /** How far from its middle it takes up the grass: for placing it and keeping things apart. */
  room: number;
  /** Knocks slimes out: kept off Monday islands. */
  hazard?: boolean;
  /** In the air, not on the grass: it stays when the ground under it sinks. */
  flies?: boolean;
};

export const PROP_SPECS: Record<PropKind, PropSpec> = {
  mud: { pad: { r: 11, drag: 0.11 }, room: 11 },
  log: { bar: { half: 14, bounce: 0.7 }, aimed: true, room: 14 },
  mushroom: { solid: { r: 9, bounce: 1.2 }, room: 10 },
  lava: { doom: { r: 3, bar: 12 }, aimed: true, room: 13, hazard: true },
  magnet: { solid: { r: 5, bounce: 0.5 }, pad: { r: 40, pull: 0.045 }, room: 6 },
  fan: { solid: { r: 5, bounce: 0.5 }, beam: { len: 56, half: 11, push: 0.07 }, aimed: true, room: 6 },
  arrow: { pad: { r: 6, steer: true }, aimed: true, room: 6 },
  trapdoor: { doom: { r: 7, when: 'odd' }, room: 9, hazard: true },
  portal: { pad: { r: 5, warp: true }, room: 7 },
  blackhole: { pad: { r: 34, pull: 0.09 }, doom: { r: 5 }, room: 9, hazard: true },
  dragon: { solid: { r: 8, bounce: 0.4 }, doom: { r: 6, bar: 20, ahead: 30, when: 'odd' }, aimed: true, room: 9, hazard: true },
  cloud: { doom: { r: 9, when: 'rest' }, move: 16, aimed: true, room: 9, hazard: true, flies: true },
  tornado: { pad: { r: 12, spin: 0.25, pull: -0.06 }, fling: { r: 12, kick: 2.2 }, move: 16, aimed: true, room: 12, flies: true },
  ufo: { doom: { r: 12, when: 'rest' }, room: 12, hazard: true, flies: true },
  glove: { solid: { r: 5, bounce: 0.3, punch: 2.4 }, aimed: true, room: 6 },
  cannon: { pad: { r: 6, steer: true, boost: 0.35 }, aimed: true, room: 7 },
  pin: { solid: { r: 5, bounce: 0.3, breaks: true }, room: 6 },
};

/** The island-wide things, as fields of a level. */
export const ISLAND_THINGS = ['tide', 'jelly'] as const;
export type IslandThing = (typeof ISLAND_THINGS)[number];
export type ThingKind = PropKind | IslandThing;
export const THING_KINDS: readonly ThingKind[] = [...PROP_KINDS, ...ISLAND_THINGS];

/** Most things (not counting island-wide ones) on one island. */
export const MAX_PROPS = 6;

/**
 * Each thing in a name, one short line (the "?" sheet, the editor, post titles) and a
 * tag of a few words shown over it the first time someone meets it.
 */
export const THING_INFO: Record<ThingKind, { name: string; line: string; tag: string }> = {
  mud: { name: 'Mud', line: 'Slows down anything sliding through it.', tag: 'slows you down' },
  log: { name: 'Log', line: 'Solid. Slimes bounce off it.', tag: 'solid: bounce off' },
  mushroom: { name: 'Bouncy mushroom', line: 'Slimes spring off it faster than they hit it.', tag: 'springs you off' },
  lava: { name: 'Lava crack', line: 'Slide over it and you’re out.', tag: 'touch it: out' },
  magnet: { name: 'Magnet', line: 'Pulls passing slimes towards it from far away.', tag: 'pulls you in' },
  fan: { name: 'Fan', line: 'Blows anything in front of it the way it faces.', tag: 'blows you along' },
  arrow: { name: 'Arrow tile', line: 'Anything sliding over it turns to go the way the arrow points.', tag: 'turns you its way' },
  trapdoor: { name: 'Trapdoor', line: 'Open on turns 2 and 4 (a ! shows the turn before): slide over it then and you’re out.', tag: 'opens every other turn' },
  portal: { name: 'Portals', line: 'Slide into one and you come out of the other, still moving.', tag: 'in one, out the other' },
  blackhole: { name: 'Black hole', line: 'Pulls in everything sliding nearby. Reach the middle and you’re out.', tag: 'pulls you in: out' },
  dragon: { name: 'Sleeping dragon', line: 'Breathes fire on turns 2 and 4 (a ! shows the turn before): slide through the flames and you’re out.', tag: 'fire every other turn' },
  cloud: { name: 'Storm cloud', line: 'Lightning hits anything that stops under it. Then it drifts on a step.', tag: 'stop under it: out' },
  tornado: { name: 'Tornado', line: 'Moves a step every turn and flings away anything it lands on.', tag: 'moves, flings you' },
  ufo: { name: 'UFO', line: 'Anything that stops under its beam is taken.', tag: 'stop under it: out' },
  glove: { name: 'Boxing glove', line: 'Punches whatever touches it, the way it points.', tag: 'punches you away' },
  cannon: { name: 'Cannon', line: 'Slide in and it fires you out the way it points, faster.', tag: 'fires you out' },
  pin: { name: 'Bowling pin', line: 'Solid until something hits it hard. Then it falls over and is gone.', tag: 'falls when hit hard' },
  tide: { name: 'Rising tide', line: 'The water takes the edge of the island after turns 2 and 4.', tag: 'edge sinks every other turn' },
  jelly: { name: 'Jelly day', line: 'Slimes bounce off each other much harder.', tag: 'slimes bounce harder' },
};
