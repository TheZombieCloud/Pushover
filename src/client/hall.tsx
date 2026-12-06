import './fonts';
import './index.css';

import { navigateTo, requestExpandedMode } from '@devvit/web/client';
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { HallIslandsResponse, HallPlayersResponse, IslandKind, IslandRow, IslandSort, PlayerRow, PlayerSort } from '../shared/api';
import { call } from './api';
import { Avatar } from './avatar';
import { drawSky } from './sky';
import { Crowned, Place, Shine, StarTitle } from './podium';
import { IslandThumb } from './thumb';
import { placeClass } from './words';
import { useViewport } from './uiart';

/*
 * The pinned leaderboard post. In the feed it is a small card with the top players and
 * a button; opened, it has two tabs: players (all-time totals, four ways to sort) and
 * islands (every daily and player island, each a tap from its post). The post's
 * comments are where feedback goes.
 */

const PLAYER_SORTS: { key: PlayerSort; label: string; unit: (n: number) => string }[] = [
  { key: 'pushed', label: 'Pushed off', unit: () => 'pushed off' },
  { key: 'stars', label: 'Stars', unit: (n) => (n === 1 ? 'star' : 'stars') },
  { key: 'streak', label: 'Streak', unit: (n) => (n === 1 ? 'day' : 'days') },
  { key: 'firsts', label: '#1s', unit: (n) => (n === 1 ? '#1 finish' : '#1 finishes') },
];
const ISLAND_SORTS: { key: IslandSort; label: string }[] = [
  { key: 'new', label: 'Newest' },
  { key: 'played', label: 'Most played' },
  { key: 'hardest', label: 'Hardest' },
];
const ISLAND_KINDS: { key: IslandKind; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'daily', label: 'Dailies' },
  { key: 'player', label: 'By players' },
];

/** The game's dusk sky behind everything, drawn once at art scale. */
export const Sky = ({ minH }: { minH: number }) => {
  const vp = useViewport(minH);
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    c.width = vp.w;
    c.height = vp.h;
    drawSky(ctx, vp.w, vp.h, vp.h - 20, false);
  }, [vp]);
  return <canvas ref={ref} className="scene" style={{ width: vp.w * vp.scale, height: vp.h * vp.scale }} aria-hidden="true" />;
};

export const Chips = <T extends string>({ options, value, onPick, label }: { options: { key: T; label: string }[]; value: T; onPick: (v: T) => void; label: string }) => (
  <div className="hall-chips" role="group" aria-label={label}>
    {options.map((o) => (
      <button key={o.key} className={`hall-chip ${o.key === value ? 'on' : ''}`} aria-pressed={o.key === value} onClick={() => onPick(o.key)}>
        {o.label}
      </button>
    ))}
  </div>
);

const playerLine = (r: PlayerRow, skip: PlayerSort) =>
  PLAYER_SORTS.filter((s) => s.key !== skip && r[s.key] > 0)
    .map((s) => `${r[s.key].toLocaleString()} ${s.unit(r[s.key])}`)
    .join(' · ');

export const Players = ({ me }: { me: string | null }) => {
  const [sort, setSort] = useState<PlayerSort>('pushed');
  // Kept with the sort it was loaded for, so a new sort shows "Loading…" until it arrives.
  const [loaded, setLoaded] = useState<{ sort: PlayerSort; data: HallPlayersResponse } | null>(null);
  useEffect(() => {
    call<HallPlayersResponse>(`hall/players?sort=${sort}`).then(
      (data) => setLoaded({ sort, data }),
      () => setLoaded({ sort, data: { rows: [], you: null, me: null } })
    );
  }, [sort]);
  const data = loaded?.sort === sort ? loaded.data : null;
  const unit = (n: number) => PLAYER_SORTS.find((s) => s.key === sort)?.unit(n) ?? '';
  const row = (r: PlayerRow) => (
    <li key={`${r.rank}-${r.username}`} className={`${placeClass(r.rank)} ${r.username === me ? 'me' : ''}`}>
      <Shine rank={r.rank} />
      <Place rank={r.rank} />
      <Crowned rank={r.rank}>
        <Avatar name={r.username} url={r.avatar} />
      </Crowned>
      <span className="hall-who">
        <span className="lb-name">u/{r.username}</span>
        <StarTitle stars={r.stars} />
        <span className="hall-more">{playerLine(r, sort)}</span>
      </span>
      <span className="hall-val">
        <b>{r[sort].toLocaleString()}</b>
        <span>{unit(r[sort])}</span>
      </span>
    </li>
  );
  return (
    <>
      <Chips options={PLAYER_SORTS} value={sort} onPick={setSort} label="Sort players by" />
      {!data ? (
        <p className="soft">Loading…</p>
      ) : data.rows.length === 0 ? (
        <p className="soft">Nobody yet. Play today’s island to be first.</p>
      ) : (
        <ol className="lb-list">
          {data.rows.map(row)}
          {data.you && row(data.you)}
        </ol>
      )}
    </>
  );
};

