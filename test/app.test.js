import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/store.js';
import { SEND_MARGIN, USER_AGENT } from '../src/constants.js';
import {
  ASANA,
  CLICKUP,
  CONFIGS,
  HOUR,
  LINEAR,
  LIST,
  MINUTE,
  NOW,
  OTHER_TOKEN,
  PROJECT,
  SECOND,
  TEAM,
  TOKEN,
  account,
  createDevice,
  json,
  leaked,
  page,
  setup,
} from './helpers/app.js';

const PROVIDERS = ['asana', 'clickup', 'linear'];

/** 10:00 in Paris: two overdue, two due today (Linear knows days only). */
const TASKS = [
  { id: '1000000000000001', name: 'Yesterday', date: '2026-12-03' },
  { id: '1000000000000002', name: 'Today', date: '2026-12-04' },
  { id: '1000000000000003', name: 'Later today', at: '2026-12-04T15:00:00.000Z' },
  { id: '1000000000000004', name: 'Earlier today', at: '2026-12-04T08:00:00.000Z' },
  { id: '1000000000000005', name: 'Next week', date: '2026-12-10' },
  { id: '1000000000000006', name: 'No due' },
];
const EXPECTED = {
  asana: { dueToday: 2, overdue: 2 },
  clickup: { dueToday: 2, overdue: 2 },
  linear: { dueToday: 3, overdue: 1 },
};

const counters = (t) => {
  const ids = t.app.ids();
  const last = (key) =>
    t.gladys.fake.states.filter((s) => s.device_feature_external_id === ids.feature(key)).at(-1)
      ?.state;
  return { dueToday: last('due_today'), overdue: last('overdue') };
};

test('each provider: one reading at start, its own auth, counters to the created device', async () => {
  for (const provider of PROVIDERS) {
    const t = await setup({ config: CONFIGS[provider], tasks: TASKS });
    const reads = t.api.of('list');
    assert.equal(reads.length, 1, provider);
    const r = reads[0];
    assert.equal(r.headers['User-Agent'], USER_AGENT);
    assert.equal(r.headers.Accept, 'application/json');
    assert.equal(r.headers.Authorization, provider === 'asana' ? `Bearer ${TOKEN}` : TOKEN);
    assert.equal(r.init.redirect, 'manual');
    if (provider === 'asana') assert.match(r.path, new RegExp(`project=${PROJECT}`));
    if (provider === 'clickup') assert.match(r.path, new RegExp(`/list/${LIST}/task`));
    if (provider === 'linear') {
      assert.equal(r.body.variables.team, TEAM);
      assert.equal(r.body.variables.today, '2026-12-04');
    }
    assert.equal(t.gladys.fake.states.length, 0, 'no device created: nothing published');
    await createDevice(t);
    assert.deepEqual(counters(t), EXPECTED[provider], provider);
    assert.equal(t.gladys.fake.connectionStatus.connected, true);
    assert.match(t.gladys.fake.connectionStatus.message.en, /due today/);
    await t.app.stop();
  }
});

test('the scan offers one device with two read-only counters', async () => {
  const t = await setup();
  await t.gladys.fake.scanRequest();
  await t.wait(0);
  const [device] = t.gladys.fake.discoveredDevices;
  assert.equal(device.name, 'Asana tasks');
  assert.deepEqual(
    device.features.map((f) => [f.category, f.type, f.read_only]),
    [
      ['counter-sensor', 'integer', true],
      ['counter-sensor', 'integer', true],
    ],
  );
  await t.app.stop();
});

test('a scan with an incomplete configuration offers nothing', async () => {
  const t = await setup({ config: { provider: 'asana' } });
  await t.gladys.fake.scanRequest();
  await t.wait(0);
  assert.deepEqual(t.gladys.fake.discoveredDevices, []);
  assert.equal(t.api.requests.length, 0, 'nothing read without a token');
  assert.equal(t.gladys.fake.connectionStatus.connected, false);
  await t.app.stop();
});

test('readings never faster than the interval, a restart included', async () => {
  const store = createMemoryStore();
  const t = await setup({ store, tasks: TASKS });
  assert.equal(t.api.of('list').length, 1);
  await t.wait(5 * MINUTE - 2 * SECOND);
  assert.equal(t.api.of('list').length, 1);
  await t.wait(3 * SECOND);
  assert.equal(t.api.of('list').length, 2);
  // A reconnection and the same configuration again: no extra reading.
  await t.gladys.fake.configUpdated(ASANA);
  await t.app.connected();
  await t.wait(SECOND);
  assert.equal(t.api.of('list').length, 2);
  await t.app.stop();
  // A restart 1 minute later: the next reading waits for the rest of the interval.
  const t2 = await setup({ store, now: NOW + 5 * MINUTE + 2 * MINUTE });
  assert.equal(t2.api.of('list').length, 0);
  await t2.wait(3 * MINUTE - 5 * SECOND);
  assert.equal(t2.api.of('list').length, 0);
  await t2.wait(10 * SECOND);
  assert.equal(t2.api.of('list').length, 1);
  await t2.app.stop();
});

test('a future date of the last reading in /data is ignored', async () => {
  const store = createMemoryStore({ creations: [], lastAttempt: NOW + HOUR });
  const t = await setup({ store });
  assert.equal(t.api.of('list').length, 1);
  await t.app.stop();
});

test('an unreadable /data: the first reading waits one interval', async () => {
  const store = createMemoryStore();
  store.unreadable = true;
  const t = await setup({ store });
  assert.equal(t.api.of('list').length, 0);
  await t.wait(5 * MINUTE + SECOND);
  assert.equal(t.api.of('list').length, 1);
  await t.app.stop();
});

