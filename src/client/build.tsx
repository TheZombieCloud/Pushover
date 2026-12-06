import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { BOARD_W, BUMPER_R, CELL, COLS, FOE_KINDS, LOOK_COUNT, MAX_FOES, MAX_ROCKS, ROCK_SIZES, ROWS, STAY, createState, movesAt } from '../shared/sim';
import type { Rock, Spot } from '../shared/sim';
import { ISLAND_THINGS, MAX_PROPS, PROP_KINDS, PROP_SPECS, THING_INFO } from '../shared/props';
import type { IslandThing, Prop, PropKind } from '../shared/props';
import { windName } from '../shared/twist';
import {
  EDIT_TURNS,
  MAX_BUMPERS,
  MAX_FENCES,
  WIND_STEPS,
  bumperClearOf,
  bumperFits,
  canStand,
  clearOf,
  fenceAt,
  fenceDist,
  fenceFits,
  fencesOverlap,
  propClearOf,
  propFits,
  rockClearOf,
  rockFits,
  roomOf,
} from '../shared/validate';
import { draftLevel, starter } from './draft';
import type { Draft } from './draft';
import { KIND_INFO } from './kinds';
import { LOOK_NAMES, lookSwatch } from './island';
import { ISLAND_H, Scene } from './scene';
import type { Layout } from './scene';
import { sfx } from './sound';
import { thingPip } from './things';
import { SIDE_W, foePip, icon, iconSize, rockPip, terrainPip, useViewport, youPip } from './uiart';

/*
 * The island editor: shape the island, crack or fence it, place the slimes, boulders
 * and bumpers, pick each foe's kind, and set ice and wind. Every tool refuses a
 * change that would leave something off the grass or overlapping, so the draft is
 * always a valid layout and there are no error states. The foes' arrows show what
 * each would do on turn 1 as things stand. To post the island its maker then plays
 * it through on the play screen.
 *
 * The tools sit in two rows of four, every one a single tap away: the ground (grass,
 * cut, cracks, fences) and what stands on it (you, foes, boulders, things). Under
 * them, one tap each: shuffle, ice on or off, the wind's direction, and the turns.
 *
 * "Things" holds everything else (bumpers, mud, portals, the UFO...) behind one
 * button: it opens a picker with all of them in a grid, and the island-wide ones
 * (tide, tremors, jelly) as switches under it. The button then wears the picked
 * thing's picture, and taps on the island place that.
 */

type Tool = 'land' | 'hole' | 'crack' | 'fence' | 'you' | 'foe' | 'rock' | 'thing';
/** What the Things tool places. */
type Pick = 'bumper' | PropKind;
const PICKS: Pick[] = ['bumper', ...PROP_KINDS];
type Brush = 'land' | 'hole' | 'crack';

const HINTS: Record<Tool, string> = {
  land: 'Drag to add grass. It mends cracks too.',
  hole: 'Drag to cut the island away.',
  crack: 'Drag to crack the grass. It falls away once slid over.',
  fence: 'Tap the edge of the island to fence it. Tap a fence to take it down.',
  you: 'Drag your slime to where it starts.',
  foe: 'Tap the grass to add a foe. Tap a foe to change its kind.',
  rock: 'Tap to add a boulder. Tap it again to grow it, again to remove it.',
  thing: '',
};

const pickName = (k: Pick) => (k === 'bumper' ? 'Bumper' : THING_INFO[k].name);
const pickLine = (k: Pick) => (k === 'bumper' ? 'Throws back whatever hits it, faster than it came.' : THING_INFO[k].line);
const pickImg = (k: Pick) => (k === 'bumper' ? terrainPip('bumpers') : thingPip(k));
/** How to use the Things tool with this pick. */
const pickHint = (k: Pick) =>
  k === 'bumper'
    ? 'Tap to add a bumper. Tap it again to remove it.'
    : k === 'portal'
      ? 'Tap to add a pair of portals. Tap one to remove both.'
      : PROP_SPECS[k].aimed
        ? `${THING_INFO[k].name}: tap the grass to add one. Tap it to turn it; after the last turn it goes.`
        : `${THING_INFO[k].name}: tap the grass to add one. Tap it again to remove it.`;

/** Fewest grass cells the island may be cut down to. */
const MIN_CELLS = 30;

