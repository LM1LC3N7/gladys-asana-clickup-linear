// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, scripted Asana, ClickUp and Linear
// APIs (shapes of their public documentation) and a virtual clock (each read
// moves it 1 µs).
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../../src/app.js';
import { PROVIDERS } from '../../src/constants.js';
import { registerHandlers } from '../../src/handlers.js';
import { createMemoryStore } from '../../src/store.js';
import { zonedToInstant } from '../../src/time.js';
import { testClock } from './clock.js';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
/** 2026-12-04 at 10:00 in Paris (09:00 UTC). */
export const NOW = Date.parse('2026-12-04T09:00:00Z');

/** Test tokens, built at run time (never in the format of a real token). */
export const TOKEN = ['TestToken', '0123456789abcdef', 'NOTREAL'].join('-');
export const OTHER_TOKEN = ['OtherToken', 'fedcba9876543210', 'NOTREAL'].join('-');
export const PROJECT = '1201234567890123';
export const LIST = '901234567890';
export const TEAM = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

export const ASANA = { provider: 'asana', asana_token: TOKEN, asana_project_gid: PROJECT };
export const CLICKUP = { provider: 'clickup', clickup_token: TOKEN, clickup_list_id: LIST };
export const LINEAR = { provider: 'linear', linear_api_key: TOKEN, linear_team_id: TEAM };
export const CONFIGS = { asana: ASANA, clickup: CLICKUP, linear: LINEAR };

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** A fetch failure like undici's: `code` on the cause, or a timeout. */
export function fetchError(kind) {
  if (kind === 'timeout') {
    const err = new Error('The operation was aborted due to timeout');
    err.name = 'TimeoutError';
    return err;
  }
  const err = new TypeError('fetch failed');
  err.cause = Object.assign(new Error(kind), { code: kind });
  return err;
}

/**
 * A task in the common test shape: { id, name, date } or { id, name, at }
 * (ISO instant). Turned into each provider's own shape below.
 */
export function asanaTask(t) {
  return {
    gid: t.id,
    name: t.name,
    completed: false,
    due_on: t.at ? t.at.slice(0, 10) : (t.date ?? null),
    due_at: t.at ?? null,
    permalink_url: `https://app.asana.com/1/1/project/${PROJECT}/task/${t.id}`,
  };
}
export function clickupTask(t) {
  // Get Tasks answers `due_date` only (a string of ms, no `due_date_time`); a
  // day without a time is kept at 04:00 in the user's time zone (Paris here).
  const at = t.at ? Date.parse(t.at) : t.date ? zonedToInstant(t.date, '04:00', 'Europe/Paris') : 0;
  return {
    id: t.id,
    name: t.name,
    status: { status: 'to do', type: 'open' },
    due_date: t.date || t.at ? String(at) : null,
    url: `https://app.clickup.com/t/${t.id}`,
  };
}
export function linearTask(t) {
  return {
    id: t.id,
    identifier: `ENG-${t.id.slice(-3)}`,
    title: t.name,
    dueDate: t.date ?? (t.at ? t.at.slice(0, 10) : null),
    url: `https://linear.app/acme/issue/ENG-${t.id.slice(-3)}`,
  };
}

/** One page of `tasks` (all of them), as each provider answers it. */
export function page(provider, tasks, { next } = {}) {
  if (provider === 'asana')
    return json({ data: tasks.map(asanaTask), next_page: next ? { offset: next } : null });
  if (provider === 'clickup') return json({ tasks: tasks.map(clickupTask), last_page: !next });
  return json({
    data: {
      issues: {
        nodes: tasks.map(linearTask),
        pageInfo: { hasNextPage: !!next, endCursor: next ?? null },
      },
    },
  });
}

let seq = 0;
/** The answer to a creation. */
export function created(provider, name = 'Created') {
  seq += 1;
  const id = `9${String(seq).padStart(11, '0')}`;
  if (provider === 'asana')
    return json(
      { data: { gid: id, name, permalink_url: `https://app.asana.com/1/1/task/${id}` } },
      201,
    );
  if (provider === 'clickup')
    return json({ id: `abc${seq}`, name, url: `https://app.clickup.com/t/abc${seq}` });
  return json({
    data: {
      issueCreate: {
        success: true,
        issue: {
          id: `0000${seq}-aaaa-4bbb-8ccc-000000000000`.slice(0, 36),
          identifier: `ENG-${seq}`,
          title: name,
          url: `https://linear.app/acme/issue/ENG-${seq}`,
        },
      },
    },
  });
}