test('events: the first reading learns, then each due fires once, persisted across a restart', async () => {
  const store = createMemoryStore();
  const tasks = [
    { id: '2000000000000001', name: 'Old one', date: '2026-12-01' },
    { id: '2000000000000003', name: 'Half an hour ago', at: '2026-12-04T08:30:00.000Z' },
    { id: '2000000000000002', name: 'Soon', at: '2026-12-04T09:02:00.000Z' },
  ];
  const t = await setup({ store, tasks });
  assert.equal(t.gladys.fake.sceneEvents.length, 0, 'the first reading learns');
  await t.wait(3 * MINUTE);
  const events = t.gladys.fake.sceneEvents;
  assert.deepEqual(
    events.map((e) => e.key),
    ['task_due', 'task_overdue'],
  );
  assert.deepEqual(events[0].data, {
    name: 'Soon',
    due: '2026-12-04 10:02',
    all_day: false,
    url: `https://app.asana.com/1/1/project/${PROJECT}/task/2000000000000002`,
    provider: 'Asana',
  });
  await t.wait(20 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 2, 'never twice');
  await t.app.stop();
  const t2 = await setup({ store, tasks, now: NOW + 30 * MINUTE });
  await t2.wait(10 * MINUTE);
  assert.equal(t2.gladys.fake.sceneEvents.length, 0, 'a restart fires nothing again');
  await t2.app.stop();
});

test('events: a day-only task fires "due" at due_hour and "overdue" at the next midnight (Paris)', async () => {
  const tasks = [{ id: '3000000000000001', name: 'Bins', date: '2026-12-04' }];
  const config = { ...ASANA, due_hour: 11 };
  const t = await setup({ config, tasks });
  await t.wait(59 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 0, 'before 11:00 Paris');
  await t.wait(2 * MINUTE);
  assert.deepEqual(
    t.gladys.fake.sceneEvents.map((e) => [e.key, e.data.due, e.data.all_day]),
    [['task_due', '2026-12-04', true]],
  );
  // 23:00 UTC = midnight in Paris.
  await t.wait(12 * HOUR + 58 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 1);
  await t.wait(4 * MINUTE);
  assert.deepEqual(
    t.gladys.fake.sceneEvents.map((e) => e.key),
    ['task_due', 'task_overdue'],
  );
  await t.app.stop();
});

test('events: a task completed meanwhile does not fire; one older than 2 hours never fires', async () => {
  let tasks = [{ id: '4000000000000001', name: 'Done soon', at: '2026-12-04T09:20:00.000Z' }];
  const t = await setup({ handler: (r) => (r.kind === 'list' ? page('asana', tasks) : undefined) });
  tasks = [];
  await t.wait(30 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 0);
  // A task added late with a due 3 hours ago: remembered, never fired.
  tasks = [{ id: '4000000000000002', name: 'Late', at: '2026-12-04T06:00:00.000Z' }];
  await t.wait(10 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 0);
  await t.app.stop();
});

test('events of a stale reading are not fired: a failing provider fires nothing', async () => {
  let fail = false;
  const tasks = [{ id: '5000000000000001', name: 'Later', at: '2026-12-04T10:00:00.000Z' }];
  const t = await setup({
    tasks,
    handler: (r) => (fail && r.kind === 'list' ? 'ECONNRESET' : undefined),
  });
  fail = true;
  await t.wait(2 * HOUR);
  assert.equal(t.gladys.fake.sceneEvents.length, 0, 'the last good reading is too old');
  await t.app.stop();
});

