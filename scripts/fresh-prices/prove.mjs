#!/usr/bin/env node
/**
 * Proves the first visitor after a quiet spell sees current prices on every page that shows them, on the
 * real production server, and that /props never prices a started or finished game.
 * The clock and the price sources are stand-ins; the page, Next and its caches are real. No network.
 *
 *   npm run build && npm run test:fresh
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const root = path.resolve(import.meta.dirname, '../..'), PORT = Number(process.env.EV_PROOF_PORT ?? 3987);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ev-proof-')), stateFile = path.join(dir, 'state.json');
// Starts just inside a 5-minute window, days ahead: a copy made at build time has expired, and a random
// day keeps this run away from copies an earlier run left in .next/cache.
const WINDOW = 300_000, base = (Math.ceil(Date.now() / WINDOW) + 288 * (2 + Math.floor(Math.random() * 3000))) * WINDOW + 1000 - Date.now();
const state = { offset: base, price: 101, hang: false };
const save = change => { Object.assign(state, change); fs.writeFileSync(stateFile + '.new', JSON.stringify(state)); fs.renameSync(stateFile + '.new', stateFile); };
const calls = () => { try { return fs.readFileSync(stateFile + '.calls', 'utf8').trim().split('\n').length; } catch { return 0; } };
save({});

// @vercel/blob asks this for each file's address before reading it.
const blobApi = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').searchParams.get('url') ?? '';
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ url: `https://store.public.blob.vercel-storage.com/${name}`, downloadUrl: '', pathname: name, size: 1, contentType: 'application/json', contentDisposition: '', cacheControl: '', uploadedAt: new Date().toISOString(), etag: 'x' }));
}).listen(0, '127.0.0.1');
await new Promise(r => blobApi.once('listening', r));

const server = spawn(process.execPath, ['--no-warnings', '--import', path.join(import.meta.dirname, 'preload.mjs'), 'node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, NODE_OPTIONS: '', EV_PROOF_STATE: stateFile, BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_store_proof', VERCEL_BLOB_API_URL: `http://127.0.0.1:${blobApi.address().port}` },
});
let log = ''; server.stdout.on('data', d => log += d); server.stderr.on('data', d => log += d);

const get = async (url, options) => {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, { signal: AbortSignal.timeout(30_000), ...options });
  assert.equal(res.status, 200, `${url} ${log}`);
  return res;
};
const text = async url => (await (await get(url)).text()).replaceAll('<!-- -->', '').replace(/<script[\s\S]*?<\/script>/g, '');
const all = (html, pattern) => [...new Set([...html.matchAll(pattern)].map(m => m[1]))].join() || null;
/** The number each page shows that comes from the current price. */
async function otherPages() {
  const [props, nfl, rankings, results, terminal] = await Promise.all([text('/props'), text('/nfl'), text('/rankings'), text('/results'), get('/api/terminal').then(r => r.json())]);
  for (const name of ['Started Player', 'Finished Player']) assert(!props.includes(name), `/props priced ${name}`);
  const game = terminal.games.find(g => g.sport === 'nfl');
  await get(`/api/terminal/evidence?${new URLSearchParams({ id: game.id, forecastHash: game.sourceHash, marketHash: game.marketSourceHash })}`)
    .catch(error => { throw new Error('The terminal export must match the page', { cause: error }); });
  return { props: all(props, />(\d+)¢ \/ \d+¢</g), nfl: all(nfl, />(1\d\d)(?:\.0)?</g), rankings: all(rankings, />(1\d{3})</g), results: all(results, />(\d+)–1 \(/g), terminal: String(game.forecast.total) };
}
const expectedElsewhere = p => ({ props: String(Math.round(p / 2.5)), nfl: String(p), rankings: String(p * 10), results: String(p), terminal: String(p) });
async function visit() {
  const started = performance.now(), res = await fetch(`http://127.0.0.1:${PORT}/ev`, { signal: AbortSignal.timeout(30_000) });
  assert.equal(res.status, 200, log);
  const html = await res.text();
  const row = book => html.split('<tr').find(r => r.includes(`>${book}<`))?.match(/>([+-]\d+)</)?.[1] ?? null;
  return { board: row('BoardBook'), props: row('propbook'), model: row('EspnBook'), ms: Math.round(performance.now() - started) };
}
const expected = p => ({ board: `+${p}`, props: `+${p + 30}`, model: `-${p + 40}` });
const prices = ({ board, props, model }) => ({ board, props, model });

try {
  for (let i = 0; !log.includes('Ready'); i++) { assert(i < 100 && server.exitCode === null, log); await sleep(100); }
  await visit(); await sleep(300);
  const first = await visit();
  console.log('open window          ', first);
  assert.deepEqual(prices(first), expected(101));
  await otherPages(); await sleep(300); console.log('other pages          ', await otherPages());
  const before = calls();

  save({ price: 110, offset: base + 60_000 });
  const shared = await visit();
  assert.deepEqual(prices(shared), expected(101)); assert.equal(calls(), before, 'A second visitor must share the copy');
  console.log('1 minute later       ', shared, '(shared copy, no source calls)');

  for (const [hours, price] of [[0.1, 120], [6.3, 130], [30, 140]]) {
    save({ price, offset: base + hours * 3600_000 });
    const back = await visit();
    console.log(`first visit, ${String(hours).padEnd(4)}h on`, back);
    assert.deepEqual(prices(back), expected(price), `Old prices after ${hours} hours of quiet`);
    const others = await otherPages();
    console.log('  other pages        ', others);
    assert.deepEqual(others, expectedElsewhere(price), `Old prices after ${hours} hours of quiet`);
  }

  save({ price: 150, hang: true, offset: base + 40 * 3600_000 });
  const slow = await visit();
  console.log('ESPN hanging         ', slow);
  assert.deepEqual(prices(slow), { ...expected(150), model: null }); assert(slow.ms < 8000, 'A hanging ESPN must not hold the page');
  console.log('PASS');
} finally { server.kill(); blobApi.close(); fs.rmSync(dir, { recursive: true, force: true }); }
