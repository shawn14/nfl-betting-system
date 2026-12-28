import type { Metadata } from 'next';
import Link from 'next/link';
import { freshBlob } from '@/lib/blob-data';
import { takerFee, type Match, type Side, type Tally, type TennisBoard } from '@/lib/tennis/board';
import { SERIES, seriesOf, type Group } from '@/lib/tennis/kalshi';

export const metadata: Metadata = {
  title: 'Tennis Predictions - Every Match on Kalshi',
  description: 'Win chances for every tennis match listed on Kalshi: ATP, WTA, Challenger, ITF, doubles, and team events. Forecasts are saved before the match and graded.',
  alternates: { canonical: 'https://www.predictionmatrix.com/tennis' },
};
// Current for every visitor, including the first after a quiet spell: see fresh-cache.ts.
export const dynamic = 'force-dynamic';

const TABS: Array<[string, Group | null]> = [['all', null], ['atp', 'ATP'], ['wta', 'WTA'], ['challenger', 'Challenger'], ['itf', 'ITF'], ['doubles', 'Doubles'], ['team', 'Team and exhibition']];
const cents = (p: number | null) => p === null ? '–' : `${Math.round(p * 1000) / 10}¢`;
const percent = (p: number) => `${Math.round(p * 100)}%`;
const time = (iso: string) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const kalshiUrl = (event: string) => `https://kalshi.com/markets/${seriesOf(event).toLowerCase()}/${slug(SERIES[seriesOf(event)]?.title ?? 'tennis')}/${event.toLowerCase()}`;
const place = (m: Match) => [m.tournament, m.round].filter(Boolean).join(' · ') || m.group;

function PlayerLine({ side, chance, picked }: { side: Side; chance: number | null; picked: boolean }) {
  return (
    <div className="grid grid-cols-[1fr_3rem_4rem] gap-2 items-baseline">
      <span className={picked ? 'font-semibold text-gray-900' : 'text-gray-700'}>{side.name}</span>
      <span className={`text-right tabular-nums ${picked ? 'font-semibold text-gray-900' : 'text-gray-500'}`}>{chance === null ? '–' : percent(chance)}</span>
      <span className="text-right tabular-nums text-gray-500">{cents(side.ask)}</span>
    </div>
  );
}

function MatchCard({ m }: { m: Match }) {
  const p = m.forecast?.a ?? null, first = p !== null && p > 0.5, second = p !== null && p < 0.5;
  const pick = first ? m.sides[0] : second ? m.sides[1] : null;
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 text-sm">
      <div className="flex justify-between gap-3 text-xs text-gray-500 mb-2">
        <span>{place(m)}</span>
        <span className="whitespace-nowrap">{m.start ? time(m.start) : 'Time not posted'}</span>
      </div>
      <div className="grid grid-cols-[1fr_3rem_4rem] gap-2 text-xs text-gray-400 mb-1"><span /><span className="text-right">To win</span><span className="text-right">Buy at</span></div>
      <PlayerLine side={m.sides[0]} chance={p} picked={first} />
      <PlayerLine side={m.sides[1]} chance={p === null ? null : 1 - p} picked={second} />
      <div className="mt-3 flex justify-between gap-3 text-xs text-gray-500">
        <span>
          {m.forecast === null ? (m.started ? 'No forecast was saved before the start.' : 'No forecast yet: no usable price, and too little history.')
            : m.forecast.source === 'price' ? 'From Kalshi’s price' : 'From our player ratings'}
          {!m.started && pick?.ask ? `. The favorite costs ${cents(pick.ask + takerFee(pick.ask))} with the fee.` : ''}
        </span>
        <a href={kalshiUrl(m.event)} className="text-blue-700 underline whitespace-nowrap" target="_blank" rel="noopener noreferrer">Kalshi</a>
      </div>
    </div>
  );
}

const Cards = ({ list }: { list: Match[] }) => <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">{list.map(m => <MatchCard key={m.event} m={m} />)}</div>;

function RecordTable({ record }: { record: Record<string, Tally> }) {
  const rows = ([['all', 'All matches'], ['price', 'From Kalshi’s price'], ['ratings', 'From our ratings'], ...TABS.slice(1).map(([, g]) => [g!, g!])] as Array<[string, string]>).filter(([key]) => record[key]?.matches);
  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
      <table className="w-full text-sm whitespace-nowrap">
        <thead className="bg-gray-50 text-xs text-gray-500"><tr><th className="text-left px-3 py-2">Forecasts</th><th className="text-right px-3 py-2">Matches</th><th className="text-right px-3 py-2">Won–lost</th><th className="text-right px-3 py-2">Winners</th><th className="text-right px-3 py-2">Log loss</th></tr></thead>
        <tbody>{rows.map(([key, label]) => {
          const t = record[key], picks = t.wins + t.losses;
          return <tr key={key} className="border-t border-gray-100"><td className="px-3 py-2 text-gray-900">{label}</td><td className="px-3 py-2 text-right tabular-nums">{t.matches}</td><td className="px-3 py-2 text-right tabular-nums">{t.wins}–{t.losses}</td><td className="px-3 py-2 text-right tabular-nums">{picks ? `${(100 * t.wins / picks).toFixed(1)}%` : '–'}</td><td className="px-3 py-2 text-right tabular-nums">{t.logLoss.toFixed(4)}</td></tr>;
        })}</tbody>
      </table>
    </div>
  );
}

