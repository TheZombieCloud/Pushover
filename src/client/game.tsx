import './fonts';
import './index.css';

import { navigateTo, showToast } from '@devvit/web/client';
import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  DailiesResponse,
  DailyLink,
  FollowResponse,
  InitResponse,
  IslandLink,
  IslandsResponse,
  LeaderboardResponse,
  LeaderboardRow,
  MakerStats,
  MakeResponse,
  ReplayResponse,
  RunResponse,
  ShareResponse,
  Standing,
} from '../shared/api';
import type { Level, Move, RunResult } from '../shared/sim';
import { STAR_GOALS, isValidMove } from '../shared/sim';
import { hitOf, knocksOf, totalOf } from '../shared/points';
import type { Knock } from '../shared/points';
import { twistOf } from '../shared/twist';
import { checkLevel } from '../shared/validate';
import { call, errorText } from './api';
import { Build } from './build';
import { draftLevel, starter } from './draft';
import type { Draft } from './draft';
import { appReady, interact, journeyEnded, journeyHeaders, startJourney } from './journey';
import { Play } from './play';
import { Crowned, Place, Shine, StarTitle } from './podium';
import { sfx, unlockAudio } from './sound';
import { fmtCountdown, msToNextIsland, useNow } from './time';
import { Avatar } from './avatar';
import { foePip, icon, iconSize } from './uiart';
import { dayName, placeClass, scoreLine } from './words';

/*
 * title   the island with its title card
 * play    a run
 * results the results sheet
 * watch   your best run, played back
 * build   the editor: shape the island, place slimes and boulders
 * author  the editor: play your island through, to prove it can be beaten
 * post    the editor: your run is done; post the island or change it
 */
type Screen = 'title' | 'play' | 'results' | 'watch' | 'build' | 'author' | 'post';

/** An island that has been played through in the editor and is ready to post. */
type Made = { level: Level; solution: Move[]; result: RunResult; problem: string | null };

/** One slime per foe; the first `out` of them knocked out. */
const Pips = ({ total, out }: { total: number; out: number }) => (
  <div className="pips" aria-hidden="true">
    {Array.from({ length: total }, (_, i) => (
      <img key={i} className="px" src={foePip(i, i < out)} alt="" />
    ))}
  </div>
);

/** The demo's ?auto= moves, played for the recorder. Anything else is ignored. */
const parseAuto = (raw: string | null): Move[] | null => {
  if (!raw) return null;
  try {
    const moves: unknown = JSON.parse(raw);
    return Array.isArray(moves) && moves.every(isValidMove) ? moves : null;
  } catch {
    return null;
  }
};

const TIP_KEY = 'pushover:points-tip';
/** Has this browser seen the one-time line under a player's first points? */
const tipSeen = (): boolean => {
  try {
    return !!window.localStorage.getItem(TIP_KEY);
  } catch {
    return true;
  }
};

/**
 * What a run's knock-offs were worth: each slime with its points, the hardest hit marked,
 * the total, and the player one place above with theirs.
 */
const Points = ({ knocks, rival }: { knocks: Knock[]; rival: LeaderboardRow | null }) => {
  const [tip] = useState(() => !tipSeen());
  useEffect(() => {
    try {
      window.localStorage.setItem(TIP_KEY, '1');
    } catch {
      // Private mode: the tip shows again next time, which is fine.
    }
  }, []);
  const total = totalOf(knocks);
  const hardest = knocks.reduce((best, k, i) => (k.points > (knocks[best]?.points ?? -1) ? i : best), 0);
  return (
    <div className="points">
      <ul className="knocks">
        {knocks.map((k, i) => (
          <li key={i} className={hitOf(k.points)}>
            <img className="px" src={foePip(k.foe, true)} alt="" />
            <b>+{k.points}</b>
            {knocks.length > 1 && i === hardest && <em>Hardest hit</em>}
          </li>
        ))}
      </ul>
      <p className="points-total">
        <b>{total.toLocaleString()}</b> points
      </p>
      {tip && <p className="center-text points-tip">Harder hits score more.</p>}
      {rival?.points !== undefined && (
        <p className="points-rival">
          {total > rival.points ? (
            <>
              You beat u/{rival.username}’s <b>{rival.points.toLocaleString()}</b>
            </>
          ) : (
            <>
              u/{rival.username} has <b>{rival.points.toLocaleString()}</b> · you {total.toLocaleString()}
            </>
          )}
        </p>
      )}
    </div>
  );
};

