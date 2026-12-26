import { freshBlob } from '@/lib/blob-data';
import type { HeadToHead, V2Record } from '@/lib/forecast-v2-blob';

const BLOBS = { nfl: 'prediction-matrix-data.json', nba: 'nba-prediction-data.json', nhl: 'nhl-prediction-data.json', cbb: 'cbb-prediction-data.json', wnba: 'wnba-prediction-data.json' } as const;
type Sport = keyof typeof BLOBS;
const side = (t: HeadToHead['current']) => `${t.wins}–${t.losses} (${t.winPct.toFixed(1)}%)`;

/** Winner picks, current forecast against the previous model on the same games. */
export default async function WinnerRecord({ sport }: { sport?: Sport }) {
  const sports = sport ? [sport] : (Object.keys(BLOBS) as Sport[]);
  const rows = (await Promise.all(sports.map(async s => {
    const r = await freshBlob(BLOBS[s], 'winner-record', (d: { backtest?: { record?: V2Record } }) => d.backtest?.record ?? null);
    return r ? [{ s, kind: 'Saved before the game', h: r.live }, { s, kind: 'Replayed from pregame lines', h: r.replay }] : [];
  }))).flat().filter(x => x.h.games > 0);
  return <section className="space-y-3">
    <h2 className="text-lg font-semibold">Winner picks · current forecast vs our previous model</h2>
    <p className="text-sm text-gray-600">Same games, this season. &ldquo;Saved&rdquo; rows were stored before the start. &ldquo;Replayed&rdquo; rows rebuild earlier games from the pregame line and results known at the time.</p>
    {rows.length ? <div className="overflow-x-auto"><table className="w-full text-sm whitespace-nowrap"><thead><tr className="border-b text-left">{['Sport', 'Basis', 'Games', 'Current', 'Previous model', 'Log loss, current / previous'].map(x => <th className="px-2 py-2" key={x}>{x}</th>)}</tr></thead><tbody>
      {rows.map(({ s, kind, h }) => <tr className="border-b" key={s + kind}><td className="px-2 py-2">{s.toUpperCase()}</td><td className="px-2">{kind}</td><td className="px-2">{h.games}</td><td className="px-2 font-semibold">{side(h.current)}</td><td className="px-2">{side(h.previous)}</td><td className="px-2">{h.current.logLoss?.toFixed(4)} / {h.previous.logLoss?.toFixed(4)}</td></tr>)}
    </tbody></table></div> : <p role="status">No graded games yet for the current forecast.</p>}
    <p className="text-xs text-gray-500">Lower log loss is better. Favorites win often and are priced that way, so a high win rate does not mean the bets make money.</p>
  </section>;
}
