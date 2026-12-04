// -----------------------------------------------------------------------------
// The real clock (performance.now, setTimeout) sped up, and a real local HTTP
// server standing for Asana: the readings come every `poll_minutes`, never
// sooner; the cap frees a slot 24 hours after the creation, never sooner;
// nothing leaves after stop. Wide margins: a timer is late under load, never
// early.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../src/app.js';
import { PROVIDERS } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './helpers/clock.js';
import { ASANA } from './helpers/app.js';

async function bench(t, { speed, config }) {
  const clock = realClock({ speed });
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ at: clock.monotonic(), method: req.method, ua: req.headers['user-agent'] });
      res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          req.method === 'POST'
            ? {
                data: {
                  gid: '1209',
                  name: 'x',
                  permalink_url: 'https://app.asana.com/1/1/task/1209',
                },
              }
            : { data: [], next_page: null },
        ),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const gladys = createFakeGladys({ selector: 'asana-clickup-linear', config });
  const app = new App({
    gladys,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    fetchImpl: (url, init) =>
      fetch(String(url).replace(PROVIDERS.asana.base, base), {
        ...init,
        signal: AbortSignal.timeout(5_000),
      }),
  });
  gladys.on('connected', () => app.connected());
  t.after(async () => {
    await app.stop();
    clock.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { app, clock, requests, gladys };
}

test('real clock: one reading every poll_minutes, measured', async (t) => {
  const b = await bench(t, { speed: 60, config: { ...ASANA, poll_minutes: 2 } });
  const spy = spyOn(b.app, 'reading', b.clock);
  t.after(() => spy.restore());
  await b.gladys.connect();
  const gaps = await measurePeriod(spy, { count: 4, period: 120_000 });
  assert.equal(gaps.length, 3);
  assert.match(b.requests[0].ua, /^gladys-asana-clickup-linear\//);
});

test('real clock: the cap frees a slot 24 hours after the creation; nothing after stop', async (t) => {
  const b = await bench(t, {
    speed: 9600,
    config: { ...ASANA, max_tasks_per_day: 1, poll_minutes: 60 },
  });
  await b.gladys.connect();
  await b.app.idle();
  // A budget of 10 simulated hours: about 4 real seconds at this speed.
  const budget = 10 * 60 * 60_000;
  const first = await b.app.create({ name: 'a' }, budget);
  assert.equal(first.ok, true);
  const createdAt = b.requests.find((r) => r.method === 'POST').at;
  let at;
  for (let i = 0; i < 200 && at === undefined; i += 1) {
    const now = b.clock.monotonic();
    const out = await b.app.create({ name: 'b' }, budget).catch(() => undefined);
    if (out?.ok) at = now;
    else await b.clock.sleep(20 * 60_000);
  }
  assert.ok(at !== undefined, 'never accepted');
  const gap = at - createdAt;
  assert.ok(
    gap >= 24 * 60 * 60_000 && gap <= 27 * 60 * 60_000,
    `freed after ${Math.round(gap / 60_000)} min`,
  );
  assert.equal(b.requests.filter((r) => r.method === 'POST').length, 2);
  await b.app.stop();
  const n = b.requests.length;
  const timers = b.clock.timersSet;
  await b.clock.sleep(2 * 60 * 60_000);
  assert.equal(b.requests.length, n, 'no request after stop');
  assert.equal(b.clock.timersSet, timers, 'no timer after stop');
});
