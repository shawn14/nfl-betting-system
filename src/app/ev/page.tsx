import Link from 'next/link';
import { buildEvBoard } from '@/lib/ev-board';
import { loadBoard, loadLedger, loadPropFlags } from '@/lib/odds-board';
import { freshCache } from '@/lib/fresh-cache';
import { gradeFlags } from '@/lib/line-shop-ledger';
import { EV_RULE_VERSION } from '@/lib/ev-model';
import { LINE_SHOP_VERSION } from '@/lib/line-shop';
import { fairAmerican } from '@/lib/fair-value';
// Prices must be current for every visitor, including the first after a quiet spell: see fresh-cache.ts.
export const dynamic='force-dynamic';
export const metadata={title:'Prediction Matrix — current price comparisons',description:'Experimental model prices and independent sportsbook price shopping. Prospective results are measured separately.'};
const am=(n:number)=>Number.isFinite(n)?`${n>0?'+':''}${Math.round(n)}`:'—';
const pct=(n:number)=>Number.isFinite(n)?`${(n*100).toFixed(1)}%`:'—';
async function loadPage() {
  const [model,board,props,ledger]=await Promise.all([buildEvBoard(),loadBoard(),loadPropFlags(),loadLedger()]);
  const now=Date.now();
  const entries=ledger?.entries??[], groups:[string,typeof entries][]=[['All',entries],...[...new Set(entries.map(e=>e.sport))].map((s):[string,typeof entries]=>[s.toUpperCase(),entries.filter(e=>e.sport===s)])];
  const past=groups.map(([label,rows])=>({label,r:gradeFlags(rows,now)})).filter(x=>x.r.flagged>0);
  // Only what the page shows: the whole board and ledger could outgrow the cache's 2 MB limit.
  const flags=Object.values(board?.sports??{}).flatMap(s=>s.events.flatMap(e=>e.markets.flatMap(m=>m.flags.map(f=>
    ({fetchedAt:s.fetchedAt,e:{sport:e.sport,home:e.home,away:e.away,commence:e.commence},m:{id:m.id},f})))));
  return {model,flags,props,past};
}
/** The shared copy can be up to 5 minutes old: drop games that have started since, and prices that have aged out. */
function stillUpcoming({model,flags,props,past}:Awaited<ReturnType<typeof loadPage>>, now=Date.now()) {
  return {now,past,
    model:{rows:model.rows.filter(r=>Date.parse(r.gameTime)>now)},
    props:{flags:props.flags.filter(x=>Date.parse(x.commence)>now)},
    flags:flags.filter(x=>Date.parse(x.fetchedAt)>=now-40*60e3&&Date.parse(x.e.commence)>now)};
}
export default async function EvPage() {
  const {now,past,model,props,flags}=stillUpcoming(await freshCache('ev-page',300,loadPage));
  const pastReturn=(sport:string)=>{const r=past.find(x=>x.label===sport.toUpperCase())?.r;return r?.lo==null?'—':`${pct(r.atClose!)} (${pct(r.lo)} to ${pct(r.hi!)})`;};
  return <div className="w-full space-y-7">
    <header className="space-y-2"><h1 className="text-2xl font-semibold">Current price comparisons</h1>
      <p className="text-sm text-gray-600">Experimental estimates. No edge or executable profit has been demonstrated.</p>
      <Link href="/results" className="inline-block text-blue-700 underline">Review saved forecasts and measured results</Link>
    </header>
    <section className="space-y-3"><h2 className="text-lg font-semibold">Price shopping · game lines</h2>
      <p className="text-sm text-gray-600">Current book prices against Pinnacle or the other books at the same line. No model involved. Rule {LINE_SHOP_VERSION}.</p>
      {!flags.length?<p>No fresh upcoming flags available.</p>:<div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm"><thead><tr className="border-b text-left">{['Game','Side / line','Book','Price','Estimated fair','Estimated EV','Past flags in this sport'].map(x=><th className="px-2 py-2" key={x}>{x}</th>)}</tr></thead><tbody>{flags.sort((a,b)=>b.f.ev-a.f.ev).slice(0,60).map(({e,m,f})=><tr className="border-b" key={`${m.id}-${f.label}-${f.book}`}><td className="px-2 py-2">{e.sport.toUpperCase()} · {e.away} @ {e.home}</td><td className="px-2">{f.label}</td><td className="px-2">{f.book}</td><td className="px-2">{am(f.price)}</td><td className="px-2">{am(fairAmerican(f.fairProb))}</td><td className="px-2">{pct(f.ev)}</td><td className="px-2">{pastReturn(e.sport)}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="space-y-3"><h2 className="text-lg font-semibold">How past game-line flags held up</h2>
      <p className="text-sm text-gray-600">Every flag is saved when it appears. We then price the same bet again with the last sharp line in the 90 minutes before the start. If the average return at that price is not clearly above zero, the flags were not good bets. Flags whose line moved to a different number, or that appeared too late to check again, cannot be graded.</p>
      {!past.length?<p>No finished flags recorded.</p>:<div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm"><thead><tr className="border-b text-left">{['Sport','Flags','Graded','Games','Return promised','Return at the last line','95% range','Beat the last line'].map(x=><th className="px-2 py-2" key={x}>{x}</th>)}</tr></thead><tbody>{past.map(({label,r})=><tr className="border-b" key={label}><td className="px-2 py-2">{label}</td><td className="px-2">{r.flagged}</td><td className="px-2">{r.graded}</td><td className="px-2">{r.games}</td><td className="px-2">{pct(r.claimed??NaN)}</td><td className="px-2 font-semibold">{pct(r.atClose??NaN)}</td><td className="px-2">{r.lo===null?'—':`${pct(r.lo)} to ${pct(r.hi!)}`}</td><td className="px-2">{pct(r.beatClose??NaN)}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="space-y-3"><h2 className="text-lg font-semibold">Price shopping · player props</h2>
      <p className="text-sm text-gray-600">Separate from game-line and model performance. Historical replay statistics are excluded from prospective evidence.</p>
      {!props.flags.length?<p>No upcoming props recorded.</p>:!props.flags.some(x=>Date.parse(x.snapshotTs)>now-40*60e3)?<p>No prop prices from the last 40 minutes. They are checked more often as kickoff gets closer.</p>:<div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm"><thead><tr className="border-b text-left">{['Game','Prop / line','Book','Price','Estimated EV','Observed'].map(x=><th className="px-2 py-2" key={x}>{x}</th>)}</tr></thead><tbody>{props.flags.filter(x=>Date.parse(x.snapshotTs)>now-40*60e3).slice(0,40).map(({eventId,matchup,flag:f,snapshotTs})=><tr className="border-b" key={`${eventId}-${f.label}-${f.book}`}><td className="px-2 py-2">{matchup}</td><td className="px-2">{f.label}</td><td className="px-2">{f.book}</td><td className="px-2">{am(f.price)}</td><td className="px-2">{pct(f.ev)}</td><td className="px-2">{snapshotTs}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="space-y-3"><h2 className="text-lg font-semibold">Model price estimates</h2>
      <p className="text-sm text-gray-600">Frozen experimental blend ({EV_RULE_VERSION}). NFL totals use our previous model&apos;s total, because the published forecast is the market line. Replayed on this season with only earlier games, that model&apos;s NFL totals picks won 44%, so do not bet on a large EV here.</p>
      {!model.rows.length?<p>No upcoming priced forecasts.</p>:<div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm"><thead><tr className="border-b text-left">{['Game','Side / line','Book','Price','Market probability','Model probability','Blend EV'].map(x=><th className="px-2 py-2" key={x}>{x}</th>)}</tr></thead><tbody>{model.rows.flatMap(r=>(r.ev?.markets??[]).flatMap(m=>m.sides.map(s=><tr className="border-b" key={`${r.id}-${m.market}-${s.label}`}><td className="px-2 py-2">{r.sport.toUpperCase()} · {r.away} @ {r.home}</td><td className="px-2">{s.label}</td><td className="px-2">{r.provider}</td><td className="px-2">{am(s.price)}</td><td className="px-2">{pct(s.fairProb)}</td><td className="px-2">{pct(s.modelProb)}</td><td className="px-2">{pct(s.ev)}</td></tr>)))}</tbody></table></div>}
    </section>
  </div>;
}
