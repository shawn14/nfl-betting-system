#!/usr/bin/env node
/**
 * Proves the first /ev visitor after a quiet spell sees current prices, on the real production server.
 * The clock and the price sources are stand-ins; the page, Next and its caches are real. No network.
 *
 *   npm run build && npm run test:ev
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
  const first = await visit(), before = calls();
  console.log('open window          ', first);
  assert.deepEqual(prices(first), expected(101));

  save({ price: 110, offset: base + 60_000 });
  const shared = await visit();
  assert.deepEqual(prices(shared), expected(101)); assert.equal(calls(), before, 'A second visitor must share the copy');
  console.log('1 minute later       ', shared, '(shared copy, no source calls)');

  for (const [hours, price] of [[0.1, 111], [6.3, 112], [30, 113]]) {
    save({ price, offset: base + hours * 3600_000 });
    const back = await visit();
    console.log(`first visit, ${String(hours).padEnd(4)}h on`, back);
    assert.deepEqual(prices(back), expected(price), `Old prices after ${hours} hours of quiet`);
  }

  save({ price: 114, hang: true, offset: base + 40 * 3600_000 });
  const slow = await visit();
  console.log('ESPN hanging         ', slow);
  assert.deepEqual(prices(slow), { ...expected(114), model: null }); assert(slow.ms < 8000, 'A hanging ESPN must not hold the page');
  console.log('PASS');
} finally { server.kill(); blobApi.close(); fs.rmSync(dir, { recursive: true, force: true }); }
