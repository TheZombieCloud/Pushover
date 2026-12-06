import type { Prop, ThingKind } from './props.ts';
import type { FoeKind, Level, Move, Rock, RunResult, Spot } from './sim.ts';

/** One playable island: a daily (id = YYYY-MM-DD), a test, or later a player-made one. */
export type Puzzle = {
  id: string;
  /** Daily number in this community (0 for tests and player levels). */
  number: number;
  /** "Mon" … "Sun": sets the difficulty tier for dailies. */
  weekday: string;
  level: Level;
  /** Maker's username for player-made islands. */
  by: string | null;
  /**
   * Dailies only: the players each foe stands for, by foe index (null for an unnamed
   * foe). They are the previous daily's top players.
   */
  names?: (string | null)[];
};

/** You are one of the slimes on this island: how many players have pushed you off so far. */
export type Cameo = { knockedBy: number; players: number };

/** Your record on one island. A "run" is a finished attempt (all turns played, or you fell). */
export type Mine = {
  best: number;
  /** Score of your very first finished run. */
  firstTry: number;
  runs: number;
  /** Runs it took to reach your best. */
  bestAt: number;
  /** You have met the island's bonus goal on some run. */
  star?: boolean;
};

export type LeaderboardRow = {
  rank: number;
  username: string;
  score: number;
  avatar: string | null;
  /** Bonus stars they've earned on every island: what their title is. */
  stars: number;
  /** Points on their best run. Missing for a best run from before points that couldn't be played back. */
  points?: number | undefined;
};

export type Standing = {
  mine: Mine;
  rank: number | null;
  players: number;
  /** First-try scores: index = foes pushed off, value = players. */
  firstTries: number[];
  top: LeaderboardRow[];
  /** The player one place above you. */
  rival: LeaderboardRow | null;
};

export type InitResponse = {
  username: string | null;
  puzzle: Puzzle;
  streak: number;
  /** How many islands' bonus stars you have earned in all. */
  stars: number;
  players: number;
  /** Players who have pushed every foe off this island (counted since the island stats began). */
  clears: number;
  best: LeaderboardRow | null;
  standing: Standing | null;
  subreddit: string;
  following: boolean;
  /** Set when you are one of the slimes on this island. */
  cameo: Cameo | null;
  /** On today's daily: you were a slime on yesterday's, and how that went. */
  yesterday: (Cameo & { number: number }) | null;
  /** On an island you made: how it's going. */
  maker: MakerStats | null;
  /** The pinned leaderboard post, for the feedback link. */
  hallUrl: string | null;
  /** True for a player's first push on any island, and again after a month away: they get the hand and the first-turn preview. */
  newcomer: boolean;
  /** The island's things this player hasn't met yet: their name tags float over them on turn 1. */
  unmet: ThingKind[];
};

export type RunRequest = { moves: Move[] };
export type RunResponse = { result: RunResult; standing: Standing; streak: number; stars: number; improved: boolean };
export type TurnRequest = { moves: Move[] };
export type LeaderboardResponse = { rows: LeaderboardRow[]; you: LeaderboardRow | null };
export type ShareResponse = { ok: true; commentUrl: string | null };
export type FollowResponse = { ok: true; subscribed: boolean };
export type ErrorResponse = { status: 'error'; message: string };

/** Your best run on this island, to watch again. */
export type ReplayResponse = { moves: Move[] | null };

/** A player-made island being posted: the level, and the maker's own winning line. */
export type MakeRequest = { level: unknown; solution: unknown };
export type MakeResponse = { ok: true; url: string };

/** A link to a player-made island's post. */
export type IslandLink = { url: string; by: string; foes: number; turns: number; twist: string | null };
export type IslandsResponse = { islands: IslandLink[] };

/** A daily island's post, with how you did on it (best is null if you haven't played it). */
export type DailyLink = { url: string; number: number; weekday: string; foes: number; best: number | null };
/** Today's daily (only when you're on an older post), and earlier dailies you haven't cleared. */
export type DailiesResponse = { today: DailyLink | null; earlier: DailyLink[] };

/** How a player's own island is going. */
export type MakerStats = { players: number; clears: number; firstTryClears: number };

/** The leaderboard post. */
export type PlayerSort = 'stars' | 'pushed' | 'streak' | 'firsts';
export type PlayerRow = { rank: number; username: string; avatar: string | null; stars: number; pushed: number; streak: number; firsts: number };
/** `you` is your own row when you're below the rows shown; `me` is your username. */
export type HallPlayersResponse = { rows: PlayerRow[]; you: PlayerRow | null; me: string | null };

export type IslandSort = 'new' | 'played' | 'hardest';
export type IslandKind = 'all' | 'daily' | 'player';
export type IslandRow = {
  url: string;
  /** "No. 12 · Monday" for a daily, "by u/name" for a player's island. */
  title: string;
  daily: boolean;
  foes: number;
  turns: number;
  players: number;
  clears: number;
  /** When it was posted (ms). */
  at: number;
  /** Enough of the island to draw a small picture of it. */
  peek: IslandPeek;
};
/** An island as it starts, for a thumbnail: ground, boulders and where everyone stands. */
export type IslandPeek = { shape: string[]; you: Spot; foes: { x: number; y: number; kind: FoeKind | null }[]; rocks: Rock[]; ice: boolean; props: Prop[]; look?: number };
export const peekOf = (level: Level): IslandPeek => ({
  shape: level.shape,
  you: level.you,
  foes: level.foes.map((f) => ({ x: f.x, y: f.y, kind: f.kind ?? null })),
  rocks: level.rocks ?? [],
  ice: !!level.ice,
  props: level.props ?? [],
  ...(level.look !== undefined ? { look: level.look } : {}),
});
export type HallIslandsResponse = { rows: IslandRow[] };