/** One player on an island's board: place, avatar, name and title, points and pips. */
const BoardRow = ({ r, foes, me }: { r: LeaderboardRow; foes: number; me: boolean }) => (
  <li className={`${placeClass(r.rank)} ${me ? 'me' : ''}`}>
    <Shine rank={r.rank} />
    <Place rank={r.rank} />
    <Crowned rank={r.rank}>
      <Avatar name={r.username} url={r.avatar} />
    </Crowned>
    <span className="hall-who">
      <span className="lb-name">u/{r.username}</span>
      <StarTitle stars={r.stars} />
    </span>
    <span className="lb-end">
      {/* No points: a best run from before points that couldn't be replayed. It ranks last among those who pushed off as many. */}
      <span className="lb-points">{r.points === undefined ? '–' : r.points.toLocaleString()}</span>
      <span className="lb-pips" aria-label={`${r.score} of ${foes} pushed off`}>
        {Array.from({ length: foes }, (_, i) => (
          <img key={i} className="px" src={foePip(i, i < r.score)} alt="" />
        ))}
      </span>
    </span>
  </li>
);

/** The top of this island's board, right on the results: the first three, and you if you're further down. */
const TopOfBoard = ({ foes, onAll }: { foes: number; onAll: () => void }) => {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  useEffect(() => {
    call<LeaderboardResponse>('leaderboard').then(setData, () => setData(null));
  }, []);
  if (!data || data.rows.length === 0) return null;
  const you = data.you;
  const top = data.rows.slice(0, 3);
  const inTop = !!you && top.some((r) => r.username === you.username);
  return (
    <div className="top-board">
      <p className="dist-title">Leaderboard</p>
      <ol className="lb-list lb-mini">
        {top.map((r) => (
          <BoardRow key={`${r.rank}-${r.username}`} r={r} foes={foes} me={r.username === you?.username} />
        ))}
        {you && !inTop && <BoardRow r={you} foes={foes} me />}
      </ol>
      {data.rows.length > 3 && (
        <button className="link-btn" onClick={onAll}>
          See everyone
        </button>
      )}
    </div>
  );
};

const Leaderboard = ({ foes, onClose }: { foes: number; onClose: () => void }) => {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  useEffect(() => {
    call<LeaderboardResponse>('leaderboard').then(setData, () => setData({ rows: [], you: null }));
  }, []);
  const [cw, ch] = iconSize('close');
  const row = (r: LeaderboardRow, me = false) => <BoardRow key={`${r.rank}-${r.username}`} r={r} foes={foes} me={me} />;
  return (
    <div className="nine panel sheet">
      <div className="sheet-head">
        <h2 className="headline">Leaders</h2>
        <button className="nine btn square" onClick={onClose} aria-label="Close">
          <img className="px" src={icon('close')} alt="" style={{ width: `calc(${cw} * var(--px))`, height: `calc(${ch} * var(--px))` }} />
        </button>
      </div>
      {!data ? (
        <p className="soft">Loading…</p>
      ) : data.rows.length === 0 ? (
        <p className="soft">Nobody yet. Be the first.</p>
      ) : (
        <ol className="lb-list">
          {data.rows.map((r) => row(r, r.username === data.you?.username))}
          {data.you && !data.rows.some((r) => r.username === data.you?.username) && row(data.you, true)}
        </ol>
      )}
      <p className="soft">Most slimes pushed off, then most points: harder hits score more. Ties go to whoever got there first.</p>
    </div>
  );
};

