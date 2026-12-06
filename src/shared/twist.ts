import { THING_INFO } from './props.ts';
import type { ThingKind } from './props.ts';
import type { Terrain } from './sim.ts';

/** What's different about an island, in a name and one short rule. */
export type Twist = { name: string; rule: string };

const COMPASS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];

/** Where the wind blows to, as a compass point. */
export const windName = (d: number): string => COMPASS[Math.round((((d % 72) + 72) % 72) / 9) % 8]!;

/** The things on an island and island-wide effects, each once, in the order placed. */
export const thingsOf = (t: Terrain): ThingKind[] => [
  ...new Set<ThingKind>([
    ...(t.props ?? []).map((p) => p.kind),
    ...(t.tide ? (['tide'] as const) : []),
    ...(t.jelly ? (['jelly'] as const) : []),
  ]),
];


/**
 * What's dangerous about this turn in particular, in a line (null: nothing new). The
 * tide, trapdoors and dragons all act on turns 2 and 4.
 */
export const turnWarning = (t: Terrain, turn: number): string | null => {
  if (turn % 2 !== 1) return null;
  const has = (k: ThingKind) => (t.props ?? []).some((p) => p.kind === k);
  if (t.tide) return 'Rising tide: the edge of the island sinks after this turn.';
  if (has('dragon')) return 'The dragon breathes fire this turn. Keep out of the flames.';
  if (has('trapdoor')) return 'The trapdoors are open this turn.';
  return null;
};

export const twistOf = (t: Terrain & { shape?: string[] }): Twist | null => {
  // The island's things come first: they're what's new about it.
  const parts: Twist[] = thingsOf(t).map((k) => ({ name: THING_INFO[k].name, rule: THING_INFO[k].line }));
  const rocks = (t.rocks?.length ?? 0) > 0;
  if (t.ice && rocks) parts.push({ name: 'Frozen boulders', rule: 'Ice: everything slides further, and bounces off boulders.' });
  else if (t.ice) parts.push({ name: 'Frozen', rule: 'Ice: everything slides further.' });
  else if (rocks) parts.push({ name: 'Boulders', rule: 'Slimes bounce off the boulders.' });
  if (t.bumpers?.length) parts.push({ name: 'Bumpers', rule: 'Bumpers fling back whoever hits them.' });
  if (t.fences?.length) parts.push({ name: 'Fences', rule: 'Fences bounce slimes back from the edge.' });
  if (t.wind !== undefined) parts.push({ name: 'Windy', rule: `Wind blows ${windName(t.wind)}: every slide drifts with it.` });
  if (t.shape?.some((row) => row.includes('%'))) parts.push({ name: 'Crumbling', rule: 'Cracked grass falls away once a slime slides off it.' });
  if (!parts.length) return null;
  return { name: parts.map((p) => p.name).join(', '), rule: parts.map((p) => p.rule).join(' ') };
};