type Drag =
  | { kind: 'paint' }
  | { kind: 'you' }
  | { kind: 'foe' | 'rock' | 'bumper' | 'prop'; index: number; fresh: boolean; moved: boolean; from: Spot };

type ToolButton = { id: Tool; label: string; img: string; size: [number, number] };

/** A seed for a new random island. */
const freshSeed = () => Math.floor(Math.random() * 1e9);
const near = (a: Spot, b: Spot, d: number) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < d * d;
const snap = (p: Spot): Spot => ({ x: Math.round(p.x), y: Math.round(p.y) });
const isBrush = (t: Tool): t is Brush => t === 'land' || t === 'hole' || t === 'crack';

export type BuildProps = {
  draft: Draft;
  onChange: (draft: Draft) => void;
  /** On to playing it through. */
  onNext: () => void;
  onClose: () => void;
};

/** Art pixels the stacked layout keeps under the island for the controls (at their tallest, on the narrowest screen). */
const CONTROLS_H = 155;

export const Build = ({ draft, onChange, onNext, onClose }: BuildProps) => {
  // Tall enough for the HUD, the island's lowest grass (row 20 of 22) and the tool
  // buttons; the hint line above them may sit over the very lowest row.
  const vp = useViewport(22 + 21 * CELL + CONTROLS_H - 13, true);
  const layout: Layout = useMemo(
    () =>
      vp.wide
        ? { w: vp.w, h: vp.h, boardX: Math.floor((vp.w - SIDE_W - BOARD_W) / 2), boardY: Math.max(22, Math.round(22 + (vp.h - 22 - ISLAND_H) * 0.4)), horizon: vp.h - 30 }
        : { w: vp.w, h: vp.h, boardY: Math.max(22, Math.round(22 + (vp.h - 22 - CONTROLS_H - ISLAND_H) * 0.4)), horizon: vp.h - 62 },
    [vp]
  );
  const [tool, setTool] = useState<Tool>('land');
  const [pick, setPick] = useState<Pick>('bumper');
  const [picking, setPicking] = useState(false);
  /** What the last tap did (a foe's new kind, the wind), said where the hint is. */
  const [note, setNote] = useState<string | null>(null);
  const level = useMemo(() => draftLevel(draft), [draft]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<Scene | null>(null);
  // The latest draft, for pointer handlers that fire faster than React re-renders.
  const latest = useRef(draft);
  const levelRef = useRef(level);
  const drag = useRef<Drag | null>(null);
  const lastCell = useRef(-1);

  useEffect(() => {
    latest.current = draft;
    levelRef.current = level;
    sceneRef.current?.setLevel(level);
  }, [draft, level]);

  useEffect(() => {
    sceneRef.current?.resize(layout);
  }, [layout]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const scene = sceneRef.current ?? new Scene(canvas, levelRef.current, layout);
    sceneRef.current = scene;
    let frame = 0;
    let raf = 0;
    const loop = () => {
      // The foes' arrows show what each would do on turn 1 from where things stand.
      const state = createState(levelRef.current);
      scene.draw({ state, arrows: movesAt(levelRef.current, state, 0, STAY), frame: frame++ });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = (next: Draft) => {
    latest.current = next;
    onChange(next);
  };

  /** Paint, cut or crack a small plus-shaped patch of cells under the pointer. */
  const paint = (p: Spot, brush: Brush) => {
    const col = Math.floor(p.x / CELL);
    const row = Math.floor(p.y / CELL);
    if (row * COLS + col === lastCell.current) return;
    lastCell.current = row * COLS + col;
    const d = latest.current;
    const rows = d.shape.map((r) => [...r]);
    let changed = false;
    for (const [dr, dc] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const r = row + dr;
      const c = col + dc;
      // Keep a ring of sky around the board.
      if (r < 1 || c < 1 || r > ROWS - 2 || c > COLS - 2) continue;
      const was = rows[r]![c] ?? '.';
      // Cracks only go on grass; grass mends them.
      const want = brush === 'land' ? '#' : brush === 'hole' ? '.' : was === '#' ? '%' : was;
      if (was !== want) {
        rows[r]![c] = want;
        changed = true;
      }
    }
    if (!changed) return;
    const shape = rows.map((r) => r.join(''));
    if (brush === 'hole') {
      // Don't cut the ground from under anything, or cut the island away to nothing.
      const cells = shape.reduce((n, r) => n + [...r].filter((ch) => ch !== '.').length, 0);
      const safe =
        cells >= MIN_CELLS &&
        [d.you, ...d.foes].every((s) => canStand(shape, s)) &&
        d.rocks.every((k) => rockFits(shape, k)) &&
        d.bumpers.every((b) => bumperFits(shape, b)) &&
        d.props.every((p) => propFits(shape, p));
      if (!safe) return;
      sfx.cut();
    } else sfx.place();
    // A fence whose stretch is no longer the edge of the island goes.
    commit({ ...d, shape, fences: d.fences.filter((f) => fenceFits(shape, f)) });
  };

  const slimeFits = (spot: Spot, except: number): boolean => {
    const d = latest.current;
    const others = [d.you, ...d.foes].filter((_, i) => i !== except);
    return canStand(d.shape, spot) && clearOf(spot, others, d.rocks, d.bumpers, d.props);
  };
  const rockOk = (rock: Rock, except: number): boolean => {
    const d = latest.current;
    return rockFits(d.shape, rock) && rockClearOf(rock, [d.you, ...d.foes], d.rocks.filter((_, i) => i !== except), d.bumpers, d.props);
  };
  const bumperOk = (b: Spot, except: number): boolean => {
    const d = latest.current;
    return bumperFits(d.shape, b) && bumperClearOf(b, [d.you, ...d.foes], d.rocks, d.bumpers.filter((_, i) => i !== except), d.props);
  };
  const propOk = (p: Prop, except: number, props = latest.current.props): boolean => {
    const d = latest.current;
    return propFits(d.shape, p) && propClearOf(p, [d.you, ...d.foes], d.rocks, d.bumpers, props.filter((_, i) => i !== except));
  };
  /** Where a new portal's partner goes: the free spot furthest from it. */
  const partnerFor = (first: Prop): Prop | null => {
    let best: Prop | null = null;
    let far = 0;
    for (let row = 1; row < ROWS - 1; row++)
      for (let col = 1; col < COLS - 1; col++) {
        const spot: Prop = { kind: first.kind, x: col * CELL + CELL / 2, y: row * CELL + CELL / 2 };
        const dist = (spot.x - first.x) ** 2 + (spot.y - first.y) ** 2;
        if (dist > far && propOk(spot, -1, [...latest.current.props, first])) {
          far = dist;
          best = spot;
        }
      }
    return best;
  };

  /** A tap with the fence tool: take a fence down, or put one up along the nearest edge. */
  const tapFence = (p: Spot) => {
    const d = latest.current;
    const hit = d.fences.findIndex((f) => fenceDist(p, f) < 5);
    if (hit >= 0) {
      sfx.cut();
      commit({ ...d, fences: d.fences.filter((_, i) => i !== hit) });
      setNote(null);
      return;
    }
    const fence = fenceAt(d.shape, p);
    if (!fence) {
      setNote('Tap right by the edge of the island.');
      return;
    }
    // A new fence replaces any it runs into.
    const kept = d.fences.filter((f) => !fencesOverlap(f, fence));
    if (kept.length >= MAX_FENCES) {
      setNote(`That’s ${MAX_FENCES} fences. Tap one to take it down.`);
      return;
    }
    sfx.place();
    commit({ ...d, fences: [...kept, fence] });
    setNote(null);
  };

  const board = (e: PointerEvent<HTMLCanvasElement>): Spot | null => sceneRef.current?.toBoard(e.clientX, e.clientY) ?? null;

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const p = board(e);
    if (!p) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const d = latest.current;
    const spot = snap(p);
    lastCell.current = -1;
    if (isBrush(tool)) {
      drag.current = { kind: 'paint' };
      paint(p, tool);
    } else if (tool === 'fence') {
      tapFence(p);
    } else if (tool === 'you') {
      drag.current = { kind: 'you' };
      if (slimeFits(spot, 0)) commit({ ...d, you: spot });
    } else if (tool === 'foe') {
      const hit = d.foes.findIndex((f) => near(f, p, 10));
      if (hit >= 0) drag.current = { kind: 'foe', index: hit, fresh: false, moved: false, from: p };
      else if (d.foes.length < MAX_FOES && slimeFits(spot, -1)) {
        sfx.place();
        commit({ ...d, foes: [...d.foes, { ...spot, kind: 'chaser' }] });
        setNote(`${KIND_INFO.chaser.name}. ${KIND_INFO.chaser.line} Tap it to change.`);
        drag.current = { kind: 'foe', index: d.foes.length, fresh: true, moved: false, from: p };
      }
    } else if (tool === 'thing' && pick !== 'bumper') {
      const hit = d.props.findIndex((k) => near(k, p, Math.min(roomOf(k), 10) + 3));
      if (hit >= 0) drag.current = { kind: 'prop', index: hit, fresh: false, moved: false, from: p };
      else {
        const portal = pick === 'portal';
        const room = MAX_PROPS - d.props.length;
        // A thing that points starts pointing the first way it fits (a claw's X, a
        // snail's path and a chicken's eggs must land on the grass).
        const ways = PROP_SPECS[pick].aimed ? [...WIND_STEPS.slice(2), ...WIND_STEPS.slice(0, 2)] : [undefined];
        const prop: Prop =
          ways.map((w): Prop => ({ kind: pick, ...spot, ...(w !== undefined ? { d: w } : {}) })).find((k) => propOk(k, -1)) ??
          { kind: pick, ...spot, ...(PROP_SPECS[pick].aimed ? { d: WIND_STEPS[2] } : {}) };
        if (room < (portal ? 2 : 1)) setNote(`That’s ${MAX_PROPS} things. Tap one to take it away.`);
        else if (portal && d.props.some((k) => k.kind === 'portal')) setNote('One pair of portals per island.');
        else if (propOk(prop, -1)) {
          const partner = portal ? partnerFor(prop) : null;
          if (portal && !partner) {
            setNote('No room for the second portal. Make the island bigger.');
            return;
          }
          sfx.place();
          commit({ ...d, props: [...d.props, prop, ...(partner ? [partner] : [])] });
          setNote(`${THING_INFO[pick].name}. ${THING_INFO[pick].line}`);
          drag.current = { kind: 'prop', index: d.props.length, fresh: true, moved: false, from: p };
        }
      }
    } else if (tool === 'thing') {
      const hit = d.bumpers.findIndex((b) => near(b, p, BUMPER_R + 3));
      if (hit >= 0) drag.current = { kind: 'bumper', index: hit, fresh: false, moved: false, from: p };
      else if (d.bumpers.length < MAX_BUMPERS && bumperOk(spot, -1)) {
        sfx.place();
        commit({ ...d, bumpers: [...d.bumpers, spot] });
        drag.current = { kind: 'bumper', index: d.bumpers.length, fresh: true, moved: false, from: p };
      }
    } else {
      const hit = d.rocks.findIndex((k) => near(k, p, k.r + 3));
      if (hit >= 0) drag.current = { kind: 'rock', index: hit, fresh: false, moved: false, from: p };
      else if (d.rocks.length < MAX_ROCKS) {
        const rock: Rock = { ...spot, r: ROCK_SIZES[0] };
        if (rockOk(rock, -1)) {
          sfx.place();
          commit({ ...d, rocks: [...d.rocks, rock] });
          drag.current = { kind: 'rock', index: d.rocks.length, fresh: true, moved: false, from: p };
        }
      }
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const g = drag.current;
    const p = board(e);
    if (!g || !p) return;
    const d = latest.current;
    const spot = snap(p);
    if (g.kind === 'paint') {
      if (isBrush(tool)) paint(p, tool);
    } else if (g.kind === 'you') {
      if (slimeFits(spot, 0)) commit({ ...d, you: spot });
    } else {
      if (!near(g.from, p, 3)) g.moved = true;
      if (!g.moved) return;
      if (g.kind === 'foe') {
        if (slimeFits(spot, g.index + 1)) commit({ ...d, foes: d.foes.map((f, i) => (i === g.index ? { ...spot, kind: f.kind } : f)) });
      } else if (g.kind === 'bumper') {
        if (bumperOk(spot, g.index)) commit({ ...d, bumpers: d.bumpers.map((b, i) => (i === g.index ? spot : b)) });
      } else if (g.kind === 'prop') {
        const old = d.props[g.index];
        const moved = old ? { ...old, x: spot.x, y: spot.y } : null;
        if (moved && propOk(moved, g.index)) commit({ ...d, props: d.props.map((k, i) => (i === g.index ? moved : k)) });
      } else {
        const old = d.rocks[g.index];
        if (old && rockOk({ ...spot, r: old.r }, g.index)) commit({ ...d, rocks: d.rocks.map((k, i) => (i === g.index ? { ...spot, r: old.r } : k)) });
      }
    }
  };

  const onPointerUp = () => {
    const g = drag.current;
    drag.current = null;
    if (!g || g.kind === 'paint' || g.kind === 'you' || g.fresh || g.moved) return;
    // A tap on something already there.
    const d = latest.current;
    if (g.kind === 'foe') {
      // Each tap makes it the next kind; after the last kind it goes.
      const old = d.foes[g.index];
      const next = old ? FOE_KINDS[FOE_KINDS.indexOf(old.kind) + 1] : undefined;
      if (old && next) {
        sfx.place();
        commit({ ...d, foes: d.foes.map((f, i) => (i === g.index ? { ...f, kind: next } : f)) });
        setNote(`${KIND_INFO[next].name}. ${KIND_INFO[next].line}${next === FOE_KINDS[FOE_KINDS.length - 1] ? ' Tap again to remove.' : ''}`);
      } else {
        sfx.cut();
        commit({ ...d, foes: d.foes.filter((_, i) => i !== g.index) });
        setNote(null);
      }
      return;
    }
    if (g.kind === 'bumper') {
      sfx.cut();
      commit({ ...d, bumpers: d.bumpers.filter((_, i) => i !== g.index) });
      return;
    }
    if (g.kind === 'prop') {
      // A thing that points turns a step clockwise; after pointing every way it goes.
      // Portals go as a pair.
      const old = d.props[g.index];
      if (!old) return;
      // The next way it fits, clockwise; back round to where it started, it goes.
      const at = PROP_SPECS[old.kind].aimed ? WIND_STEPS.findIndex((w) => w === old.d) : -1;
      let next: number | undefined;
      for (let k = 1; at >= 0 && k < WIND_STEPS.length; k++) {
        const w = WIND_STEPS[(at + k) % WIND_STEPS.length]!;
        if (w === WIND_STEPS[2]) break;
        if (propOk({ ...old, d: w }, g.index)) {
          next = w;
          break;
        }
      }
      if (next !== undefined) {
        sfx.place();
        commit({ ...d, props: d.props.map((k, i) => (i === g.index ? { ...k, d: next } : k)) });
        setNote(`${THING_INFO[old.kind].name}: now facing ${windName(next)}.`);
      } else {
        sfx.cut();
        commit({ ...d, props: d.props.filter((k, i) => i !== g.index && !(old.kind === 'portal' && k.kind === 'portal')) });
        setNote(null);
      }
      return;
    }
    // A boulder grows once, then goes.
    const old = d.rocks[g.index];
    if (!old) return;
    const bigger: Rock = { ...old, r: ROCK_SIZES[1] };
    if (old.r === ROCK_SIZES[0] && rockOk(bigger, g.index)) {
      sfx.place();
      commit({ ...d, rocks: d.rocks.map((k, i) => (i === g.index ? bigger : k)) });
    } else {
      sfx.cut();
      commit({ ...d, rocks: d.rocks.filter((_, i) => i !== g.index) });
    }
  };

  const shuffle = () => {
    commit(starter(freshSeed(), Math.max(2, draft.foes.length), draft));
    setNote(null);
  };
  const setTurns = (n: number) => commit({ ...draft, turns: Math.max(EDIT_TURNS[0], Math.min(EDIT_TURNS[1], n)) });
  const toggleIce = () => {
    commit({ ...draft, ice: !draft.ice });
    setNote(draft.ice ? 'No ice.' : 'Ice: everything slides further.');
  };
  /** Each tap moves on to the next look: the grass, the rock and the sky behind. */
  const nextLook = () => {
    const look = (draft.look + 1) % LOOK_COUNT;
    commit({ ...draft, look });
    setNote(draft.ice || draft.jelly ? `${LOOK_NAMES[look]}. Ice and jelly keep their own look.` : `${LOOK_NAMES[look]}.`);
  };
  /** Each tap turns the wind a step clockwise, starting from north; after north-west, none. */
  const turnWind = () => {
    const at = draft.wind === null ? -1 : WIND_STEPS.findIndex((w) => w === draft.wind);
    const next = WIND_STEPS[at + 1] ?? null;
    commit({ ...draft, wind: next });
    setNote(next === null ? 'No wind.' : `Wind blows ${windName(next)}. Every slide drifts with it.`);
  };

  // Two rows: the ground itself, then what stands on it.
  const ground: ToolButton[] = [
    { id: 'land', label: 'Add grass', img: icon('land'), size: [18, 14] },
    { id: 'hole', label: 'Cut away', img: icon('hole'), size: [18, 14] },
    { id: 'crack', label: 'Cracked grass', img: terrainPip('crumble'), size: [16, 14] },
    { id: 'fence', label: 'Fences', img: terrainPip('fences'), size: [16, 14] },
  ];
  const pieces: ToolButton[] = [
    { id: 'you', label: 'Move your slime', img: youPip(), size: [16, 16] },
    { id: 'foe', label: 'Foes', img: foePip(0, false), size: [16, 14] },
    { id: 'rock', label: 'Boulders', img: rockPip(), size: [13, 11] },
    { id: 'thing', label: `Things: ${pickName(pick)}`, img: pickImg(pick), size: [16, pick === 'bumper' ? 14 : 16] },
  ];
  const counts: Partial<Record<Tool, string>> = {
    foe: `(${draft.foes.length} of ${MAX_FOES})`,
    thing: pick === 'bumper' ? `(${draft.bumpers.length} of ${MAX_BUMPERS})` : `(${draft.props.length} of ${MAX_PROPS})`,
    fence: `(${draft.fences.length} of ${MAX_FENCES})`,
  };
  const count = counts[tool];
  const base = tool === 'thing' ? pickHint(pick) : HINTS[tool];
  const hint = note ?? (count ? `${base} ${count}` : base);

  /** The island-wide things: on or off. */
  const islandOn = (k: IslandThing) => (k === 'tide' ? draft.tide : draft.jelly);
  const toggleIsland = (k: IslandThing) => {
    const on = !islandOn(k);
    commit(k === 'tide' ? { ...draft, tide: on } : { ...draft, jelly: on });
    setNote(on ? `${THING_INFO[k].name}: ${THING_INFO[k].line}` : `No ${THING_INFO[k].name.toLowerCase()}.`);
  };
  const toolRow = (row: ToolButton[], name: string) => (
    <div className="tools" role="group" aria-label={name}>
      {row.map((t) => (
        <button
          key={t.id}
          className={`nine btn tool ${tool === t.id ? 'on' : ''}`}
          onClick={() => {
            setTool(t.id);
            setNote(null);
            if (t.id === 'thing') setPicking(true);
          }}
          aria-label={t.label}
          aria-pressed={tool === t.id}
          title={t.label}
        >
          <img className="px" src={t.img} alt="" style={{ width: `calc(${t.size[0]} * var(--px))`, height: `calc(${t.size[1]} * var(--px))` }} />
        </button>
      ))}
    </div>
  );
  const [cw, ch] = iconSize('close');
  const [sw, sh] = iconSize('shuffle');

  return (
    <div className={`play ${vp.wide ? 'wide' : ''}`}>
      <canvas
        ref={canvasRef}
        className="scene"
        style={{ width: vp.w * vp.scale, height: vp.h * vp.scale }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        aria-label="Your island. Use the tools below to shape it."
        data-board={`${layout.boardX ?? Math.floor((vp.w - BOARD_W) / 2)},${layout.boardY},${vp.scale}`}
      />
      <div className="col">
        <div className="hud">
          <div className="turns outlined">
            <span className="lbl">Build an island</span>
          </div>
          <div className="hud-actions" style={{ marginLeft: 'auto' }}>
            <button className="nine btn square" onClick={onClose} aria-label="Leave the editor">
              <img className="px" src={icon('close')} alt="" style={{ width: `calc(${cw} * var(--px))`, height: `calc(${ch} * var(--px))` }} />
            </button>
          </div>
        </div>
        <div className="spacer" />
        <div className="controls">
          <p className="hint outlined">{hint}</p>
          {toolRow(ground, 'The ground')}
          {toolRow(pieces, 'What stands on it')}
          <div className="options">
            <button className="nine btn opt" onClick={shuffle} aria-label="Shuffle: a new random island" title="Shuffle">
              <img className="px" src={icon('shuffle')} alt="" style={{ width: `calc(${sw} * var(--px))`, height: `calc(${sh} * var(--px))` }} />
            </button>
            <button className="nine btn opt" onClick={nextLook} aria-label={`Look: ${LOOK_NAMES[draft.look] ?? ''}. Tap for the next`} title="Look">
              <span className="look-swatch" style={{ background: lookSwatch(draft.look) }} aria-hidden="true" />
            </button>
            <button className={`nine btn opt ${draft.ice ? 'on' : ''}`} onClick={toggleIce} aria-pressed={draft.ice} aria-label="Ice" title="Ice">
              <img className="px" src={terrainPip('ice')} alt="" style={{ width: 'calc(16 * var(--px))', height: 'calc(14 * var(--px))' }} />
            </button>
            <button
              className={`nine btn opt ${draft.wind !== null ? 'on' : ''}`}
              onClick={turnWind}
              aria-label={draft.wind === null ? 'Wind: none' : `Wind: blows ${windName(draft.wind)}`}
              title="Wind"
            >
              {draft.wind === null ? (
                <img className="px off" src={terrainPip('wind')} alt="" style={{ width: 'calc(16 * var(--px))', height: 'calc(14 * var(--px))' }} />
              ) : (
                <img className="px" src={icon(`wind${draft.wind}`)} alt="" style={{ width: `calc(${sw} * var(--px))`, height: `calc(${sh} * var(--px))` }} />
              )}
            </button>
            <div className="stepper outlined" aria-label={`${draft.turns} turns`}>
              <button className="nine btn square" onClick={() => setTurns(draft.turns - 1)} disabled={draft.turns <= EDIT_TURNS[0]} aria-label="Fewer turns">
                <img className="px" src={icon('minus')} alt="" style={{ width: 'calc(5 * var(--px))', height: 'calc(2 * var(--px))' }} />
              </button>
              <b>{draft.turns}</b>
              <button className="nine btn square" onClick={() => setTurns(draft.turns + 1)} disabled={draft.turns >= EDIT_TURNS[1]} aria-label="More turns">
                <img className="px" src={icon('plus')} alt="" style={{ width: 'calc(5 * var(--px))', height: 'calc(6 * var(--px))' }} />
              </button>
              <span>turns</span>
            </div>
          </div>
          <button className="nine btn gold big" onClick={onNext} disabled={draft.foes.length === 0}>
            Play it through
            <span className="sub">beat your island to post it</span>
          </button>
        </div>
      </div>
      {picking && (
        <div className="overlay">
          <div className="nine panel sheet picker">
            <p className="kicker">On the grass</p>
            <div className="pick-grid" role="group" aria-label="Pick a thing to place">
              {PICKS.map((k) => (
                <button
                  key={k}
                  className={`nine btn tool ${pick === k ? 'on' : ''}`}
                  aria-pressed={pick === k}
                  aria-label={pickName(k)}
                  title={pickName(k)}
                  onClick={() => {
                    setPick(k);
                    setTool('thing');
                    setNote(null);
                  }}
                >
                  <img className="px" src={pickImg(k)} alt="" />
                </button>
              ))}
            </div>
            <p className="center-text pick-line">
              <b>{pickName(pick)}</b> {pickLine(pick)}
            </p>
            <p className="kicker">Whole island</p>
            <div className="pick-grid wide" role="group" aria-label="Island-wide">
              {ISLAND_THINGS.map((k) => (
                <button
                  key={k}
                  className={`nine btn opt ${islandOn(k) ? 'on' : ''}`}
                  aria-pressed={islandOn(k)}
                  onClick={() => toggleIsland(k)}
                  title={THING_INFO[k].line}
                >
                  <img className="px" src={thingPip(k)} alt="" />
                  <span>{THING_INFO[k].name}</span>
                </button>
              ))}
            </div>
            {note && <p className="center-text soft">{note}</p>}
            <button className="nine btn gold big" onClick={() => setPicking(false)}>
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
