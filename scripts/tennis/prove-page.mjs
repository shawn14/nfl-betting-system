#!/usr/bin/env node
/**
 * Runs the real sync route and the real /tennis page on the production server, start to finish: Kalshi lists
 * matches, the sync stores forecasts, the page shows them, a match finishes, the record appears.
 * Kalshi and the Blob store are stand-ins; no network. Needs `npm run build` first.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { match } from './fake-kalshi.mjs';

const root = path.resolve(import.meta.dirname, '../..'), PORT = Number(process.env.TENNIS_PROOF_PORT ?? 3988);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tennis-proof-')), blobs = path.join(dir, 'blob'); fs.mkdirSync(blobs);
// A random day ahead keeps this run away from copies an earlier run left in .next/cache.
const base = (30 + Math.floor(Math.random() * 3000)) * 86400_000, world = { offset: base, matches: [] };
const save = change => { Object.assign(world, change); fs.writeFileSync(path.join(dir, 'w.new'), JSON.stringify(world)); fs.renameSync(path.join(dir, 'w.new'), path.join(dir, 'world.json')); };
const at = hours => new Date(Date.now() + base + hours * 3600_000).toISOString();
const listing = extra => [
  match('KXATPMATCH-30DEC29AAABBB', ['Alpha One', 'Beta Two'], { start: at(2), quotes: [[0.7, 0.72], [0.28, 0.31]], ...extra }),
  match('KXWTAMATCH-30DEC29CCCDDD', ['Cara Three', 'Dana Four'], { start: at(9), quotes: [[0.4, 0.44]], ids: [3, 4], gender: 'women', tournament: '<b>Open</b>' }),
];
save({ matches: listing() });

const blobApi = http.createServer(async (req, res) => {
  const q = new URL(req.url, 'http://x').searchParams, name = q.get('pathname') ?? q.get('url'), file = path.join(blobs, encodeURIComponent(name));
  if (req.method === 'PUT') { const parts = []; for await (const c of req) parts.push(c); fs.writeFileSync(file, Buffer.concat(parts)); }
  res.setHeader('content-type', 'application/json');
  if (!fs.existsSync(file)) { res.statusCode = 404; return res.end(JSON.stringify({ error: { code: 'not_found', message: 'The requested blob does not exist' } })); }
  const url = `https://store.public.blob.vercel-storage.com/${name}`;
  res.end(JSON.stringify({ url, downloadUrl: url, pathname: name, size: 1, contentType: 'application/json', contentDisposition: '', cacheControl: '', uploadedAt: new Date().toISOString(), etag: 'x' }));
}).listen(0, '127.0.0.1');
await new Promise(r => blobApi.once('listening', r));
const server = spawn(process.execPath, ['--no-warnings', '--import', path.join(import.meta.dirname, 'preload.mjs'), 'node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, NODE_OPTIONS: '', TENNIS_PROOF_DIR: dir, BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_store_proof', VERCEL_BLOB_API_URL: `http://127.0.0.1:${blobApi.address().port}` },
});
let log = ''; server.stdout.on('data', d => log += d); server.stderr.on('data', d => log += d);
const get = async url => { const res = await fetch(`http://127.0.0.1:${PORT}${url}`, { signal: AbortSignal.timeout(60_000) }); return { status: res.status, text: (await res.text()).replaceAll('<!-- -->', '').replace(/<script[\s\S]*?<\/script>/g, '') }; };
const sync = async () => { const r = await get('/api/cron/tennis-sync'); return { status: r.status, ...JSON.parse(r.text) }; };
const later = hours => save({ offset: base + hours * 3600_000 });

try {
  for (let i = 0; !log.includes('Ready'); i++) { assert(i < 100 && server.exitCode === null, log); await sleep(100); }
  assert((await get('/tennis')).text.includes('could not be loaded')); console.log('✓ no data yet: the page says so');
  let r = JSON.parse((await get('/api/cron/tennis-sync?dry=1')).text); assert.equal(r.groups.ATP.matches, 1); assert.equal(fs.readdirSync(blobs).length, 0, 'A dry run stores nothing');
  r = await sync(); assert.equal(r.matches, 2, JSON.stringify(r)); assert.equal(r.forecasts, 2);
  assert.equal((await sync()).skipped !== undefined, true, 'A second visit right away does not read Kalshi again');
  later(0.1);
  let page = (await get('/tennis')).text;
  for (const words of ['Alpha One', '71%', '29%', '72¢', 'Upcoming (2)', '&lt;b&gt;Open', 'kalshi.com/markets/kxatpmatch/atp-tennis-match/kxatpmatch-30dec29aaabbb']) assert(page.includes(words), words);
  page = (await get('/tennis?level=wta')).text; assert(page.includes('Cara Three') && !page.includes('Alpha One')); console.log('✓ forecasts and prices shown, level filter works');
  // Keeps the server up for a look in a browser.
  if (process.env.TENNIS_PROOF_HOLD) { console.log(`holding on http://127.0.0.1:${PORT}`); await sleep(40_000); }
  save({ blobDown: true }); later(0.3); r = await sync(); assert.equal(r.status, 500);
  const record = () => JSON.parse(fs.readFileSync(path.join(blobs, encodeURIComponent('tennis/state.json')))).record;
  save({ blobDown: false }); console.log('✓ an unreadable state stops the sync instead of starting the record over');
  later(5); save({ matches: listing({ state: 'settled', result: ['yes', 'no'], settled: at(4) }) });
  r = await sync(); assert.equal(r.graded, 1, JSON.stringify(r)); assert.equal(record().all.wins, 1);
  assert.equal(fs.readdirSync(blobs).filter(f => f.startsWith('tennis%2Fgraded')).length, 1, 'The graded rows are kept');
  later(5.1); page = (await get('/tennis')).text;
  for (const words of ['1–0', '100.0%', '0.3425', 'Upcoming (1)']) assert(page.includes(words), words);
  later(7); assert((await get('/tennis')).text.includes('These prices are old')); console.log('✓ graded on the page; old data is labelled');
  console.log('PASS');
} finally { server.kill(); blobApi.close(); fs.rmSync(dir, { recursive: true, force: true }); }
