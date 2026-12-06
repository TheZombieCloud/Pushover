import type { ReactNode } from 'react';
import { FLAIR_TIERS } from '../shared/flair';
import { icon } from './uiart';

/*
 * How a leaderboard row is dressed for its place: first is gold, crowned, with a shine
 * sweeping across it and sparkles round it; second silver and third bronze, with a
 * slower shine; the rest of the top ten get a gold edge. Each player also wears the
 * title their bonus stars have earned, the same one as their flair in the community.
 */

/** The place number: a medal for the top three. */
export const Place = ({ rank }: { rank: number }) => <span className={`lb-rank ${rank <= 3 ? 'medal' : ''}`}>{rank}</span>;

/** The avatar, with a crown on it for first place. */
export const Crowned = ({ rank, children }: { rank: number; children: ReactNode }) => (
  <span className="lb-av-wrap">
    {children}
    {rank === 1 && <img className="px lb-crown" src={icon('crown')} alt="" />}
  </span>
);

/** The light across a podium row, and first place's sparkles. Goes first in the row. */
export const Shine = ({ rank }: { rank: number }) =>
  rank > 3 ? null : (
    <>
      <span className="lb-shine" aria-hidden="true" />
      {rank === 1 && (
        <span className="lb-sparkles" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <img key={i} className="px" src={icon('sparkle')} alt="" />
          ))}
        </span>
      )}
    </>
  );

/** The title a player's stars have earned, as a small coloured tag. Nothing before their first star. */
export const StarTitle = ({ stars }: { stars: number }) => {
  const tier = FLAIR_TIERS.find((t) => stars >= t.min);
  if (!tier) return null;
  return (
    // The two crowned titles glint.
    <span className={`lb-title ${tier.textColor} ${tier.min >= 50 ? 'grand' : ''}`} style={{ backgroundColor: tier.backgroundColor }}>
      {tier.title}
    </span>
  );
};
