// -----------------------------------------------------------------------------
// The pure parts: configuration, HTTP outcomes, provider answers, the
// calendar of the dues (time zones west and east, midnight, DST).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.js';
import { ApiError, readBounded, request, retryAfterMs, waitOf } from '../src/http.js';
import { listRequest, readCreated, readPage } from '../src/providers.js';
import { classify, reachedEvents } from '../src/tasks.js';
import { zonedToInstant } from '../src/time.js';
import { ASANA, CLICKUP, LINEAR, TEAM, TOKEN, json } from './helpers/app.js';

test('config: only the provider chosen is read; bad values are issues, never echoed', () => {
  const c = normalizeConfig({ ...ASANA, clickup_token: 'with spaces !' });
  assert.deepEqual(c.issues, []);
  assert.equal(c.token, TOKEN);
  assert.equal(c.timeZone, 'Europe/Paris');
  assert.deepEqual(normalizeConfig({ provider: 'trello' }).issues.slice(0, 1), ['bad_provider']);
  assert.deepEqual(normalizeConfig({ provider: 'asana' }).issues, ['no_token', 'no_target']);
  assert.deepEqual(
    normalizeConfig({ ...ASANA, asana_token: 'has space inside', asana_project_gid: '12/../x' })
      .issues,
    ['bad_token', 'bad_target'],
  );
  assert.deepEqual(normalizeConfig({ ...LINEAR, linear_team_id: '1234' }).issues, ['bad_target']);
  assert.deepEqual(normalizeConfig({ ...CLICKUP, time_zone: 'Mars/Olympus' }).issues, [
    'bad_time_zone',
  ]);
  assert.equal(normalizeConfig({ ...ASANA, asana_token: `Bearer ${TOKEN}` }).token, TOKEN);
  assert.equal(normalizeConfig({ ...ASANA, asana_token: `${TOKEN}\r\nX: y` }).token, '');
  const n = normalizeConfig({
    ...ASANA,
    poll_minutes: '1',
    max_tasks_per_day: 1000,
    due_hour: '7.5',
  });
  assert.equal(n.pollMinutes, 2);
  assert.equal(n.maxPerDay, 100);
  assert.equal(n.dueHour, 9, 'a decimal takes the default');
});

const fetchOf = (response) => async () => response;
const asana = normalizeConfig(ASANA);
const linear = normalizeConfig(LINEAR);

test('http: what a failure means for a creation (no / maybe)', async () => {
  const cases = [
    [json({}, 400), 'invalid', 'no'],
    [json({}, 401), 'refused', 'no'],
    [json({}, 403), 'forbidden', 'no'],
    [json({}, 404), 'not_found', 'no'],
    [json({}, 429), 'rate_limited', 'maybe'],
    [json({}, 402), 'http', 'maybe'],
    [json({}, 409), 'http', 'maybe'],
    [json({}, 500), 'server', 'maybe'],
    [new Response('not json', { status: 201 }), 'unreadable', 'maybe'],
    [new Response('', { status: 301, headers: { location: 'https://x' } }), 'redirect', 'no'],
  ];
  for (const [response, code, sent] of cases) {
    await assert.rejects(
      request(asana, {
        method: 'POST',
        path: '/x',
        body: {},
        write: true,
        fetchImpl: fetchOf(response),
      }),
      (err) => err instanceof ApiError && err.code === code && err.sent === sent,
      `${response.status}`,
    );
  }
});

test('http: Linear errors are read in the GraphQL body, whatever the status', async () => {
  const body = (code) => ({ errors: [{ message: 'm', extensions: { code } }] });
  for (const [code, mapped, sent] of [
    ['AUTHENTICATION_ERROR', 'refused', 'no'],
    ['FORBIDDEN', 'forbidden', 'no'],
    ['RATELIMITED', 'rate_limited', 'maybe'],
    ['INVALID_INPUT', 'invalid', 'no'],
    ['NEW_THING', 'graphql', 'maybe'],
  ]) {
    for (const status of [200, 400]) {
      await assert.rejects(
        request(linear, {
          method: 'POST',
          path: '/graphql',
          body: {},
          write: true,
          fetchImpl: fetchOf(json(body(code), status)),
        }),
        (err) =>
          err.code === mapped &&
          (status === 200 || mapped !== 'graphql' ? err.sent === sent : true),
        `${code} ${status}`,
      );
    }
  }
});

test('http: a network failure before sending is "no", after is "maybe"', async () => {
  const fail = (code) => async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code } });
  };
  await assert.rejects(
    request(asana, { method: 'POST', path: '/x', write: true, fetchImpl: fail('ENOTFOUND') }),
    (err) => err.code === 'network' && err.sent === 'no',
  );
  await assert.rejects(
    request(asana, { method: 'POST', path: '/x', write: true, fetchImpl: fail('ECONNRESET') }),
    (err) => err.code === 'network' && err.sent === 'maybe',
  );
});

test('http: an oversized answer is cut before it is read whole', async () => {
  let pulled = 0;
  const body = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (pulled > 1000) controller.close();
    },
  });
  await assert.rejects(readBounded(new Response(body), 256 * 1024), { code: 'too_large' });
  assert.ok(pulled < 20, `${pulled} chunks read`);
  const declared = new Response('x', { headers: { 'content-length': '999999999' } });
  await assert.rejects(readBounded(declared, 1024), { code: 'too_large' });
});

test('http: Retry-After, ClickUp reset (s) and Linear reset (ms)', () => {
  const now = Date.parse('2026-12-04T09:00:00Z');
  assert.equal(retryAfterMs('30', now), 30_000);
  assert.equal(retryAfterMs('soon', now), undefined);
  const h = (o) => new Headers(o);
  assert.equal(waitOf(h({ 'x-ratelimit-reset': String(now / 1000 + 60) }), now), 60_000);
  assert.equal(waitOf(h({ 'x-ratelimit-requests-reset': String(now + 90_000) }), now), 90_000);
  assert.equal(waitOf(h({}), now), undefined);
});

