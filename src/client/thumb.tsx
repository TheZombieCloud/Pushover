import { useEffect, useRef } from 'react';
import type { IslandPeek } from '../shared/api';
import { BOARD_H, BOARD_W, CELL } from '../shared/sim';
import { UNDER, makeIsland } from './island';
import { BOMB, drawRock, drawSlime, rampFor } from './sprites';
import { drawThingsGround, standingThings } from './things';

/*
 * A small picture of an island as it starts: the ground, its boulders and every slime
 * where it stands. Drawn at full art size and cropped to the island, so shown at a
 * thumbnail's size on a phone it is close to one art pixel per screen pixel.
 */

/** How much of the rock under the island to keep. */
const HANG = 18;
/** Room above the top row for the slimes standing on it. */
const HEAD = 12;

const drawPeek = (canvas: HTMLCanvasElement, peek: IslandPeek) => {
  let top = BOARD_H;
  let bottom = 0;
  let left = BOARD_W;
  let right = 0;
  peek.shape.forEach((row, r) =>
    [...row].forEach((c, col) => {
      if (c === '.') return;
      top = Math.min(top, r * CELL);
      bottom = Math.max(bottom, (r + 1) * CELL);
      left = Math.min(left, col * CELL);
      right = Math.max(right, (col + 1) * CELL);
    })
  );
  if (right <= left) return;
  const x0 = Math.max(0, left - 2);
  const y0 = Math.max(0, top - HEAD);
  const w = Math.min(BOARD_W, right + 2) - x0;
  const h = Math.min(BOARD_H + UNDER, bottom + HANG) - y0;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.translate(-x0, -y0);
  ctx.drawImage(makeIsland(peek.shape, peek.ice, [], false, peek.look), 0, 0);
  const level = { shape: peek.shape, you: peek.you, foes: [], turns: 1, par: 0, props: peek.props };
  drawThingsGround(ctx, level, 0, 0, [], []);
  const things = [
    ...standingThings(level, [], 0).map((t) => ({ y: t.y, draw: () => t.draw(ctx, 0) })),
    ...peek.rocks.map((k) => ({ y: k.y, draw: () => drawRock(ctx, k.x, k.y, k.r, peek.ice) })),
    ...[peek.you, ...peek.foes].map((s, i) => {
      const kind = i > 0 ? peek.foes[i - 1]?.kind : null;
      return {
        y: s.y,
        draw: () =>
          drawSlime(ctx, s.x, s.y + 6, kind === 'bomb' ? BOMB : rampFor(i), {
            frame: 'idle',
            lookX: 0,
            lookY: 0,
            blink: kind === 'sleeper',
            crown: i === 0,
            angry: kind === 'chaser',
            paper: kind === 'mirror',
            face: kind === 'dodger' ? 'scared' : 'calm',
            fuse: kind === 'bomb',
          }),
      };
    }),
  ].sort((a, b) => a.y - b.y);
  for (const t of things) t.draw();
};

export const IslandThumb = ({ peek }: { peek: IslandPeek }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (ref.current) drawPeek(ref.current, peek);
  }, [peek]);
  return <canvas ref={ref} className="thumb" aria-hidden="true" />;
};
