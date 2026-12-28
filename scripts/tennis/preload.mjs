// Loaded into the real `next start` process: Kalshi and the Blob store are stand-ins, everything else is real.
import fs from 'node:fs';
import path from 'node:path';
import { answer } from './fake-kalshi.mjs';

const dir = process.env.TENNIS_PROOF_DIR, realFetch = globalThis.fetch, realNow = Date.now.bind(Date), RealDate = Date;
const world = () => JSON.parse(fs.readFileSync(path.join(dir, 'world.json'), 'utf8'));
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(realNow() + world().offset); }
  static now() { return realNow() + world().offset; }
  static parse = RealDate.parse;
  static UTC = RealDate.UTC;
};
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (['localhost', '127.0.0.1'].includes(url.hostname)) return realFetch(input, init);
  if (url.hostname === 'api.elections.kalshi.com') { const body = answer(world(), url); return body ? Response.json(body) : new Response('unavailable', { status: 503 }); }
  if (url.hostname === 'store.public.blob.vercel-storage.com') {
    if (world().blobDown) return new Response('down', { status: 500 });
    const file = path.join(dir, 'blob', encodeURIComponent(url.pathname.slice(1)));
    return fs.existsSync(file) ? new Response(fs.readFileSync(file), { headers: { 'content-type': 'application/json' } }) : new Response('missing', { status: 404 });
  }
  return new Response('not found', { status: 404 });
};
