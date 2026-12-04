// -----------------------------------------------------------------------------
// Keys of the manifest, the three providers, bounds and delays. The manifest
// keys are forever: a renamed key is a removed key for every scene and
// configuration using it.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of this integration, from package.json (copied in the image). */
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const USER_AGENT = `gladys-asana-clickup-linear/${VERSION} (+https://github.com/LM1LC3N7/gladys-asana-clickup-linear)`;

/**
 * The three providers, read on 2026-12-04 in their official documentation:
 *   - Asana REST API 1.0 (https://developers.asana.com/reference): personal
 *     access token as `Authorization: Bearer`; GET /tasks?project=… lists the
 *     tasks of a project, POST /tasks creates one; 150 requests per minute on
 *     a free domain, 429 with Retry-After (seconds).
 *   - ClickUp API v2 (https://developer.clickup.com/reference): personal token
 *     as the bare `Authorization` value; GET /list/{id}/task (100 tasks a
 *     page), POST /list/{id}/task; 100 requests per minute per token, 429 with
 *     X-RateLimit-Reset (Unix time).
 *   - Linear GraphQL API (https://linear.app/developers): personal API key as
 *     the bare `Authorization` value, POST /graphql; 2,500 requests per hour,
 *     429 with the error code RATELIMITED and Retry-After (seconds).
 * One provider at a time, chosen in the configuration.
 */
export const PROVIDERS = {
  asana: { name: 'Asana', base: 'https://app.asana.com', host: 'app.asana.com' },
  clickup: { name: 'ClickUp', base: 'https://api.clickup.com', host: 'api.clickup.com' },
  linear: { name: 'Linear', base: 'https://api.linear.app', host: 'api.linear.app' },
};
export const PROVIDER_KEYS = Object.keys(PROVIDERS);

export const CONFIG = {
  PROVIDER: 'provider',
  ASANA_TOKEN: 'asana_token',
  ASANA_PROJECT: 'asana_project_gid',
  CLICKUP_TOKEN: 'clickup_token',
  CLICKUP_LIST: 'clickup_list_id',
  LINEAR_KEY: 'linear_api_key',
  LINEAR_TEAM: 'linear_team_id',
  TIME_ZONE: 'time_zone',
  DUE_HOUR: 'due_hour',
  POLL_MINUTES: 'poll_minutes',
  MAX_PER_DAY: 'max_tasks_per_day',
};

export const ACTIONS = { TEST: 'test_connection' };
export const SCENE_ACTION = 'create_task';
export const SCENE_TRIGGERS = { DUE: 'task_due', OVERDUE: 'task_overdue' };

/** The one device and its two counters (external ids are forever). */
export const DEVICE_TYPE = 'tasks';
export const FEATURES = { DUE_TODAY: 'due_today', OVERDUE: 'overdue' };

/** Defaults, mirrored by the manifest (test/manifest.test.js ties them). */
export const DEFAULTS = {
  [CONFIG.PROVIDER]: 'asana',
  [CONFIG.TIME_ZONE]: 'Europe/Paris',
  [CONFIG.DUE_HOUR]: 9,
  [CONFIG.POLL_MINUTES]: 5,
  [CONFIG.MAX_PER_DAY]: 10,
};
/** Integer bounds [min, max] of the numeric options. */
export const BOUNDS = {
  [CONFIG.DUE_HOUR]: [0, 23],
  [CONFIG.POLL_MINUTES]: [2, 60],
  [CONFIG.MAX_PER_DAY]: [1, 100],
};

/** The window of the creation cap (rolling), in ms. */
export const CAP_WINDOW = 24 * 60 * 60_000;
/**
 * Spare budget while /data is unreadable or a save fails: a creation past it
 * is refused, since its count could not survive a restart.
 */
export const SPARE_CREATIONS = 2;
/** Creations remembered for the cap (at most 100 per 24 h). */
export const MAX_CREATIONS_KEPT = 200;

/** One request, from the first byte to the last byte of the answer. */
export const HTTP_TIMEOUT = 10_000;
/** A page of tasks is read up to this size; anything larger is cut. */
export const MAX_ANSWER_BYTES = 1024 * 1024;
/** An answer to a creation or the account is small. */
export const MAX_SMALL_ANSWER = 64 * 1024;
/** Pages of tasks read at most per reading (100 tasks a page). */
export const MAX_PAGES = 10;
export const PAGE_SIZE = 100;

/**
 * Scene action budget: the manifest's timeout_seconds (60 s) counts from the
 * moment the scene reaches the action, Gladys' own wait for the connection
 * (up to 15 s) included: 40 s here leave that room.
 */
export const SCENE_BUDGET = 40_000;
/** Test button budget: under the manifest's timeout_seconds (60 s). */
export const BUTTON_BUDGET = 45_000;
/** A reading in the background: all its pages within this. */
export const READ_BUDGET = 60_000;
/** Jobs waiting for their turn (one request in flight at a time). */
export const MAX_QUEUE = 20;

/** Pause after a 429 or a 5xx: Retry-After when given, bounded, growing on repeat. */
export const PAUSE_MIN = 60_000;
export const PAUSE_MAX = 6 * 60 * 60_000;

/** /data: a read taking longer counts as unreadable (read again every 10 s). */
export const LOAD_TIMEOUT = 3_000;
export const STORE_RETRY = 10_000;
export const SAVE_TIMEOUT = 3_000;
export const STATUS_TIMEOUT = 4_000;
export const MAX_STATE_BYTES = 64 * 1024;

/**
 * What a creation needs before the deadline: the save before it, the
 * request, the save after it, and a margin.
 */
export const SEND_MARGIN = HTTP_TIMEOUT + 2 * SAVE_TIMEOUT + 500;

/** The local due check, every minute: it makes no request. */
export const DUE_TICK = 60_000;
/** An event older than this is never fired (a restart, a long pause). */
export const MAX_EVENT_AGE = 2 * 60 * 60_000;
/** Events fired by one check at most (an import of 50 tasks). */
export const MAX_EVENTS_PER_CHECK = 20;
/** Announced events remembered (short salted fingerprints in /data). */
export const MAX_ANNOUNCED = 1000;
/** Longest string a scene event carries (the core caps them at 1000). */
export const MAX_EVENT_TEXT = 1000;

/** The task created from a scene: name and notes bounds (characters). */
export const MAX_NAME = 500;
export const MAX_NOTES = 5000;
/** A due date typed as a number of days: 0 (today) to this. */
export const MAX_DUE_DAYS = 365;