export default async function TennisPage({ searchParams }: { searchParams: Promise<{ level?: string }> }) {
  const { level } = await searchParams;
  const board = await freshBlob('tennis-prediction-data.json', 'tennis-page', (b: TennisBoard) => b);
  const now = new Date().getTime();
  const [tab, group] = TABS.find(([key]) => key === level) ?? TABS[0];
  // The shared copy can be 5 minutes old, so a match that has started since is moved here.
  const matches = (board?.matches ?? []).map(m => ({ ...m, started: m.started || (m.start !== null && Date.parse(m.start) <= now) }));
  const shown = matches.filter(m => !group || m.group === group), upcoming = shown.filter(m => !m.started), started = shown.filter(m => m.started);
  const recent = (board?.recent ?? []).filter(r => !group || r.group === group).slice(0, 20);
  const stale = board && now - Date.parse(board.generated) > 45 * 60_000;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Tennis: every match on Kalshi</h1>
        <p className="mt-1 text-sm text-gray-600 max-w-3xl">
          Each match shows who is more likely to win. When Kalshi’s buy and sell prices are within 10¢, the middle is the forecast, because the price picked winners better than our ratings on past matches.
          Otherwise the forecast comes from our player ratings. A likely winner is not a good bet by itself: the price already charges for it.
        </p>
        {board && <p className="mt-1 text-xs text-gray-500">Prices read {time(board.generated)} ET. All times are Eastern.</p>}
      </div>

      {!board && <p role="status" className="bg-white border border-gray-200 rounded-xl p-4 text-sm text-gray-700">Tennis matches could not be loaded. They are read from Kalshi every 10 minutes, so try again shortly.</p>}
      {stale && <p role="status" className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">These prices are old: the last read of Kalshi was {time(board.generated)} ET.</p>}
      {!!board?.failed.length && <p role="status" className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900">Some of Kalshi’s tennis could not be read this time, so matches or results may be missing.</p>}

      {board && <>
        <nav aria-label="Level" className="flex flex-wrap gap-2 text-sm">
          {TABS.map(([key, g]) => {
            const count = matches.filter(m => !g || m.group === g).length;
            return <Link key={key} href={key === 'all' ? '/tennis' : `/tennis?level=${key}`} aria-current={key === tab ? 'page' : undefined}
              className={`px-3 py-1.5 rounded-lg border ${key === tab ? 'bg-emerald-700 border-emerald-700 text-white' : 'bg-white border-gray-200 text-gray-700 hover:border-gray-400'}`}>{g ?? 'All'} <span className="tabular-nums">{count}</span></Link>;
          })}
        </nav>

        <section className="space-y-3">
          <h2 className="text-base font-semibold text-gray-900">Upcoming ({upcoming.length})</h2>
          {upcoming.length ? <Cards list={upcoming} /> : <p className="text-sm text-gray-600">Kalshi lists no upcoming matches here right now.</p>}
        </section>

        {started.length > 0 && <section id="live" className="space-y-3">
          <h2 className="text-base font-semibold text-gray-900">Started ({started.length})</h2>
          <p className="text-sm text-gray-600">The forecast is the one saved before the start. The buy prices move with play.</p>
          <Cards list={started} />
        </section>}

        <section id="results" className="space-y-3">
          <h2 className="text-base font-semibold text-gray-900">Record</h2>
          <p className="text-sm text-gray-600">Only forecasts saved before the start count{board.since ? `, since ${new Date(board.since).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}` : ''}. Matches that never started are left out. Lower log loss is better; a coin flip scores 0.6931.</p>
          {board.record.all ? <RecordTable record={board.record} /> : <p className="text-sm text-gray-600">No finished matches yet.</p>}
          {recent.length > 0 && <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto"><table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500"><tr><th className="text-left px-3 py-2">Winner</th><th className="text-left px-3 py-2">Lost</th><th className="text-right px-3 py-2">Winner’s forecast</th><th className="text-right px-3 py-2">Started (ET)</th></tr></thead>
            <tbody>{recent.map(r => {
              const p = r.aWon ? r.forecast.a : 1 - r.forecast.a;
              return <tr key={r.event} className="border-t border-gray-100"><td className="px-3 py-2 font-medium text-gray-900">{r.names[r.aWon ? 0 : 1]}</td><td className="px-3 py-2 text-gray-600">{r.names[r.aWon ? 1 : 0]}</td><td className="px-3 py-2 text-right tabular-nums">{percent(p)}</td><td className="px-3 py-2 text-right whitespace-nowrap text-gray-500">{time(r.start)}</td></tr>;
            })}</tbody></table></div>}
        </section>
      </>}
      <p className="text-xs text-gray-500">Matches, prices and results: Kalshi. Ratings start from match results since 2021 by <a className="underline" href="https://www.valuebetennis.com/donnees.htm">Valuebetennis</a> (CC BY 4.0), turned into ratings by us.</p>
    </div>
  );
}
