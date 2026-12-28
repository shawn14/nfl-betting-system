/**
 * Loads the match history the ratings are built from: Valuebetennis results and Pinnacle prices since 2021,
 * CC BY 4.0 (https://www.valuebetennis.com/donnees.htm), from a dated copy on GitHub. About 69 MB, kept in the
 * system temp folder and not committed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const URL_ = 'https://raw.githubusercontent.com/sumeetamin/tennis-history-data/HEAD/data/odds/atp_wta_match_odds.csv';
const LEVEL = { 'Main tour': 'tour', Masters: 'tour', 'Grand Chelem': 'tour', Challenger: 'challenger', ITF: 'itf' };

function cells(line) {
  if (!line.includes('"')) return line.split(',');
  const out = []; let cell = '', quoted = false;
  for (const ch of line) { if (ch === '"') quoted = !quoted; else if (ch === ',' && !quoted) { out.push(cell); cell = ''; } else cell += ch; }
  return [...out, cell];
}

export async function loadHistory(file = path.join(os.tmpdir(), 'tennis-history.csv')) {
  if (!fs.existsSync(file)) {
    const res = await fetch(URL_);
    if (!res.ok) throw new Error(`History download failed: ${res.status}`);
    fs.writeFileSync(file, await res.text());
  }
  const [head, ...lines] = fs.readFileSync(file, 'utf8').trim().split('\n');
  const col = Object.fromEntries(cells(head.trim()).map((name, i) => [name, i]));
  return lines.map(line => {
    const r = cells(line);
    return {
      day: r[col.date].slice(0, 10), at: r[col.date], gender: r[col.genre] === 'atp' ? 'men' : 'women', level: LEVEL[r[col.categorie]] ?? 'other',
      a: r[col.joueur1_id], b: r[col.joueur2_id], aName: r[col.joueur1], bName: r[col.joueur2],
      aWon: r[col.vainqueur_id] === r[col.joueur1_id], walkover: /w\.?o|walk/i.test(r[col.score]), scored: !!r[col.score],
      priceA: Number(r[col.cote1_cloture]), priceB: Number(r[col.cote2_cloture]),
    };
  }).filter(m => m.a !== m.b && !m.walkover).sort((x, y) => x.at < y.at ? -1 : x.at > y.at ? 1 : 0);
}