/** Other dailies, each a tap away: today's (from an older post), then earlier ones you haven't cleared. */
const Dailies = () => {
  const [data, setData] = useState<DailiesResponse | null>(null);
  useEffect(() => {
    call<DailiesResponse>('dailies').then(setData, () => setData(null));
  }, []);
  if (!data || (!data.today && data.earlier.length === 0)) return null;
  const { today, earlier } = data;
  const go = (d: DailyLink, which: string) => {
    interact('daily', `${which} ${d.number}`);
    navigateTo(d.url);
  };
  const status = (d: DailyLink) => (d.best === null ? 'not played' : d.best === d.foes ? 'cleared' : `best ${d.best} of ${d.foes}`);
  return (
    <div className="islands">
      {today && (
        <button className="nine btn gold stack" onClick={() => go(today, 'today')}>
          Today’s island
          <span className="sub">
            No. {today.number} · {dayName(today.weekday)}
            {today.best !== null && ` · ${status(today)}`}
          </span>
        </button>
      )}
      {earlier.length > 0 && <p className="dist-title">Earlier islands</p>}
      {earlier.map((d) => (
        <button key={d.url} className="island-link" onClick={() => go(d, 'earlier')}>
          <span>
            No. {d.number} · {dayName(d.weekday)}
          </span>
          <span>{status(d)}</span>
        </button>
      ))}
    </div>
  );
};

/** Islands other players made, each a tap away, and the way in to making your own. */
const Islands = ({ onBuild }: { onBuild: () => void }) => {
  const [islands, setIslands] = useState<IslandLink[]>([]);
  useEffect(() => {
    call<IslandsResponse>('islands').then((r) => setIslands(r.islands), () => setIslands([]));
  }, []);
  return (
    <div className="islands">
      {islands.length > 0 && <p className="dist-title">Islands by players</p>}
      {islands.map((i) => (
        <button key={i.url} className="island-link" onClick={() => navigateTo(i.url)}>
          <span>by u/{i.by}</span>
          <span>
            {i.foes} foes · {i.turns} turns{i.twist ? ` · ${i.twist}` : ''}
          </span>
        </button>
      ))}
      <button
        className="nine btn grass"
        onClick={() => {
          interact('build');
          onBuild();
        }}
      >
        Build your own island
      </button>
    </div>
  );
};

/** On an island you made: how it's going. */
const MakerLine = ({ stats }: { stats: MakerStats }) => (
  <p className="center-text cameo">
    Your island: {stats.players.toLocaleString()} played · {stats.clears.toLocaleString()} cleared
    {stats.firstTryClears > 0 ? ` · ${stats.firstTryClears.toLocaleString()} on the first try` : ''}
  </p>
);