test('providers: an answer without the documented shape is unreadable, never empty', () => {
  for (const [config, body] of [
    [asana, { tasks: [] }],
    [normalizeConfig(CLICKUP), { data: [] }],
    [linear, { data: {} }],
  ]) {
    assert.throws(() => readPage(config, body), { code: 'unreadable' });
  }
  assert.throws(
    () => readCreated(asana, { data: { gid: '../x' } }),
    (e) => e.sent === 'maybe',
  );
});

test('providers: tasks read strictly (completed, bad ids, foreign urls dropped)', () => {
  const out = readPage(asana, {
    data: [
      { gid: '1', name: 'ok', due_on: '2026-12-04', permalink_url: 'https://evil.example/x' },
      { gid: '2', name: 'done', completed: true, due_on: '2026-12-04' },
      { gid: '../3', name: 'bad id', due_on: '2026-12-04' },
      { gid: '4', name: 'bad date', due_on: '2026-02-30' },
      { gid: '5', name: 'a\u0000b', due_at: '2026-12-04T08:00:00.000Z' },
    ],
    next_page: null,
  });
  assert.deepEqual(
    out.tasks.map((t) => [t.id, t.name, t.url]),
    [
      ['1', 'ok', ''],
      ['5', 'a b', ''],
    ],
  );
  assert.equal(out.next, undefined);
});

test('providers: the Linear request filters the team and the day', () => {
  const r = listRequest(linear, { today: '2026-12-04' });
  assert.equal(r.method, 'POST');
  assert.deepEqual(r.body.variables, { team: TEAM, today: '2026-12-04', after: null });
  assert.match(r.body.query, /nin: \["completed", "canceled"\]/);
});

test('calendar: midnight east and west, a day-only due in its own zone', () => {
  const task = { id: '1', name: 'x', date: '2026-12-04' };
  // Tokyo: the 4th starts at 15:00 UTC on the 3rd.
  assert.deepEqual(classify([task], Date.parse('2026-12-03T15:30:00Z'), 'Asia/Tokyo'), {
    dueToday: 1,
    overdue: 0,
  });
  assert.deepEqual(classify([task], Date.parse('2026-12-03T14:30:00Z'), 'Asia/Tokyo'), {
    dueToday: 0,
    overdue: 0,
  });
  // Los Angeles: the 4th ends at 08:00 UTC on the 5th.
  assert.deepEqual(classify([task], Date.parse('2026-12-05T07:59:00Z'), 'America/Los_Angeles'), {
    dueToday: 1,
    overdue: 0,
  });
  assert.deepEqual(classify([task], Date.parse('2026-12-05T08:00:00Z'), 'America/Los_Angeles'), {
    dueToday: 0,
    overdue: 1,
  });
});

test('calendar: due_hour across a DST change (Paris, 2026-03-29)', () => {
  const task = { id: '1', name: 'x', date: '2026-03-29' };
  const events = reachedEvents([task], Date.parse('2026-03-29T08:00:00Z'), {
    timeZone: 'Europe/Paris',
    dueHour: 9,
  });
  // 09:00 in Paris that day is 07:00 UTC (summer time from 02:00).
  assert.equal(events[0].at, Date.parse('2026-03-29T07:00:00Z'));
  assert.equal(
    zonedToInstant('2026-10-25', '09:00', 'Europe/Paris'),
    Date.parse('2026-10-25T08:00:00Z'),
  );
});

test('providers: a ClickUp due at 04:00 local of its day is a day; any other instant keeps its time', () => {
  const clickup = normalizeConfig(CLICKUP);
  const at = (iso) => String(Date.parse(iso));
  const out = readPage(clickup, {
    tasks: [
      { id: 'a', status: { type: 'open' }, due_date: at('2026-12-04T03:00:00.000Z') },
      { id: 'b', status: { type: 'open' }, due_date: at('2026-12-04T03:01:00.000Z') },
      { id: 'c', status: { type: 'open' }, due_date: at('2026-12-04T09:00:00.000Z') },
      { id: 'd', status: { type: 'open' }, due_date: at('2026-07-04T02:00:00.000Z') },
    ],
    last_page: true,
  });
  assert.deepEqual(
    out.tasks.map((t) => [t.id, t.date, t.at === undefined]),
    [
      ['a', '2026-12-04', true],
      ['b', '2026-12-04', false],
      ['c', '2026-12-04', false],
      ['d', '2026-07-04', true],
    ],
  );
});

test('calendar: a midnight that does not exist starts the day at the end of the gap', () => {
  // Havana, 2026-03-08: 00:00 -> 01:00 (05:00 UTC). Beirut, 2026-03-29: 00:00 -> 01:00 (22:00 UTC).
  assert.equal(
    zonedToInstant('2026-03-08', '00:00', 'America/Havana'),
    Date.parse('2026-03-08T05:00:00Z'),
  );
  assert.equal(
    zonedToInstant('2026-03-29', '00:00', 'Asia/Beirut'),
    Date.parse('2026-03-28T22:00:00Z'),
  );
  const task = { id: '1', name: 'x', date: '2026-03-07' };
  // 23:30 on the 7th in Havana: still due today, not overdue an hour early.
  assert.deepEqual(classify([task], Date.parse('2026-03-08T04:30:00Z'), 'America/Havana'), {
    dueToday: 1,
    overdue: 0,
  });
  assert.deepEqual(classify([task], Date.parse('2026-03-08T05:00:00Z'), 'America/Havana'), {
    dueToday: 0,
    overdue: 1,
  });
});