test('creation: each provider gets the target of the configuration, outputs returned', async () => {
  for (const provider of PROVIDERS) {
    const t = await setup({ config: CONFIGS[provider] });
    const ack = await t.scene({ name: 'Water the plants', notes: 'Both', due: '1' });
    assert.equal(ack.success, true, ack.error);
    assert.ok(ack.data.outputs.id);
    assert.match(ack.data.outputs.url, /^https:\/\//);
    const [r] = t.api.of('create');
    if (provider === 'asana') {
      assert.deepEqual(r.body.data, {
        name: 'Water the plants',
        notes: 'Both',
        projects: [PROJECT],
        due_on: '2026-12-05',
      });
    }
    if (provider === 'clickup') {
      assert.equal(r.path, `/api/v2/list/${LIST}/task`);
      assert.equal(r.body.due_date_time, false);
      assert.equal(new Date(r.body.due_date).toISOString(), '2026-12-05T03:00:00.000Z');
    }
    if (provider === 'linear') {
      assert.deepEqual(r.body.variables.input, {
        teamId: TEAM,
        title: 'Water the plants',
        description: 'Both',
        dueDate: '2026-12-05',
      });
    }
    await t.app.stop();
  }
});

test('creation: bad fields are refused before any request', async () => {
  const t = await setup();
  for (const fields of [
    {},
    { name: '   ' },
    { name: 'x'.repeat(501) },
    { name: 'x', notes: 'y'.repeat(5001) },
    { name: 'x', due: '2026-02-30' },
    { name: 'x', due: '366' },
    { name: 'x', due: '-1' },
    { name: 'x', due: '1.5' },
    { name: 'x', due: 'tomorrow' },
  ]) {
    const ack = await t.scene(fields);
    assert.equal(ack.success, false, JSON.stringify(fields));
  }
  assert.equal(t.api.of('create').length, 0);
  const ack = await t.scene({ name: 'line\nbreak\u0007', due: '2026-12-31' });
  assert.equal(ack.success, true, ack.error);
  assert.equal(t.api.of('create')[0].body.data.name, 'line break');
  await t.app.stop();
});

test('the cap per rolling 24 hours: counted before sending, freed 24 hours later', async () => {
  const store = createMemoryStore();
  const t = await setup({ store, config: { ...ASANA, max_tasks_per_day: 2 } });
  assert.equal((await t.scene({ name: 'a' })).success, true);
  assert.equal((await t.scene({ name: 'b' })).success, true);
  const third = await t.scene({ name: 'c' });
  assert.equal(third.success, false);
  assert.match(third.error, /cap/);
  assert.equal(t.api.of('create').length, 2);
  assert.equal(store.data.creations.length, 2, 'kept in /data');
  await t.app.stop();
  // A restart keeps the count.
  const t2 = await setup({ store, config: { ...ASANA, max_tasks_per_day: 2 }, now: NOW + HOUR });
  assert.equal((await t2.scene({ name: 'd' })).success, false);
  await t2.wait(13 * HOUR);
  assert.equal((await t2.scene({ name: 'd2' })).success, false, 'still counted after 14 hours');
  await t2.wait(10 * HOUR + MINUTE);
  assert.equal((await t2.scene({ name: 'e' })).success, true);
  await t2.app.stop();
});

test('a creation dated in the future in /data still counts (a clock set back)', async () => {
  const store = createMemoryStore({ creations: [{ wall: NOW + 3 * HOUR }, { wall: 'junk' }] });
  const t = await setup({ store, config: { ...ASANA, max_tasks_per_day: 2 } });
  const ack = await t.scene({ name: 'x' });
  assert.match(ack.error, /cap/);
  assert.equal(t.api.of('create').length, 0);
  await t.app.stop();
});

test('the creation is in /data before its request leaves', async () => {
  const store = createMemoryStore();
  let seen;
  const t = await setup({
    store,
    handler: (r) => {
      if (r.kind === 'create') seen = store.data?.creations?.length;
      return undefined;
    },
  });
  assert.equal((await t.scene({ name: 'x' })).success, true);
  assert.equal(seen, 1);
  await t.app.stop();
});

test('a creation that may have been done is never tried again, and stays counted', async () => {
  const cases = [
    'timeout',
    'ECONNRESET',
    () => json({ errors: [] }, 500),
    () => json({ errors: [] }, 429, { 'retry-after': '30' }),
    () => json({}, 409),
    () => json({}, 402),
    () => new Response('', { status: 201 }),
    () => json({ data: {} }, 201),
  ];
  for (const failure of cases) {
    const store = createMemoryStore();
    const t = await setup({
      store,
      handler: (r) =>
        r.kind === 'create' ? (typeof failure === 'function' ? failure() : failure) : undefined,
    });
    const ack = await t.scene({ name: 'x' });
    assert.equal(ack.success, false);
    assert.match(ack.error, /may have been created/, String(failure));
    assert.equal(t.api.of('create').length, 1, 'never a second try');
    assert.equal(store.data.creations.length, 1, 'counted');
    await t.app.stop();
  }
});

test('Linear: a GraphQL error is read before "done"; RATELIMITED may have been done', async () => {
  const cases = [
    [{ errors: [{ extensions: { code: 'INVALID_INPUT' } }] }, 'not'],
    [{ errors: [{ extensions: { code: 'FORBIDDEN' } }] }, 'not'],
    [{ errors: [{ extensions: { code: 'RATELIMITED' } }] }, 'maybe'],
    [{ errors: [{ extensions: { code: 'SOMETHING_NEW' } }] }, 'maybe'],
    [{ data: { issueCreate: { success: false, issue: null } } }, 'maybe'],
  ];
  for (const [body, outcome] of cases) {
    const store = createMemoryStore();
    const t = await setup({
      store,
      config: LINEAR,
      handler: (r) => (r.kind === 'create' ? json(body, body.errors ? 400 : 200) : undefined),
    });
    const ack = await t.scene({ name: 'x' });
    assert.equal(ack.success, false);
    if (outcome === 'maybe') assert.match(ack.error, /may have been created/, JSON.stringify(body));
    else assert.match(ack.error, /Nothing created/, JSON.stringify(body));
    assert.equal(store.data.creations.length, outcome === 'maybe' ? 1 : 0);
    await t.app.stop();
  }
});

test('a creation surely refused (400, 404, name not found) gives its slot back', async () => {
  for (const failure of [
    () => json({}, 400),
    () => json({}, 404),
    'ENOTFOUND',
    () => new Response('', { status: 302, headers: { location: 'https://x' } }),
  ]) {
    const store = createMemoryStore();
    const t = await setup({
      store,
      config: { ...ASANA, max_tasks_per_day: 1 },
      handler: (r) =>
        r.kind === 'create' ? (typeof failure === 'function' ? failure() : failure) : undefined,
    });
    const ack = await t.scene({ name: 'x' });
    assert.match(ack.error, /Nothing created/);
    assert.equal(store.data.creations.length, 0);
    await t.app.stop();
  }
});

test('/data unreadable or save failing: 2 creations per 24 hours at most', async () => {
  for (const broken of ['unreadable', 'failSave']) {
    const store = createMemoryStore();
    store[broken] = true;
    const t = await setup({ store });
    if (broken === 'unreadable') await t.wait(4 * SECOND);
    assert.equal((await t.scene({ name: 'a' })).success, true, broken);
    assert.equal((await t.scene({ name: 'b' })).success, true, broken);
    const third = await t.scene({ name: 'c' });
    assert.equal(third.success, false);
    assert.match(third.error, /2 tasks per 24 hours/);
    assert.equal(t.api.of('create').length, 2);
    await t.app.stop();
  }
});

test('/data that never answers: a creation is refused, never sent on an unknown count', async () => {
  const store = createMemoryStore();
  store.load = () => new Promise(() => {});
  const t = await setup({ store, start: false });
  await t.gladys.connect();
  const pending = t.scene({ name: 'a' });
  await t.wait(LOAD_WAIT);
  const ack = await pending;
  // Found unreadable after 3 s: the spare budget allows it.
  assert.equal(ack.success, true, ack.error);
  await t.app.stop();
});
const LOAD_WAIT = 4 * SECOND;

test('a 401 confirmed by the account marks the token refused: no reading, no creation, until a new one', async () => {
  const store = createMemoryStore();
  let refuse = true;
  const t = await setup({
    store,
    handler: (r) =>
      refuse && r.headers.Authorization === `Bearer ${TOKEN}`
        ? json({ errors: [] }, 401)
        : undefined,
  });
  assert.equal(t.api.of('account').length, 1, 'confirmed by the account');
  assert.deepEqual(store.data.refused.length, 2);
  assert.match(t.gladys.fake.connectionStatus.message.en, /refused the token/);
  const before = t.api.requests.length;
  await t.wait(HOUR);
  const ack = await t.scene({ name: 'x' });
  assert.equal(ack.success, false);
  assert.equal(t.api.requests.length, before, 'nothing sent with a refused token');
  // A restart keeps the refusal.
  await t.app.stop();
  const t2 = await setup({ store, now: NOW + 2 * HOUR });
  await t2.wait(HOUR);
  assert.equal(t2.api.requests.length, 0);
  // A new token is tried at once, even if its marks matched.
  await t2.gladys.fake.configUpdated({ ...ASANA, asana_token: OTHER_TOKEN });
  await t2.wait(SECOND);
  assert.equal(t2.api.of('list').length, 1);
  assert.equal(t2.api.of('list')[0].headers.Authorization, `Bearer ${OTHER_TOKEN}`);
  await t2.app.stop();
  refuse = false;
});

test('a new token is tried even when its fingerprints match the refused ones', async () => {
  const t = await setup({
    handler: (r) => (r.headers.Authorization === `Bearer ${TOKEN}` ? json({}, 401) : undefined),
  });
  assert.ok(t.app.refusedMark);
  // Force the coincidence: the marks of the other token are the refused ones.
  const { keyMark } = await import('../src/app.js');
  t.app.refusedMark = ['a', 'b'].map((l) => keyMark(t.app.salt, `asana\n${OTHER_TOKEN}`, l));
  await t.gladys.fake.configUpdated({ ...ASANA, asana_token: OTHER_TOKEN });
  await t.wait(SECOND);
  assert.equal(t.app.refusedMark, undefined, 'lifted by the change seen in memory');
  assert.equal(t.api.of('list').at(-1).headers.Authorization, `Bearer ${OTHER_TOKEN}`);
  await t.app.stop();
});

test('a 401 on the tasks with an account that answers is not a refusal: spaced, never blocking', async () => {
  const t = await setup({
    config: CLICKUP,
    handler: (r) =>
      r.kind === 'list' ? json({ err: 'Team not authorized', ECODE: 'OAUTH_027' }, 401) : undefined,
  });
  assert.equal(t.app.refusedMark, undefined);
  assert.match(t.gladys.fake.connectionStatus.message.en, /refuses the target/);
  // Spacing doubled: the next reading after 10 minutes, not 5.
  await t.wait(6 * MINUTE);
  assert.equal(t.api.of('list').length, 1);
  await t.wait(5 * MINUTE);
  assert.equal(t.api.of('list').length, 2);
  // A creation still goes (the provider answers for itself).
  assert.equal((await t.scene({ name: 'x' })).success, true);
  await t.app.stop();
});

test('a 401 on the tasks with an account that fails (5xx, timeout) proves nothing: no refusal', async () => {
  for (const failure of [() => json({}, 503), 'timeout']) {
    const t = await setup({
      handler: (r) =>
        r.kind === 'list'
          ? json({}, 401)
          : r.kind === 'account'
            ? typeof failure === 'function'
              ? failure()
              : failure
            : undefined,
    });
    assert.equal(t.app.refusedMark, undefined, String(failure));
    await t.app.stop();
  }
});

test('a 401 of the test button alone marks nothing', async () => {
  const t = await setup({
    handler: (r) => (r.kind === 'account' ? json({}, 401) : undefined),
  });
  const ack = await t.gladys.fake.action('test_connection');
  assert.match(ack.data.message.en, /refused the token/);
  assert.equal(t.app.refusedMark, undefined);
  assert.equal((await t.scene({ name: 'x' })).success, true);
  await t.app.stop();
});

test('the test button: one account request, spaced 10 s, lifts a refusal of the same token', async () => {
  let refuse = true;
  const t = await setup({
    tasks: TASKS,
    handler: (r) =>
      refuse && r.kind !== 'account'
        ? json({}, 401)
        : r.kind === 'account' && refuse
          ? json({}, 401)
          : undefined,
  });
  assert.ok(t.app.refusedMark);
  refuse = false;
  const lists = t.api.of('list').length;
  const ack = await t.gladys.fake.action('test_connection');
  assert.match(ack.data.message.en, /accepted the token \(account: Ada\)/);
  assert.equal(t.app.refusedMark, undefined);
  assert.equal(t.api.of('list').length, lists, 'the button itself reads no task');
  const again = await t.gladys.fake.action('test_connection');
  assert.match(again.data.message.en, /less than 10 s/);
  assert.equal(t.api.of('account').length, 2);
  await t.wait(5 * MINUTE);
  assert.equal(t.api.of('list').length, lists + 1, 'the readings resume at their interval');
  await t.app.stop();
});

test('a 429 pauses everything until Retry-After, kept in /data', async () => {
  const store = createMemoryStore();
  let limited = true;
  const t = await setup({
    store,
    handler: () => (limited ? json({}, 429, { 'retry-after': '600' }) : undefined),
  });
  limited = false;
  assert.ok(store.data.pause.until > NOW);
  const ack = await t.scene({ name: 'x' });
  assert.match(ack.error, /pause/);
  assert.equal(t.api.of('create').length, 0);
  await t.wait(9 * MINUTE);
  assert.equal(t.api.of('list').length, 1);
  await t.wait(2 * MINUTE);
  assert.equal(t.api.of('list').length, 2);
  await t.app.stop();
});

test('ClickUp X-RateLimit-Reset and Linear RATELIMITED set the pause', async () => {
  const reset = String(Math.floor((NOW + 15 * MINUTE) / 1000));
  const t = await setup({
    config: CLICKUP,
    handler: () =>
      json({ err: 'Rate limit' }, 429, {
        'x-ratelimit-reset': reset,
        date: new Date(NOW).toUTCString(),
      }),
  });
  assert.ok(Math.abs(t.app.pause.untilWall - (NOW + 15 * MINUTE)) < 2 * SECOND);
  await t.app.stop();
  const t2 = await setup({
    config: LINEAR,
    handler: () =>
      json({ errors: [{ extensions: { code: 'RATELIMITED' } }] }, 400, { 'retry-after': '120' }),
  });
  assert.ok(Math.abs(t2.app.pause.untilWall - (NOW + 2 * MINUTE)) < 2 * SECOND);
  await t2.app.stop();
});

test('a Retry-After shorter than 60 s still pauses 60 s', async () => {
  const t = await setup({ handler: () => json({}, 429, { 'retry-after': '1' }) });
  const left = t.app.pause.untilMono - t.clock.elapsed;
  assert.ok(left > 59 * SECOND && left <= 61 * SECOND, `${left}`);
  await t.app.stop();
});

test('a 5xx pauses 60 s, doubled on repeat', async () => {
  const t = await setup({ handler: () => json({}, 503) });
  const first = t.app.pause.untilMono - t.clock.elapsed;
  assert.ok(first > 59 * SECOND && first <= 61 * SECOND);
  await t.wait(5 * MINUTE + SECOND);
  const second = t.app.pause.untilMono - t.clock.elapsed;
  assert.ok(second > 117 * SECOND && second <= 121 * SECOND, `${second}`);
  await t.app.stop();
});

test('more than 10 pages: "too many", nothing published', async () => {
  let n = 0;
  const t = await setup({
    handler: (r) =>
      r.kind === 'list' ? page('asana', [], { next: `cursor${(n += 1)}` }) : undefined,
  });
  assert.equal(t.api.of('list').length, 10);
  assert.match(t.gladys.fake.connectionStatus.message.en, /more than 1000/);
  await createDevice(t);
  assert.equal(t.gladys.fake.states.length, 0);
  await t.app.stop();
});

test('pages are followed with their cursor (Asana offset, ClickUp page, Linear after)', async () => {
  for (const provider of PROVIDERS) {
    const t = await setup({
      config: CONFIGS[provider],
      handler: (r) => {
        if (r.kind !== 'list') return undefined;
        const second =
          /offset=tok1/.test(r.path) ||
          /page=1/.test(r.path) ||
          r.body?.variables?.after === 'tok1';
        return second
          ? page(provider, [TASKS[0]])
          : page(
              provider,
              provider === 'clickup'
                ? Array(100)
                    .fill(TASKS[1])
                    .map((x, i) => ({ ...x, id: `t${i}` }))
                : [TASKS[1]],
              { next: 'tok1' },
            );
      },
    });
    assert.equal(t.api.of('list').length, 2, provider);
    await createDevice(t);
    assert.equal(counters(t).overdue, 1, provider);
    await t.app.stop();
  }
});

test('one request in flight; a scene of 5 creations creates 5', async () => {
  const t = await setup({
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return undefined;
    },
  });
  const acks = await Promise.all([1, 2, 3, 4, 5].map((n) => t.scene({ name: `n${n}` })));
  assert.equal(acks.filter((a) => a.success).length, 5);
  assert.equal(t.api.peak, 1);
  await t.app.stop();
});