/** The answer to the account request. */
export function account(provider) {
  if (provider === 'asana') return json({ data: { gid: '1', name: 'Ada' } });
  if (provider === 'clickup') return json({ user: { id: 1, username: 'Ada' } });
  return json({ data: { viewer: { id: 'x', name: 'Ada' } } });
}

/** What kind of request it is: 'list', 'create' or 'account'. */
export function kindOf(r) {
  if (r.provider === 'linear') {
    const q = r.body?.query ?? '';
    if (q.includes('issueCreate')) return 'create';
    if (q.includes('viewer')) return 'account';
    return 'list';
  }
  if (r.method === 'POST') return 'create';
  if (/\/users\/me|\/v2\/user$/.test(r.path.split('?')[0])) return 'account';
  return 'list';
}

/**
 * The three providers: `api.handler(request)` returns a Response, or a string
 * naming a failure ('timeout', 'ECONNRESET', 'ENOTFOUND'…); none = the
 * default answer (the tasks of `api.tasks` on one page, a creation, the account).
 */
export function createApi() {
  const api = { requests: [], handler: undefined, tasks: [], inFlight: 0, peak: 0 };
  api.of = (kind) => api.requests.filter((r) => r.kind === kind);
  api.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const request = {
      url: String(url),
      path: `${u.pathname}${u.search}`,
      method: init.method,
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : undefined,
      init,
    };
    request.provider = Object.keys(PROVIDERS).find((k) => PROVIDERS[k].base === u.origin);
    request.kind = request.provider ? kindOf(request) : 'other';
    api.requests.push(request);
    api.inFlight += 1;
    api.peak = Math.max(api.peak, api.inFlight);
    try {
      if (!request.provider) return new Response('nope', { status: 404 });
      const out = api.handler ? await api.handler(request) : undefined;
      if (typeof out === 'string') throw fetchError(out);
      if (out instanceof Response) return out;
      if (request.kind === 'create') return created(request.provider);
      if (request.kind === 'account') return account(request.provider);
      return page(request.provider, api.tasks);
    } finally {
      api.inFlight -= 1;
    }
  };
  return api;
}

export async function setup({
  config = ASANA,
  store = createMemoryStore(),
  now = NOW,
  start = true,
  handler,
  tasks = [],
  getConfig,
  devices,
} = {}) {
  const gladys = createFakeGladys({ selector: 'asana-clickup-linear', config, devices });
  if (getConfig) gladys.getConfig = getConfig;
  const clock = testClock({ start: now });
  const api = createApi();
  api.handler = handler;
  api.tasks = tasks;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  let random = 0;
  const logger = { info: log, warn: log, error: log, debug: log };
  const app = new App({
    gladys,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
    random: (n) => String((random += 1)).padStart(n * 2, 'a'),
  });
  registerHandlers(gladys, app, logger);
  const wait = async (ms) => {
    await clock.advance(ms);
    await app.idle();
  };
  if (start) {
    await gladys.connect();
    // The configuration and /data arrive through the fake's own I/O: let them land.
    for (
      let i = 0;
      i < 200 && (!app.config || app.dataState === undefined) && !app.configTimer;
      i += 1
    ) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await wait(0);
  }
  /** The scene action, as Gladys runs it: resolves the ack. */
  const scene = (fields) => gladys.fake.sceneAction('create_task', fields);
  return { app, gladys, clock, store, api, wait, lines, scene };
}

/** The device of a configuration, created by the user (to receive the counters). */
export async function createDevice(t) {
  await t.gladys.fake.deviceCreated(t.app.device());
  await t.wait(0);
}

/** Everything the module wrote outside the API: logs, statuses, /data, events, states. */
export function leaked({ lines, gladys, store }) {
  return [
    ...lines,
    JSON.stringify(gladys.fake.connectionStatuses),
    JSON.stringify(store.data ?? {}),
    JSON.stringify(gladys.fake.sceneEvents),
  ].join('\n');
}
