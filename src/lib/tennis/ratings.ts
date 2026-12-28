/**
 * Tennis player ratings (Elo), used only when Kalshi has no usable price yet.
 *
 * Seeded from `src/data/tennis-ratings.json` (built by scripts/tennis/seed.mjs), then moved by Kalshi's own
 * settled matches. Constants were chosen on 2023-2025 matches; what they scored after that is in
 * docs/tennis/README.md. Pure code: the Node scripts import this file directly.
 */
export type Gender = 'men' | 'women';
export type Level = 'tour' | 'challenger' | 'itf' | 'other';
/** [rating, matches played] */
export type Rating = [number, number];

/** A player we have never seen starts at the usual strength of the level they turn up in. */
export const START: Record<Level, number> = { tour: 1500, challenger: 1300, itf: 1100, other: 1400 };
/** Below this many matches a rating says little, so no forecast is made from it. */
export const MIN_MATCHES = 3;

/** How far one result moves a player: a lot for a newcomer, little for someone with hundreds of matches. */
const step = (played: number) => 600 / Math.pow(played + 5, 0.6);

export const winChance = (a: number, b: number) => 1 / (1 + Math.pow(10, (b - a) / 400));

export function applyResult(a: Rating, b: Rating, aWon: boolean): [Rating, Rating] {
  const miss = (aWon ? 1 : 0) - winChance(a[0], b[0]);
  return [[a[0] + step(a[1]) * miss, a[1] + 1], [b[0] - step(b[1]) * miss, b[1] + 1]];
}

export const normalizeName = (name: string) =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

/** Same words in another order ("Zheng Qinwen"), and first + last word only (a middle name one source leaves out). */
const aliases = (name: string) => {
  const words = name.split(' ');
  return words.length < 2 ? [] : [`~${[...words].sort().join(' ')}`, `^${words[0]} ${words[words.length - 1]}`];
};

export interface RatingBook {
  /** `men|name` or `women|name` from the seed, or Kalshi's player id for a player the seed does not have. */
  ratings: Record<string, Rating>;
  /** Kalshi player id -> key in `ratings`. Fixed the first time a player is seen. */
  ids: Record<string, string>;
}

/** Finds players in the book. A name that fits two players fits neither. */
export function playerFinder(book: RatingBook) {
  const index = new Map<string, string | null>();
  for (const key of Object.keys(book.ratings)) {
    const [gender, name] = key.split('|');
    if (!name) continue;
    for (const alias of aliases(name)) {
      const k = `${gender}|${alias}`;
      index.set(k, index.has(k) ? null : key);
    }
  }
  const taken = new Set(Object.values(book.ids));
  return (id: string, name: string, gender: Gender): string => {
    if (book.ids[id]) return book.ids[id];
    const exact = `${gender}|${normalizeName(name)}`;
    const found = [exact, ...aliases(normalizeName(name)).map(alias => index.get(`${gender}|${alias}`))]
      .find(key => key && book.ratings[key] && !taken.has(key));
    const key = found ?? id;
    book.ids[id] = key;
    taken.add(key);
    return key;
  };
}