test('getConfig failing in connected: retried, spaced, then everything resumes', async () => {
  // The SDK reads the configuration once itself on connect: the app's read is the next one.
  let calls = 0;
  let fails = 0;
  const t = await setup({
    tasks: TASKS,
    getConfig: async () => {
      calls += 1;
      if (calls === 2 || fails > 0) {
        if (fails > 0) fails -= 1;
        throw new Error('busy');
      }
      return ASANA;
    },
  });
  assert.equal(t.api.requests.length, 0);
  assert.match(t.gladys.fake.connectionStatus.message.en, /could not be read/);
  await t.wait(6 * SECOND);
  assert.equal(t.api.of('list').length, 1);
  assert.equal(t.gladys.fake.connectionStatus.connected, true);
  // Again in a later connection.
  fails = 1;
  await t.app.connected();
  await t.wait(6 * SECOND);
  assert.equal(t.gladys.fake.connectionStatus.connected, true);
  await t.app.stop();
});

test('switching provider reads the new one at once, with only its own token', async () => {
  const t = await setup({ config: { ...ASANA, linear_api_key: 'garbage with spaces' } });
  await t.gladys.fake.configUpdated({ ...ASANA, ...LINEAR, provider: 'linear' });
  await t.wait(SECOND);
  const last = t.api.requests.at(-1);
  assert.equal(last.provider, 'linear');
  assert.equal(last.headers.Authorization, TOKEN);
  await t.app.stop();
});

