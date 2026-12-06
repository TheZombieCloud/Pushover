import { useState } from 'react';
import { foePip } from './uiart';

/** Their own avatar, else one of the game's slimes (always the same one for a given name). */
export const Avatar = ({ name, url }: { name: string; url: string | null }) => {
  const [broken, setBroken] = useState(false);
  const slime = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  return url && !broken ? (
    <img className="lb-av snoo" src={url} alt="" onError={() => setBroken(true)} />
  ) : (
    <img className="lb-av pip" src={foePip(slime, false)} alt="" />
  );
};
