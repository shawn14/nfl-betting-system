/**
 * Kalshi's public tennis data (no key). A match is an event with one yes/no market per player or pair.
 * The start time is on the "milestone", not on the market: `occurrence_datetime` is about when play should END.
 */
import type { Gender, Level } from './ratings.ts';

const API = 'https://api.elections.kalshi.com/trade-api/v2';

export type Group = 'ATP' | 'WTA' | 'Challenger' | 'ITF' | 'Doubles' | 'Team and exhibition';
export interface Series { title: string; group: Group; level: Level; gender?: Gender; rated?: boolean }

/** Every Kalshi series that asks who wins one tennis match. `rated`: singles tours whose results move the ratings. */
export const SERIES: Record<string, Series> = {
  KXATPMATCH: { title: 'ATP Tennis Match', group: 'ATP', level: 'tour', gender: 'men', rated: true },
  KXWTAMATCH: { title: 'WTA Tennis Match', group: 'WTA', level: 'tour', gender: 'women', rated: true },
  KXATPCHALLENGERMATCH: { title: 'Challenger ATP', group: 'Challenger', level: 'challenger', gender: 'men', rated: true },
  KXWTACHALLENGERMATCH: { title: 'Challenger WTA', group: 'Challenger', level: 'challenger', gender: 'women', rated: true },
  KXITFMATCH: { title: 'ITF Men', group: 'ITF', level: 'itf', gender: 'men', rated: true },
  KXITFWMATCH: { title: 'ITF Women', group: 'ITF', level: 'itf', gender: 'women', rated: true },
  KXATPDOUBLES: { title: 'ATP Doubles', group: 'Doubles', level: 'other' },
  KXWTADOUBLES: { title: 'WTA Doubles', group: 'Doubles', level: 'other' },
  KXATPCHALLENGERDOUBLES: { title: 'ATP Challenger Doubles', group: 'Doubles', level: 'other' },
  KXWTACHALLENGERDOUBLES: { title: 'WTA Challenger Doubles', group: 'Doubles', level: 'other' },
  KXITFDOUBLES: { title: 'ITF Men Doubles', group: 'Doubles', level: 'other' },
  KXITFWDOUBLES: { title: 'ITF Women Doubles', group: 'Doubles', level: 'other' },
  KXMIXEDDOUBLESMATCH: { title: 'Mixed Doubles', group: 'Doubles', level: 'other' },
  KXLAVERCUPDOUBLESMATCH: { title: 'Laver Cup Doubles', group: 'Doubles', level: 'other' },
  KXUNITEDCUPMATCH: { title: 'United Cup Match', group: 'Team and exhibition', level: 'other' },
  KXDAVISCUPMATCH: { title: 'Davis Cup Match', group: 'Team and exhibition', level: 'other', gender: 'men' },
  KXLAVERCUPMATCH: { title: 'Laver Cup Match', group: 'Team and exhibition', level: 'other', gender: 'men' },
  KXSIXKINGSMATCH: { title: 'Six Kings Match', group: 'Team and exhibition', level: 'other', gender: 'men' },
  KXSIXKINGSSLAMMATCH: { title: 'Six Kings Slam Match', group: 'Team and exhibition', level: 'other', gender: 'men' },
  KXEXHIBITIONMEN: { title: 'Men Exhibition', group: 'Team and exhibition', level: 'other', gender: 'men' },
  KXEXHIBITIONWOMEN: { title: 'Women Exhibition', group: 'Team and exhibition', level: 'other', gender: 'women' },
  KXTENNISEXHIBITION: { title: 'Tennis Exhibition', group: 'Team and exhibition', level: 'other' },
  KXBATTLEOFSEXES: { title: 'Battle of the Sexes', group: 'Team and exhibition', level: 'other' },
};

/** A match series Kalshi adds later is still shown, under Doubles or Team and exhibition. */
export const seriesInfo = (ticker: string): Series => SERIES[ticker]
  ?? { title: 'Tennis', group: /DOUBLES/.test(ticker) ? 'Doubles' : 'Team and exhibition', level: 'other' };
export const seriesOf = (event: string) => event.split('-')[0];

export interface KalshiMarket {
  ticker: string; event_ticker: string; yes_sub_title?: string; status?: string; result?: string;
  yes_bid_dollars?: string; yes_ask_dollars?: string; settlement_ts?: string | null;
  custom_strike?: { tennis_competitor?: string } | null;
}
export interface Milestone {
  type: string; title?: string; start_date?: string; primary_event_tickers?: string[];
  details?: { main_game_event_ticker?: string; status?: string; gender?: string; round?: string; tournament_name?: string };
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** One request at a time, a quarter second apart: a first try with four at once was refused (429) on 2 of 23 series. */
const GAP_MS = 250;
let turn: Promise<unknown> = Promise.resolve();
const nextTurn = () => (turn = turn.then(() => wait(GAP_MS)));

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = `${API}${path}?${new URLSearchParams(params)}`;
  for (let attempt = 0; ; attempt++) {
    await nextTurn();
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Kalshi ${res.status}: ${url}`);
      return await res.json() as T;
    } catch (error) {
      if (attempt >= 4) throw error;
      await wait(1000 * 2 ** attempt);
    }
  }
}

/** Every page, or an error: a partly read list would look like matches that vanished. */
async function pages<T>(path: string, key: string, params: Record<string, string>): Promise<T[]> {
  const out: T[] = [];
  let cursor = '';
  for (let page = 0; page < 60; page++) {
    const data = await get<Record<string, unknown>>(path, cursor ? { ...params, cursor } : params);
    const rows = data[key];
    if (!Array.isArray(rows)) throw new Error(`Kalshi sent no ${key} list for ${path}`);
    out.push(...rows as T[]);
    cursor = String(data.cursor ?? '');
    if (!cursor || !rows.length) return out;
  }
  throw new Error(`Kalshi ${path} did not end after 60 pages`);
}

export const openMarkets = (series: string) =>
  pages<KalshiMarket>('/markets', 'markets', { series_ticker: series, status: 'open', limit: '1000' });
export const settledMarkets = (series: string, since: number) =>
  pages<KalshiMarket>('/markets', 'markets', { series_ticker: series, status: 'settled', min_settled_ts: String(Math.floor(since / 1000)), limit: '1000' });
export async function matchMilestones(since: number): Promise<Milestone[]> {
  const minimum_start_date = new Date(since).toISOString().slice(0, 19) + 'Z';
  const lists = await Promise.all(['tennis_tournament_singles', 'tennis_tournament_doubles']
    .map(type => pages<Milestone>('/milestones', 'milestones', { category: 'Sports', type, minimum_start_date, limit: '500' })));
  return lists.flat();
}