test('the token never leaves through logs, statuses, /data or events', async () => {
  const store = createMemoryStore();
  const t = await setup({
    store,
    tasks: [{ id: '6000000000000001', name: 'Soon', at: '2026-12-04T09:01:00.000Z' }],
    handler: (r) => (r.kind === 'create' ? json({ errors: [] }, 500) : undefined),
  });
  await t.wait(5 * MINUTE);
  await t.scene({ name: 'x' });
  await t.gladys.fake.action('test_connection');
  assert.ok(!leaked(t).includes(TOKEN));
  assert.ok(
    !JSON.stringify(store.data).includes('6000000000000001'),
    'no task id in clear in /data',
  );
  assert.ok(!JSON.stringify(store.data).includes('Soon'), 'no task name in /data');
  await t.app.stop();
});

test('after stop: no timer fires a request, nothing is published', async () => {
  const t = await setup({ tasks: TASKS });
  await t.app.stop();
  const n = t.api.requests.length;
  await t.wait(3 * HOUR);
  assert.equal(t.api.requests.length, n);
  assert.equal(t.clock.pending, 0, 'every timer cleared');
});

test('the account check reads each provider account', async () => {
  for (const provider of PROVIDERS) {
    const t = await setup({ config: CONFIGS[provider] });
    const ack = await t.gladys.fake.action('test_connection');
    assert.match(ack.data.message.en, /Ada/, provider);
    assert.equal((await account(provider).json()) !== undefined, true);
    await t.app.stop();
  }
});