const Results = ({
  init,
  standing,
  last,
  knocks,
  streak,
  stars,
  onAgain,
  onWatch,
  onBuild,
}: {
  init: InitResponse;
  standing: Standing;
  last: RunResult | null;
  /** The last run's knock-offs and their points. */
  knocks: Knock[] | null;
  streak: number;
  /** Bonus stars earned in all. */
  stars: number;
  onAgain: () => void;
  onWatch: () => void;
  onBuild: () => void;
}) => {
  const { puzzle } = init;
  const foes = puzzle.level.foes.length;
  const now = useNow(30_000);
  const [board, setBoard] = useState(false);
  const [shared, setShared] = useState(false);
  const [following, setFollowing] = useState(init.following);
  const { mine } = standing;
  const perfect = mine.best === foes;
  const shown = last ?? { score: mine.best, outs: mine.best, fell: false, turnsPlayed: 0, complete: true };

  const share = async () => {
    interact('share');
    try {
      await call<ShareResponse>('share', {});
      setShared(true);
      showToast({ text: 'Commented from your account', appearance: 'success' });
    } catch (e) {
      showToast(errorText(e));
    }
  };
  const follow = async () => {
    interact('follow');
    try {
      const r = await call<FollowResponse>('follow', {});
      if (r.subscribed) setFollowing(true);
    } catch (e) {
      showToast(errorText(e));
    }
  };

  if (board) return <Leaderboard foes={foes} onClose={() => setBoard(false)} />;

  return (
    <div className="nine panel sheet">
      <p className="kicker">{last ? (shown.score === foes ? 'Clean sweep' : shown.fell ? 'You fell off' : 'Run over') : 'Your best so far'}</p>
      <h2 className="headline">{scoreLine(shown.score, foes)}</h2>
      <Pips total={foes} out={shown.score} />
      {knocks && knocks.length > 0 && <Points knocks={knocks} rival={standing.rival} />}
      {puzzle.level.star && (
        <p className={`star-goal ${mine.star ? 'got' : ''}`}>
          <span className="star-icon" aria-hidden="true" />
          {mine.star ? 'Bonus star: ' : 'Bonus: '}
          {STAR_GOALS[puzzle.level.star]}
        </p>
      )}
      <div className="stats">
        <div>
          <b>{mine.best}</b>
          <span>best</span>
        </div>
        <div>
          <b>{foes}</b>
          <span>max</span>
        </div>
        <div>
          <b>{mine.firstTry}</b>
          <span>1st try</span>
        </div>
        <div>
          <b>{mine.runs}</b>
          <span>{mine.runs === 1 ? 'run' : 'runs'}</span>
        </div>
      </div>
      <p className="center-text">
        {standing.rank ? (
          <>
            #{standing.rank.toLocaleString()} of {standing.players.toLocaleString()}
            {standing.rival && ` · behind u/${standing.rival.username}`}
          </>
        ) : (
          'Not ranked yet'
        )}
        {((streak > 0 && puzzle.number > 0) || stars > 0) && <br />}
        {streak > 0 && puzzle.number > 0 && `${streak}-day streak`}
        {streak > 0 && puzzle.number > 0 && stars > 0 && ' · '}
        {stars > 0 && (
          <span className="star-total">
            <span className="star-icon got" aria-hidden="true" />
            {stars} {stars === 1 ? 'star' : 'stars'}
          </span>
        )}
      </p>

      {init.yesterday && (
        <p className="center-text cameo">
          Yesterday you were a slime on No. {init.yesterday.number}: {init.yesterday.knockedBy.toLocaleString()} of{' '}
          {init.yesterday.players.toLocaleString()} {init.yesterday.players === 1 ? 'player' : 'players'} pushed you off.
        </p>
      )}
      {init.maker && <MakerLine stats={init.maker} />}
      {init.cameo && (
        <p className="center-text cameo">
          You’re one of the slimes on this island: {init.cameo.knockedBy.toLocaleString()} of {init.cameo.players.toLocaleString()}{' '}
          {init.cameo.players === 1 ? 'player has' : 'players have'} pushed you off.
        </p>
      )}
      <button className={`nine btn big ${perfect ? 'wood-big' : 'gold'}`} onClick={onAgain}>
        {perfect ? 'Play again' : 'Try again'}
        {!perfect && <span className="sub">Go for all {foes}</span>}
      </button>
      <div className="row">
        <button
          className="nine btn wide"
          onClick={() => {
            interact('leaderboard');
            setBoard(true);
          }}
        >
          Leaders
        </button>
        <button
          className="nine btn wide"
          onClick={() => {
            interact('replay');
            onWatch();
          }}
        >
          Replay
        </button>
      </div>

      <button className="nine btn stack" onClick={share} disabled={shared}>
        {shared ? 'Score commented' : 'Comment my score'}
        {!shared && <span className="sub">from your account, in the scores thread</span>}
      </button>
      <TopOfBoard
        foes={foes}
        onAll={() => {
          interact('leaderboard');
          setBoard(true);
        }}
      />
      <Dailies />
      <Islands onBuild={onBuild} />

      {!following && init.subreddit && (
        <button className="nine btn" onClick={follow}>
          Follow r/{init.subreddit}
        </button>
      )}
      {puzzle.number > 0 && <p className="soft">Next island in {fmtCountdown(msToNextIsland(now))}</p>}
      {init.hallUrl && (
        <button className="link-btn" onClick={() => init.hallUrl && navigateTo(init.hallUrl)}>
          Leaderboards, and tell us what you think
        </button>
      )}
    </div>
  );
};

