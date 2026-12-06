/*
 * For the demo build's checks only (scripts/overlap.mjs): the words and signs the scene
 * drew this frame and where, in board pixels, so a script can look for any that cover
 * each other. Off in the real game: only the demo's mock backend puts __demo on the
 * window.
 */
export type Mark = { what: string; x: number; y: number; w: number; h: number };

let marks: Mark[] = [];
const on = () => '__demo' in window;

/** A new frame: forget the last one's marks. */
export const beginMarks = () => {
  if (on()) marks = [];
};

/** Something drawn this frame: `what` it is and the box it fills. */
export const mark = (what: string, x: number, y: number, w: number, h: number) => {
  if (on()) marks.push({ what, x, y, w, h });
};

/** The frame is drawn: publish its marks. */
export const endMarks = () => {
  if (on()) Object.assign(window, { __marks: marks });
};