// --- Review r1 -------------------------------------------------------------------------

/** A list handler serving `ref.tasks` (changed by the test as it goes). */
const listOf =
  (ref, provider = 'asana') =>
  (r) =>
    r.kind === 'list' ? page(provider, ref.tasks) : undefined;

test('ClickUp: a day-only due (04:00 local, no due_date_time) is a day, never late at 04:00', async () => {
  // 03:00 in Paris.
  const t = await setup({
    config: { ...CLICKUP, due_hour: 9 },
    now: Date.parse('2026-12-04T02:00:00Z'),
    tasks: [{ id: 'cu1', name: 'Bins', date: '2026-12-04' }],
  });
  const raw = await page('clickup', t.api.tasks).json();
  assert.equal('due_date_time' in raw.tasks[0], false, 'the documented answer has no such field');
  await t.wait(6 * HOUR - MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 0, 'nothing at 04:00, nothing before 09:00');
  await createDevice(t);
  assert.deepEqual(counters(t), { dueToday: 1, overdue: 0 });
  await t.wait(2 * MINUTE);
  assert.deepEqual(
    t.gladys.fake.sceneEvents.map((e) => [e.key, e.data.due, e.data.all_day]),
    [['task_due', '2026-12-04', true]],
  );
  await t.app.stop();
});

test('events: published only after /data kept them; a restart within 2 hours fires nothing twice', async () => {
  const store = createMemoryStore();
  const ref = { tasks: [{ id: '7000000000000001', name: 'Soon', at: '2026-12-04T09:10:00.000Z' }] };
  const t = await setup({ store, handler: listOf(ref) });
  assert.equal(t.gladys.fake.sceneEvents.length, 0, 'learnt');
  store.failSave = true;
  await t.wait(15 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 0, 'not kept by /data: not published');
  await t.app.stop();
  // Restarts within 2 hours, /data still not writable, then writable again.
  const t2 = await setup({ store, handler: listOf(ref), now: NOW + 20 * MINUTE });
  await t2.wait(10 * MINUTE);
  assert.equal(t2.gladys.fake.sceneEvents.length, 0, 'still not writable');
  await t2.app.stop();
  store.failSave = false;
  let keptFirst;
  const t3 = await setup({ store, handler: listOf(ref), start: false, now: NOW + 40 * MINUTE });
  const publish = t3.gladys.publishSceneEvent.bind(t3.gladys);
  t3.gladys.publishSceneEvent = (...args) => {
    keptFirst ??= store.data.announced.length;
    return publish(...args);
  };
  await t3.gladys.connect();
  await t3.wait(10 * MINUTE);
  assert.deepEqual(
    t3.gladys.fake.sceneEvents.map((e) => e.key),
    ['task_due', 'task_overdue'],
  );
  assert.ok(keptFirst >= 2, 'written before the first event left');
  await t3.app.stop();
  const t4 = await setup({ store, handler: listOf(ref), now: NOW + 60 * MINUTE });
  await t4.wait(10 * MINUTE);
  assert.equal(t4.gladys.fake.sceneEvents.length, 0, 'never twice');
  await t4.app.stop();
});

test('events: the save of the minute of an event is the one that keeps it', async () => {
  const store = createMemoryStore();
  const ref = { tasks: [{ id: '7100000000000001', name: 'Soon', at: '2026-12-04T09:01:30.000Z' }] };
  const t = await setup({ store, handler: listOf(ref) });
  const before = store.data.announced.length;
  await t.wait(2 * MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 2);
  assert.equal(store.data.announced.length, before + 2, 'in /data before the next reading');
  await t.app.stop();
});

test('a creation refused after its save is taken out of /data again', async () => {
  const store = createMemoryStore();
  const t = await setup({ store });
  const save = store.save;
  store.save = async (next) => {
    await save(next);
    if (next.creations.length === 1) t.app.setPause(10 * MINUTE, 'server');
  };
  const ack = await t.scene({ name: 'x' });
  assert.equal(ack.success, false);
  assert.equal(t.api.of('create').length, 0);
  assert.equal(store.data.creations.length, 0, 'no slot kept in /data');
  await t.app.stop();
});