const Title = ({ init, onStart, onBuild }: { init: InitResponse; onStart: () => void; onBuild: () => void }) => {
  const { puzzle, players, best } = init;
  const foes = puzzle.level.foes.length;
  const twist = twistOf(puzzle.level);
  const named = (puzzle.names ?? []).filter((n): n is string => !!n);
  return (
    <>
      <div className="splash-top">
        <h1 className="logo">Pushover</h1>
        <p className="outlined">
          {puzzle.by
            ? `Island by u/${puzzle.by}`
            : puzzle.number > 0
              ? `No. ${puzzle.number} · ${dayName(puzzle.weekday)}${twist ? ` · ${twist.name}` : ''}`
              : 'Test island'}
        </p>
      </div>
      <div className="nine panel sheet">
        <p className="goal">
          Push <b>{foes} slimes</b> off the island in <b>{puzzle.level.turns} turns</b>.
        </p>
        {/* What each thing does is taught on the island itself (labels the first time you meet it, and the ? button), so the title only names them, above. */}
        {init.maker && <MakerLine stats={init.maker} />}
        {init.cameo ? (
          <p className="center-text cameo">You’re one of the slimes on this island.</p>
        ) : (
          named.length > 0 && (
            <p className="center-text cameo">
              Starring {named.map((n) => `u/${n}`).join(', ')}
            </p>
          )
        )}
        {puzzle.level.star && (
          <p className="star-goal">
            <span className="star-icon" aria-hidden="true" />
            Bonus: {STAR_GOALS[puzzle.level.star]}
          </p>
        )}
        <p className="soft">
          {init.newcomer && (
            <>
              Fall off yourself and your run ends there.
              <br />
            </>
          )}
          {players > 0 ? `${players.toLocaleString()} played` : 'Be the first to play'}
          {best ? ` · best ${best.score}/${foes}` : ''}
        </p>
        <button className="nine btn gold big" onClick={onStart}>
          Play
        </button>
        {!init.username && <p className="soft center-text">Log in to Reddit to put your score on the leaderboard.</p>}
        <button className="link-btn" onClick={onBuild}>
          Or build an island of your own
        </button>
      </div>
    </>
  );
};

/** The editor's last step: you played your island through; post it, or change it. */
const PostSheet = ({
  made,
  by,
  posting,
  onPost,
  onMoves,
  onIsland,
}: {
  made: Made;
  by: string | null;
  posting: boolean;
  onPost: () => void;
  onMoves: () => void;
  onIsland: () => void;
}) => {
  const foes = made.level.foes.length;
  return (
    <div className="nine panel sheet">
      <p className="kicker">{made.problem ? 'Not ready yet' : 'Ready to post'}</p>
      <h2 className="headline">{made.result.fell ? 'You fell off' : scoreLine(made.result.score, foes)}</h2>
      <Pips total={foes} out={made.result.score} />
      <p className="center-text">{made.problem ?? `Players will try to push all ${foes} off.`}</p>
      {!made.problem &&
        (made.level.star ? (
          <p className="star-goal">
            <span className="star-icon" aria-hidden="true" />
            Bonus: {STAR_GOALS[made.level.star]}
          </p>
        ) : (
          <p className="soft center-text">No bonus star yet. Clear it with a turn to spare, or push two off with one push, and it gets one.</p>
        ))}
      {!made.problem && (
        <button className="nine btn gold big" onClick={onPost} disabled={posting}>
          {posting ? 'Posting…' : 'Post island'}
          <span className="sub">a new post from your account{by ? ` (u/${by})` : ''}</span>
        </button>
      )}
      <div className="row">
        <button className="nine btn wide" onClick={onMoves}>
          Play again
        </button>
        <button className="nine btn wide" onClick={onIsland}>
          Change island
        </button>
      </div>
    </div>
  );
};