const islandLine = (r: IslandRow) => {
  const rate = r.players > 0 ? ` · ${Math.round((r.clears / r.players) * 100)}% cleared` : '';
  return `${r.players.toLocaleString()} played${rate}`;
};

export const Islands = () => {
  const [sort, setSort] = useState<IslandSort>('new');
  const [kind, setKind] = useState<IslandKind>('all');
  const key = `${sort}/${kind}`;
  const [loaded, setLoaded] = useState<{ key: string; rows: IslandRow[] } | null>(null);
  useEffect(() => {
    call<HallIslandsResponse>(`hall/islands?sort=${sort}&kind=${kind}`).then(
      (r) => setLoaded({ key: `${sort}/${kind}`, rows: r.rows }),
      () => setLoaded({ key: `${sort}/${kind}`, rows: [] })
    );
  }, [sort, kind]);
  const rows = loaded?.key === key ? loaded.rows : null;
  return (
    <>
      <Chips options={ISLAND_KINDS} value={kind} onPick={setKind} label="Which islands" />
      <Chips options={ISLAND_SORTS} value={sort} onPick={setSort} label="Sort islands by" />
      {!rows ? (
        <p className="soft">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="soft">No islands here yet.</p>
      ) : (
        <div className="islands">
          {rows.map((r) => (
            <button key={r.url} className="island-link hall-island" onClick={() => navigateTo(r.url)}>
              <IslandThumb peek={r.peek} />
              <span className="hall-who">
                <b>{r.title}</b>
                <span className="hall-more">
                  {r.foes} foes · {r.turns} turns
                </span>
                <span className="hall-more">{islandLine(r)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </>
  );
};

type Tab = 'players' | 'islands';
const TABS: Tab[] = ['players', 'islands'];

/** The opened post. */
export const Hall = () => {
  const [tab, setTab] = useState<Tab>('players');
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    call<HallPlayersResponse>('hall/players?sort=pushed').then((r) => setMe(r.me), () => undefined);
  }, []);
  return (
    <div className="play">
      {/* The list scrolls, so the page needs little height: a desktop window draws it bigger. */}
      <Sky minH={220} />
      <div className="overlay hall">
        <h1 className="logo small">Leaderboards</h1>
        <div className="nine panel sheet">
          <div className="hall-tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} className={`nine btn ${tab === t ? 'gold' : ''}`} onClick={() => setTab(t)}>
                {t === 'players' ? 'Players' : 'Islands'}
              </button>
            ))}
          </div>
          {tab === 'players' ? <Players me={me} /> : <Islands />}
          <p className="soft center-text">Ideas, bugs, or an island you loved? Leave a comment on this post.</p>
        </div>
      </div>
    </div>
  );
};

/** The card's art height: small enough that it is drawn at the opened post's size. */
const CARD_H = 150;

/** In the feed: the top three, your own place, and a way in. Every row opens the post. */
export const HallCard = () => {
  const [data, setData] = useState<HallPlayersResponse | null>(null);
  useEffect(() => {
    call<HallPlayersResponse>('hall/players?sort=pushed').then(setData, () => setData({ rows: [], you: null, me: null }));
  }, []);
  const open = (e: { nativeEvent: MouseEvent }) => requestExpandedMode(e.nativeEvent, 'hallFull');
  const top = (data?.rows ?? []).slice(0, 3);
  const mine = data?.me ? (data.rows.find((r) => r.username === data.me) ?? data.you) : null;
  const shown = mine && mine.rank > 3 ? [...top, mine] : top;
  return (
    <div className="play">
      <Sky minH={CARD_H} />
      <div className="overlay hall-card">
        <h1 className="logo small">Leaderboards</h1>
        {data && shown.length === 0 && <p className="outlined center-text">Nobody yet. Be the first on the board.</p>}
        {shown.length > 0 && (
          <ol className="lb-list hall-top">
            {shown.map((r) => (
              <li key={r.username} className={`${placeClass(r.rank)} ${r.username === data?.me ? 'me' : ''}`}>
                <Shine rank={r.rank} />
                <button className="hall-row" onClick={open}>
                  <Place rank={r.rank} />
                  <Crowned rank={r.rank}>
                    <Avatar name={r.username} url={r.avatar} />
                  </Crowned>
                  <span className="lb-name">u/{r.username}</span>
                  <span className="hall-val">
                    <b>{r.pushed}</b>
                    <span>pushed off</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
        <button className="nine btn gold hall-all" onClick={open}>
          See all players and islands
        </button>
      </div>
    </div>
  );
};

const root = document.getElementById('root');
if (root)
  createRoot(root).render(<StrictMode>{document.documentElement.classList.contains('card') ? <HallCard /> : <Hall />}</StrictMode>);