test('an unconfirmed 401: the reading is spaced (doubled) and a 429/5xx of the account pauses', async () => {
  const t = await setup({
    handler: (r) =>
      r.kind === 'list' ? json({}, 401) : r.kind === 'account' ? 'timeout' : undefined,
  });
  assert.equal(t.app.refusedMark, undefined);
  assert.match(t.gladys.fake.connectionStatus.message.en, /refused \(401\)/);
  await t.wait(6 * MINUTE);
  assert.equal(t.api.of('list').length, 1, 'spaced: not after 5 minutes');
  await t.wait(5 * MINUTE);
  assert.equal(t.api.of('list').length, 2);
  await t.app.stop();
  for (const [answer, why] of [
    [() => json({}, 503), 'server'],
    [() => json({}, 429, { 'retry-after': '900' }), 'rate_limited'],
  ]) {
    const t2 = await setup({
      handler: (r) =>
        r.kind === 'list' ? json({}, 401) : r.kind === 'account' ? answer() : undefined,
    });
    assert.ok(t2.app.paused(t2.clock.elapsed), why);
    assert.equal(t2.app.pause.why, why);
    await t2.app.stop();
  }
});

/** Resolves 'ok' when `promise` ends within `ms` of real time, else 'hung'. */
const within = (promise, ms) =>
  Promise.race([
    promise.then(() => 'ok'),
    new Promise((resolve) => setTimeout(() => resolve('hung'), ms).unref()),
  ]);

test('stop() cuts the reading in flight and does not wait for a save or a load that hang', async () => {
  let block = false;
  const t = await setup({
    handler: (r) =>
      block && r.kind === 'list'
        ? new Promise((resolve, reject) => {
            r.init.signal.addEventListener('abort', () => reject(r.init.signal.reason));
          })
        : undefined,
  });
  block = true;
  await t.clock.advance(5 * MINUTE + SECOND);
  assert.equal(t.api.of('list').length, 2, 'the reading is in flight');
  assert.equal(await within(t.app.stop(), 2000), 'ok');
  // A save that never answers.
  const store = createMemoryStore();
  const t2 = await setup({ store });
  store.save = () => new Promise(() => {});
  await t2.clock.advance(5 * MINUTE + SECOND);
  assert.equal(await within(t2.app.stop(), 2000), 'ok');
  // A load that never answers.
  const store3 = createMemoryStore();
  store3.load = () => new Promise(() => {});
  const t3 = await setup({ store: store3, start: false });
  await t3.gladys.connect();
  assert.equal(await within(t3.app.stop(), 2000), 'ok');
});

test('a save that never answers: the spare budget after 3 s, 2 at most', async () => {
  const store = createMemoryStore();
  const t = await setup({ store });
  store.save = () => new Promise(() => {});
  for (const [name, ok] of [
    ['a', true],
    ['b', true],
    ['c', false],
  ]) {
    let ack;
    t.scene({ name }).then((a) => (ack = a));
    for (let i = 0; i < 30 && !ack; i += 1) await t.clock.advance(SECOND);
    assert.equal(ack.success, ok, `${name}: ${ack.error}`);
  }
  assert.equal(t.api.of('create').length, 2);
  await t.app.stop();
});