export const App = () => {
  const [init, setInit] = useState<InitResponse | null>(null);
  /** Set once a push has been made in this visit: the first-turn preview is not shown again. */
  const [pushed, setPushed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>('title');
  const [standing, setStanding] = useState<Standing | null>(null);
  const [last, setLast] = useState<RunResult | null>(null);
  const [knocks, setKnocks] = useState<Knock[] | null>(null);
  const [streak, setStreak] = useState(0);
  const [stars, setStars] = useState(0);
  const [runKey, setRunKey] = useState(0);
  const [replay, setReplay] = useState<Move[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [posting, setPosting] = useState(false);
  const auto = new URLSearchParams(location.search).get('auto');
  const autoplay = useMemo(() => parseAuto(auto), [auto]);
  /** A finished run the server didn't take (it couldn't be reached): kept to send again. */
  const [unsaved, setUnsaved] = useState<Move[] | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    call<InitResponse>('init').then(
      (d) => {
        setInit(d);
        setStanding(d.standing);
        setStreak(d.streak);
        setStars(d.stars);
        if (d.standing && !autoplay) setScreen('results');
        appReady();
      },
      (e: Error) => setError(e.message)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sound may only start after a tap. Every tap on a button also clicks.
  useEffect(() => {
    const onDown = (e: Event) => {
      unlockAudio();
      if (e.target instanceof Element && e.target.closest('button')) sfx.click();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, []);

  const foes = init?.puzzle.level.foes.length ?? 0;

  /** Send a finished run to the server. If it can't be reached, keep the run to send again. */
  const save = useCallback(async (moves: Move[]) => {
    setSaving(true);
    try {
      const r = await call<RunResponse>('run', { moves }, journeyHeaders());
      journeyEnded();
      setStanding(r.standing);
      setStreak(r.streak);
      setStars(r.stars);
      setUnsaved(null);
    } catch (e) {
      showToast(errorText(e));
      setUnsaved(moves);
    }
    setSaving(false);
  }, []);

  const onRunDone = useCallback(
    async (moves: Move[], result: RunResult) => {
      setLast(result);
      if (init) setKnocks(knocksOf(init.puzzle.level, moves));
      if (init?.username) await save(moves);
      window.setTimeout(() => {
        if (!result.fell) (result.score === foes ? sfx.sweep : sfx.done)();
        setScreen('results');
      }, 500);
    },
    [foes, init, save]
  );

  const onTurn = useCallback((moves: Move[]) => {
    void call('turn', { moves }, journeyHeaders()).catch(() => undefined);
  }, []);

  const onEvent = useCallback(() => {
    void startJourney();
    setPushed(true);
  }, []);

  // The editor: the island as it stands.
  const authorLevel = useMemo(() => (draft ? draftLevel(draft) : null), [draft]);
  // Only in the local demo: let the recorder see the draft so it can drive the editor.
  useEffect(() => {
    if ('__demo' in window) Object.assign(window, { __draft: draft });
  }, [draft]);

  /** You played your island through: build the finished level and check it can be posted. */
  const onAuthored = useCallback(
    (moves: Move[], result: RunResult) => {
      if (!draft) return;
      const level = draftLevel(draft);
      const checked = checkLevel(level, moves);
      setMade({
        level: checked.ok ? checked.level : level,
        solution: moves,
        result,
        problem: checked.ok ? null : checked.error,
      });
      window.setTimeout(() => setScreen('post'), 400);
    },
    [draft]
  );

  if (error) return <div className="screen-msg">{error}</div>;
  if (!init) return <div className="screen-msg">Loading island…</div>;

  const restart = (next: Screen) => {
    setRunKey((k) => k + 1);
    setScreen(next);
  };

  const again = () => {
    interact('restart');
    setUnsaved(null);
    setLast(null);
    setKnocks(null);
    restart('play');
  };

  const watch = async () => {
    try {
      const r = await call<ReplayResponse>('replay');
      if (!r.moves) {
        showToast('No run to replay yet');
        return;
      }
      setReplay(r.moves);
      restart('watch');
    } catch (e) {
      showToast(errorText(e));
    }
  };

  const build = () => {
    if (!init.username) {
      showToast('Log in to build an island');
      return;
    }
    if (!draft) setDraft(starter(Math.floor(Math.random() * 1e9)));
    setScreen('build');
  };

  const post = async () => {
    if (!made || made.problem) return;
    setPosting(true);
    let url: string | null = null;
    try {
      url = (await call<MakeResponse>('levels', { level: made.level, solution: made.solution })).url;
    } catch (e) {
      showToast(errorText(e));
    }
    setPosting(false);
    if (!url) return;
    // Posted. Leave the editor, then go to the new post. If the jump doesn't happen,
    // the player is back on their results, where the new island is listed.
    showToast({ text: 'Island posted', appearance: 'success' });
    setDraft(null);
    setMade(null);
    setScreen(standing ? 'results' : 'title');
    try {
      navigateTo(url);
    } catch (e) {
      console.warn('could not open the new post', e);
    }
  };

  if (screen === 'build' && draft) {
    return <Build draft={draft} onChange={setDraft} onNext={() => restart('author')} onClose={() => setScreen(standing ? 'results' : 'title')} />;
  }

  if ((screen === 'author' || screen === 'post') && authorLevel) {
    return (
      <Play key={`author-${runKey}`} level={authorLevel} onDone={onAuthored} onClose={() => setScreen('build')} active={screen === 'author'}>
        {screen === 'post' && made && (
          <div className="overlay">
            <PostSheet made={made} by={init.username} posting={posting} onPost={post} onMoves={() => restart('author')} onIsland={() => setScreen('build')} />
          </div>
        )}
      </Play>
    );
  }

  if (screen === 'watch' && replay) {
    return (
      <Play
        key={`watch-${runKey}`}
        level={init.puzzle.level}
        mode="watch"
        script={replay}
        onDone={() => window.setTimeout(() => setScreen('results'), 900)}
        onClose={() => setScreen('results')}
        active
        names={init.puzzle.names}
      />
    );
  }

  return (
    <Play
      key={runKey}
      level={init.puzzle.level}
      onDone={onRunDone}
      onTurn={onTurn}
      onEvent={onEvent}
      preview={init.newcomer && !pushed}
      meeting={pushed ? [] : init.unmet}
      active={screen === 'play'}
      names={init.puzzle.names}
      script={screen === 'play' ? autoplay : null}
    >
      {screen === 'title' && (
        <div className="overlay title">
          <Title init={init} onStart={() => setScreen('play')} onBuild={build} />
        </div>
      )}
      {screen === 'results' && !init.username && last && (
        <div className="overlay">
          <div className="nine panel sheet">
            <h2 className="headline">{last.fell ? 'You fell off' : scoreLine(last.score, foes)}</h2>
            <Pips total={foes} out={last.score} />
            {knocks && knocks.length > 0 && <p className="points-total center-text"><b>{totalOf(knocks).toLocaleString()}</b> points</p>}
            <p className="center-text">Log in to Reddit to keep your score and get on the leaderboard.</p>
            <button className="nine btn gold" onClick={again}>
              Play again
            </button>
          </div>
        </div>
      )}
      {screen === 'results' && unsaved && (
        <div className="overlay">
          <div className="nine panel sheet">
            <h2 className="headline">Run not saved</h2>
            <p>That run didn’t reach the leaderboard. It’s kept here, so you can try again in a moment.</p>
            <button className="nine btn gold" disabled={saving} onClick={() => void save(unsaved)}>
              {saving ? 'Saving…' : 'Try saving again'}
            </button>
            <button className="nine btn" onClick={again}>
              Play again
            </button>
          </div>
        </div>
      )}
      {screen === 'results' && !unsaved && standing && (
        <div className="overlay">
          <Results init={init} standing={standing} last={last} knocks={knocks} streak={streak} stars={stars} onAgain={again} onWatch={watch} onBuild={build} />
        </div>
      )}
      {screen === 'results' && init.username && !unsaved && !standing && (
        <div className="overlay title">
          <Title init={init} onStart={() => setScreen('play')} onBuild={build} />
        </div>
      )}
    </Play>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
