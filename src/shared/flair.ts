/*
 * The user flair Pushover gives a player in its community: their stars and their
 * streak. The more bonus stars a player has collected, the grander the flair: more
 * stars in front, a title, and a richer colour.
 */

export type PlayerFlair = { text: string; backgroundColor: string; textColor: 'dark' | 'light' };

type Tier = { min: number; title: string; mark: string; backgroundColor: string; textColor: 'dark' | 'light' };

/** Highest first. A player with no stars yet keeps the plain streak flair. */
export const FLAIR_TIERS: Tier[] = [
  { min: 100, title: 'Island Legend', mark: '👑★', backgroundColor: '#1a1026', textColor: 'light' },
  { min: 50, title: 'Slime Royalty', mark: '👑', backgroundColor: '#6b3fa0', textColor: 'light' },
  { min: 25, title: 'Knockout', mark: '★★★', backgroundColor: '#e0457b', textColor: 'light' },
  { min: 10, title: 'Shover', mark: '★★', backgroundColor: '#ff9f1c', textColor: 'dark' },
  { min: 1, title: 'Pusher', mark: '★', backgroundColor: '#ffcd3c', textColor: 'dark' },
];

/**
 * The flair for a player with this streak and this many stars, or null if they have
 * neither. One highlight goes on the end for the day it's true, best first:
 *   crown    the number of yesterday's daily, if they finished #1 on it (gold)
 *   island   the number of today's daily, if they're one of its slimes (green)
 */
export const playerFlair = (streak: number, stars: number, island: number | null = null, crown: number | null = null): PlayerFlair | null => {
  if (streak < 1 && stars < 1 && !island && !crown) return null;
  const tier = FLAIR_TIERS.find((t) => stars >= t.min);
  const days = streak > 0 ? `${streak}-day streak` : null;
  const on = crown ? `#1 on No. ${crown}` : island ? `slime on No. ${island}` : null;
  const parts = (tier ? [`${tier.mark} ${stars}`, tier.title, days, on] : ['Pushover', days, on]).filter((p): p is string => !!p);
  if (crown) return { text: `🏆 ${parts.join(' · ')}`, backgroundColor: '#ffcd3c', textColor: 'dark' };
  if (on) return { text: `🟢 ${parts.join(' · ')}`, backgroundColor: '#3fae5a', textColor: 'light' };
  if (!tier) return { text: parts.join(' · '), backgroundColor: '#ffcd3c', textColor: 'dark' };
  return { text: parts.join(' · '), backgroundColor: tier.backgroundColor, textColor: tier.textColor };
};