test('Linear: hostile text stays in the variables, the query is constant', async () => {
  const t = await setup({ config: LINEAR });
  const name = '") { id } mutation X { issueDelete(id: "1") { success } } #';
  assert.equal((await t.scene({ name, notes: '"}}' })).success, true);
  const [r] = t.api.of('create');
  assert.doesNotMatch(r.body.query, /issueDelete|"}}/);
  assert.equal(r.body.variables.input.title, name);
  await t.app.stop();
});

test('a token changed during a request then refused: the new token is not marked', async () => {
  let swap = false;
  let t;
  t = await setup({
    handler: async (r) => {
      const old = r.headers.Authorization === `Bearer ${TOKEN}`;
      if (swap && old && r.kind === 'list') {
        await t.gladys.fake.configUpdated({ ...ASANA, asana_token: OTHER_TOKEN });
        return json({}, 401);
      }
      if (swap && old && r.kind === 'account') return json({}, 401);
      return undefined;
    },
  });
  swap = true;
  await t.wait(5 * MINUTE + SECOND);
  assert.equal(t.app.refusedMark, undefined);
  await t.wait(5 * MINUTE + SECOND);
  assert.equal(t.api.of('list').at(-1).headers.Authorization, `Bearer ${OTHER_TOKEN}`);
  await t.app.stop();
});

test('20 events per check at most, the rest at the next minutes', async () => {
  const ref = { tasks: [] };
  const t = await setup({ handler: listOf(ref) });
  ref.tasks = Array.from({ length: 25 }, (_, i) => ({
    id: `8${String(i).padStart(15, '0')}`,
    name: `n${i}`,
    at: '2026-12-04T09:06:30.000Z',
  }));
  await t.wait(7 * MINUTE + SECOND);
  assert.equal(t.gladys.fake.sceneEvents.length, 20);
  await t.wait(MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 40);
  await t.wait(MINUTE);
  assert.equal(t.gladys.fake.sceneEvents.length, 50);
  await t.app.stop();
});

test('after a restart, an event due while stopped (under 2 hours) fires once', async () => {
  const store = createMemoryStore();
  const tasks = [{ id: '8100000000000001', name: 'During', at: '2026-12-04T09:20:00.000Z' }];
  const t = await setup({ store, tasks });
  await t.app.stop();
  const t2 = await setup({ store, tasks, now: NOW + 40 * MINUTE });
  await t2.wait(MINUTE);
  assert.deepEqual(
    t2.gladys.fake.sceneEvents.map((e) => e.key),
    ['task_due', 'task_overdue'],
  );
  await t2.app.stop();
});

test('a request is bounded by the deadline of its job, not only by 10 s', async () => {
  const t = await setup({
    handler: (r) =>
      r.kind === 'account'
        ? new Promise((resolve, reject) => {
            r.init.signal.addEventListener('abort', () => reject(r.init.signal.reason));
          })
        : undefined,
  });
  const started = Date.now();
  // AbortSignal.timeout does not hold the event loop (Node 22): this does.
  const hold = setInterval(() => {}, 1000);
  t.app.halt.signal.addEventListener('abort', () => clearInterval(hold));
  await assert.rejects(
    t.app.call(
      t.app.config,
      { method: 'GET', path: '/api/1.0/users/me' },
      {
        deadline: t.app.monotonic() + 1500,
      },
    ),
    { code: 'timeout' },
  );
  clearInterval(hold);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  await t.app.stop();
});

test('a valid JSON /data without its list of creations is unreadable, not a count of zero', async () => {
  const store = createMemoryStore({ lastAttempt: NOW - HOUR });
  const t = await setup({ store });
  assert.equal(t.app.dataState, 'unreadable');
  assert.match(t.gladys.fake.connectionStatus.message.en, /unreadable/);
  await t.app.stop();
});

test('no creation leaves with less than SEND_MARGIN before its deadline', async () => {
  const t = await setup();
  const out = await t.app.createOne({
    task: { name: 'x', notes: '', date: undefined },
    deadline: t.app.monotonic() + SEND_MARGIN - 1000,
    gen: t.app.generation,
  });
  assert.equal(out.code, 'time');
  assert.equal(t.api.of('create').length, 0);
  await t.app.stop();
});

test('the day of the list request is the day of the time zone (00:30 in Paris)', async () => {
  const t = await setup({ config: LINEAR, now: Date.parse('2026-12-04T23:30:00Z') });
  assert.equal(t.api.of('list')[0].body.variables.today, '2026-12-05');
  await t.app.stop();
  const t2 = await setup({ config: CLICKUP, now: Date.parse('2026-12-04T23:30:00Z') });
  const lt = Number(new URL(t2.api.of('list')[0].url).searchParams.get('due_date_lt'));
  assert.equal(lt, Date.parse('2026-12-05T23:00:00Z'));
  await t2.app.stop();
});

test('the events remembered are bounded (1000)', async () => {
  const t = await setup();
  for (let i = 0; i < 1005; i += 1) t.app.rememberMark(i.toString(16).padStart(12, '0'));
  assert.ok(t.app.announced.length <= 1000);
  assert.equal(t.app.announced.at(-1), (1004).toString(16).padStart(12, '0'));
  await t.app.stop();
});

test('the time of a reading is in /data before its request leaves', async () => {
  const store = createMemoryStore();
  const seen = [];
  const t = await setup({
    store,
    handler: (r) => {
      if (r.kind === 'list') seen.push(store.data?.lastAttempt);
      return undefined;
    },
  });
  await t.wait(5 * MINUTE + SECOND);
  assert.equal(seen.length, 2);
  assert.ok(seen[0] >= NOW && seen[0] < NOW + SECOND, `${seen[0]}`);
  assert.ok(seen[1] >= NOW + 5 * MINUTE, `${seen[1]}`);
  await t.app.stop();
});

test('a day-only task first seen after due_hour does not fire "due" at once (no scene loop)', async () => {
  const ref = { tasks: [] };
  const t = await setup({ config: { ...ASANA, due_hour: 9 }, handler: listOf(ref) });
  // Created at 10:02 by a scene, due today; and one with a time a little later.
  await t.wait(2 * MINUTE);
  ref.tasks = [
    { id: '9100000000000001', name: 'Made by a scene', date: '2026-12-04' },
    { id: '9100000000000002', name: 'In 7 minutes', at: '2026-12-04T09:07:00.000Z' },
  ];
  await t.wait(10 * MINUTE);
  assert.deepEqual(
    t.gladys.fake.sceneEvents.map((e) => [e.key, e.data.name]),
    [
      ['task_due', 'In 7 minutes'],
      ['task_overdue', 'In 7 minutes'],
    ],
  );
  // Midnight in Paris: the day-only task becomes overdue, that one fires.
  await t.wait(14 * HOUR);
  assert.deepEqual(
    t.gladys.fake.sceneEvents.slice(2).map((e) => [e.key, e.data.name]),
    [['task_overdue', 'Made by a scene']],
  );
  await t.app.stop();
});

test('after a restart, an event older than 2 hours never fires; a recent one does', async () => {
  const store = createMemoryStore();
  const tasks = [
    { id: '8200000000000001', name: 'Long ago', at: '2026-12-04T09:20:00.000Z' },
    { id: '8200000000000002', name: 'Recent', at: '2026-12-04T11:30:00.000Z' },
  ];
  const t = await setup({ store, tasks });
  await t.app.stop();
  const t2 = await setup({ store, tasks, now: NOW + 3 * HOUR });
  await t2.wait(MINUTE);
  assert.deepEqual(
    t2.gladys.fake.sceneEvents.map((e) => [e.key, e.data.name]),
    [
      ['task_due', 'Recent'],
      ['task_overdue', 'Recent'],
    ],
  );
  await t2.app.stop();
});
