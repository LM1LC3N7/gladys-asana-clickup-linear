// -----------------------------------------------------------------------------
// The integration: reads the open tasks of ONE target (an Asana project, a
// ClickUp list or a Linear team, of the provider chosen in the
// configuration) every `poll_minutes`, publishes two counters (due today,
// overdue), fires the scene triggers "task due" and "task overdue", and
// creates a task in that same target from a scene. Built on
// gladys-plivo-telnyx (same author): same queue, /data, cap, pause, refusal
// fingerprints, spare budget and "may have been done".
//
// Guards of a creation, in the order it meets them:
//   - one request in flight at a time (readings and creations share a queue
//     of 20 at most, each job with its own deadline: a job whose time is over
//     does nothing);
//   - a pause after a 429 (Retry-After or the reset header, bounded 60 s to
//     6 h) or a 5xx (60 s, doubled on repeat, 6 h at most), kept in /data;
//   - a refused token (401 on the tasks, confirmed by a 401 of the account)
//     is never used again by a reading or a scene: two 8-bit salted
//     fingerprints are kept in /data, lifted by a new token (or another
//     provider) or by a success of the test button;
//   - the cap (rolling 24 hours, whatever the provider): the tasks created,
//     plus this one, must not pass `max_tasks_per_day`. A creation is counted
//     before its request leaves, and given back only when the provider surely
//     did not do it; the times are kept in /data so a restart does not reset
//     the cap. While /data cannot keep a creation, a spare budget of 2 per 24
//     hours, counted in memory;
//   - the provider, its token and the target are the configuration's: a scene
//     never names another target;
//   - a creation that may have been done (timeout, connection cut, 429, 5xx, a
//     4xx not documented as a refusal, an answer that does not read) is never
//     tried again: a second try could be a second task.
//
// Readings: never faster than `poll_minutes`, a restart included (the time of
// the last attempt is in /data, written before the request); the test button
// reads the account only. Events: a task whose moment passed more than 2
// hours ago never fires; the first reading of a target this run knows
// nothing about (no /data, another target) fires nothing, it only learns.
//
// Clocks: `monotonic` decides (cap window, pause, deadlines, spacing); `now`
// (wall) dates /data and the status, and places the dues in the calendar.
// -----------------------------------------------------------------------------

import { createHmac, randomBytes } from 'node:crypto';
import {
  BUTTON_BUDGET,
  CAP_WINDOW,
  DEVICE_TYPE,
  DUE_TICK,
  FEATURES,
  HTTP_TIMEOUT,
  LOAD_TIMEOUT,
  MAX_ANNOUNCED,
  MAX_CREATIONS_KEPT,
  MAX_DUE_DAYS,
  MAX_EVENTS_PER_CHECK,
  MAX_NAME,
  MAX_NOTES,
  MAX_PAGES,
  MAX_QUEUE,
  MAX_SMALL_ANSWER,
  PAUSE_MAX,
  PAUSE_MIN,
  PROVIDERS,
  READ_BUDGET,
  SAVE_TIMEOUT,
  SCENE_BUDGET,
  SEND_MARGIN,
  SPARE_CREATIONS,
  STATUS_TIMEOUT,
  STORE_RETRY,
} from './constants.js';
import { credentialsOf, normalizeConfig, sourceOf } from './config.js';
import { ApiError, request } from './http.js';
import { T, named, reasonMessage, reasonOf, sceneError } from './i18n.js';
import {
  CONTROLS,
  CONTROLS_BUT_LINES,
  accountRequest,
  createRequest,
  listRequest,
  readAccount,
  readCreated,
  readPage,
} from './providers.js';
import { classify, eventData, reachedEvents } from './tasks.js';
import { addDays, localParts, validDate } from './time.js';

const realTimers = { setTimeout, clearTimeout, setInterval, clearInterval };
const CONFIG_RETRY = [5_000, 10_000, 30_000, 60_000, 300_000];
const NOT_CHECKED = { en: 'Not checked', fr: 'Non vérifié' };
/** The test button reads the account at most once per 10 s. */
const BUTTON_SPACING = 10_000;
/** A target refused (403, 404) is read again at most every hour. */
const MAX_SPACING = 60 * 60_000;

/** Configuration issues that stop everything, in the order they are told. */
const BLOCKING = [
  'bad_provider',
  'no_token',
  'bad_token',
  'no_target',
  'bad_target',
  'bad_time_zone',
];
/** The issues that stop the test button (the token only). */
const CHECK_BLOCKING = ['bad_provider', 'no_token', 'bad_token'];

/** A refused creation: nothing was done. `code` is a key of T.reason. */
export class NotDone extends Error {
  constructor(code) {
    super(code);
    this.name = 'NotDone';
    this.code = code;
  }
}

/**
 * An 8-bit fingerprint of the credentials under `label`: enough to recognise
 * them, never to find them back. Two labels are kept (16 bits together), so a
 * new token matches a refused one by chance once in 65 536 after a restart.
 */
export const keyMark = (salt, credentials, label = 'a') =>
  createHmac('sha256', salt).update(`${label}:${credentials}`).digest('hex').slice(0, 2);
const LABELS = ['a', 'b'];
/** A salted fingerprint of an event or of the target (never the ids themselves). */
const mark = (salt, value, size = 12) =>
  createHmac('sha256', salt).update(value).digest('hex').slice(0, size);

export class App {
  constructor({
    gladys,
    logger = console,
    now = Date.now,
    monotonic = () => performance.now(),
    timers = realTimers,
    store,
    fetchImpl = (...args) => globalThis.fetch(...args),
    random = (n) => randomBytes(n).toString('hex'),
  }) {
    Object.assign(this, { gladys, logger, now, monotonic, timers, store, fetchImpl, random });
    this.config = undefined;
    this.configTries = 0;
    this.configTimer = undefined;
    this.configReading = undefined;
    /** /data: undefined (not read yet), 'ok', 'missing' or 'unreadable'. */
    this.dataState = undefined;
    this.loading = undefined;
    this.loadTimer = undefined;
    this.storeTimer = undefined;
    this.saveFailed = false;
    this.salt = undefined;
    this.refusedMark = undefined;
    /** Tasks counted for the cap: { mono, wall, spare? }. */
    this.creations = [];
    this.pause = { untilMono: 0, untilWall: 0, why: undefined, streak: 0 };
    this.pauseTimer = undefined;
    /** Readings. */
    this.pollTimer = undefined;
    this.tickTimer = undefined;
    this.lastAttemptMono = undefined;
    this.lastAttemptWall = undefined;
    this.spacing = 1;
    this.lastIssue = undefined;
    /** The last complete reading: { tasks, mono, wall, source }. */
    this.cache = undefined;
    /** Events: raw keys of this run, fingerprints of /data, the target they belong to. */
    this.seenKeys = new Set();
    this.announced = [];
    this.storedSource = undefined;
    this.knownSource = undefined;
    this.eventJob = Promise.resolve();
    this.lastButtonMono = undefined;
    this.queue = Promise.resolve();
    this.waiting = 0;
    this.running = false;
    this.generation = 0;
    this.lastStatus = undefined;
    this.statusJob = Promise.resolve();
    /** Aborted by stop(): the reading in flight and a save that hangs. */
    this.halt = new AbortController();
  }

  // --- Life cycle ---------------------------------------------------------------

  async start() {
    this.running = true;
    this.halt = new AbortController();
    const gen = (this.generation += 1);
    this.loadState();
    this.tickTimer = this.timers.setInterval(() => this.tick(), DUE_TICK);
    this.loadDevices(gen);
    await this.readConfig(gen);
  }

  /** Every (re)connection: started once, then the config read again and the status re-sent. */
  async connected() {
    if (!this.running) return this.start();
    this.lastStatus = undefined;
    await this.readConfig(this.generation);
    this.publishStatus();
  }

  async stop() {
    this.running = false;
    this.generation += 1;
    for (const key of ['configTimer', 'loadTimer', 'storeTimer', 'pauseTimer', 'pollTimer']) {
      if (this[key]) this.timers.clearTimeout(this[key]);
      this[key] = undefined;
    }
    if (this.tickTimer) this.timers.clearInterval(this.tickTimer);
    this.tickTimer = undefined;
    // The reading in flight is cut (a creation in flight is not: its outcome
    // must be known), and a save that hangs is no longer waited for.
    this.halt.abort();
    await this.idle();
  }

  /** Resolves when the queued jobs, the events and the status are done (tests, stop). */
  async idle() {
    await this.queue;
    await this.eventJob;
    await this.statusJob;
  }

  /** The devices of Gladys (to publish only to a created device); a failure leaves none. */
  loadDevices(gen) {
    Promise.resolve()
      .then(() => this.gladys.getDevices())
      .then(() => {
        if (gen === this.generation) this.publishCounts();
      })
      .catch((err) => this.logger.warn(`Devices not read: ${err?.message ?? err}`));
  }

  // --- Configuration ------------------------------------------------------------

  /** Reads the configuration; on failure, again later, spaced, without end. */
  async readConfig(gen) {
    if (this.configReading) return this.configReading;
    this.configReading = (async () => {
      try {
        const raw = await this.gladys.getConfig();
        if (gen !== this.generation) return;
        this.applyConfig(raw);
      } catch (err) {
        if (gen !== this.generation) return;
        const delay = CONFIG_RETRY[Math.min(this.configTries, CONFIG_RETRY.length - 1)];
        this.configTries += 1;
        this.logger.warn(
          `Configuration not read (${err?.message ?? err}): new try in ${delay / 1000} s`,
        );
        if (!this.config)
          this.publishStatus({ connected: false, message: T.status.config_unread(delay / 1000) });
        if (this.configTimer) this.timers.clearTimeout(this.configTimer);
        this.configTimer = this.timers.setTimeout(() => {
          this.configTimer = undefined;
          if (this.running && gen === this.generation) this.readConfig(gen);
        }, delay);
      } finally {
        this.configReading = undefined;
      }
    })();
    return this.configReading;
  }

  /**
   * Every configuration read (start, reconnection, retry, onConfigUpdated).
   * A token changed during the run, compared as it is in memory, lifts the
   * refusal: a new one is always tried (its marks could match the refused
   * ones by chance). A new target or token reads soon; the same configuration
   * keeps the schedule.
   */
  applyConfig(raw) {
    const before = this.config;
    this.config = normalizeConfig(raw ?? {});
    this.configTries = 0;
    if (this.configTimer) this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    const credsChanged = before && credentialsOf(before) !== credentialsOf(this.config);
    const sourceChanged = before && sourceOf(before) !== sourceOf(this.config);
    if (credsChanged && this.refusedMark) {
      this.refusedMark = undefined;
      this.save();
    }
    if (credsChanged || sourceChanged) {
      this.spacing = 1;
      this.lastIssue = undefined;
      if (sourceChanged) this.cache = undefined;
      this.schedule(0);
    } else if (!before || before.pollMinutes !== this.config.pollMinutes || !this.pollTimer) {
      this.schedule();
    }
    this.publishStatus();
  }

  /** onConfigUpdated: nothing is created, only the status and the schedule change. */
  configUpdated(raw) {
    this.applyConfig(raw);
  }

  /** The config for an action: read once more (bounded) when not read yet. */
  async configForAction() {
    if (!this.config && this.running) {
      let timer;
      const late = new Promise((resolve) => {
        timer = this.timers.setTimeout(resolve, 3_000);
      });
      await Promise.race([this.readConfig(this.generation), late]);
      this.timers.clearTimeout(timer);
    }
    if (!this.config) throw new NotDone('config_unread');
    return this.config;
  }

  // --- /data ----------------------------------------------------------------------

  /**
   * One read at a time. A read that takes more than 3 s counts as unreadable
   * for now (its result is still applied if it ends); unreadable: read again
   * every 10 s.
   */
  loadState() {
    if (this.loading || this.dataState === 'ok' || this.dataState === 'missing') return;
    const gen = this.generation;
    this.loading = Promise.resolve()
      .then(() => this.store.load())
      .catch(() => ({ status: 'unreadable' }))
      .then((result) => {
        this.loading = undefined;
        if (this.loadTimer) this.timers.clearTimeout(this.loadTimer);
        this.loadTimer = undefined;
        if (gen !== this.generation || !this.running) return;
        this.restore(result);
      });
    if (this.loadTimer) this.timers.clearTimeout(this.loadTimer);
    this.loadTimer = this.timers.setTimeout(() => {
      this.loadTimer = undefined;
      if (this.loading && gen === this.generation && this.running) {
        this.restore({ status: 'unreadable' });
      }
    }, LOAD_TIMEOUT);
  }

  /** The next read of an unreadable /data, 10 s later (later again while one hangs). */
  retryLoad() {
    if (this.storeTimer || !this.running) return;
    this.storeTimer = this.timers.setTimeout(() => {
      this.storeTimer = undefined;
      if (!this.running) return;
      if (this.loading) this.retryLoad();
      else this.loadState();
    }, STORE_RETRY);
  }

  /** Before a creation: /data read, or found unreadable (the first read is bounded). */
  async dataForCreate() {
    if (this.dataState !== undefined || !this.running) return;
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, LOAD_TIMEOUT + 100);
    });
    await Promise.race([this.loading ?? Promise.resolve(), late]);
    this.timers.clearTimeout(timer);
    if (this.dataState === undefined) throw new NotDone('data_pending');
  }

  restore(result) {
    const first = this.dataState === undefined;
    if (result.status === 'unreadable') {
      if (this.dataState !== 'unreadable')
        this.logger.warn('/data is unreadable or too slow: read again every 10 s');
      this.dataState = 'unreadable';
      this.publishStatus();
      this.retryLoad();
      // No time of the last attempt: the first reading waits a whole interval.
      if (first) this.schedule();
      return;
    }
    const data = result.status === 'ok' ? result.data : {};
    // A file that reads but whose list of creations does not: unreadable (the
    // cap never opens on a damaged file).
    if (result.status === 'ok' && !Array.isArray(data.creations)) {
      this.restore({ status: 'unreadable' });
      return;
    }
    const hadCreations = this.creations.length > 0;
    const wall = this.now();
    const mono = this.monotonic();
    // The creations of the last 24 hours. A time in the future (a wall clock
    // set back) or one that does not read counts as now: the cap stays on the
    // safe side.
    const kept = [];
    for (const item of Array.isArray(data.creations)
      ? data.creations.slice(-MAX_CREATIONS_KEPT)
      : []) {
      const good = typeof item?.wall === 'number' && Number.isFinite(item.wall);
      const itemWall = good ? Math.min(item.wall, wall) : wall;
      const age = wall - itemWall;
      if (age >= CAP_WINDOW) continue;
      kept.push({ mono: mono - age, wall: itemWall });
    }
    this.creations = [...kept, ...this.creations].slice(-MAX_CREATIONS_KEPT);
    // The pause: a remaining time bounded by the maximum.
    const until = data.pause?.until;
    if (typeof until === 'number' && Number.isFinite(until) && until > wall) {
      const left = Math.min(until - wall, PAUSE_MAX);
      if (mono + left > this.pause.untilMono) {
        this.setPause(left, data.pause.why === 'rate_limited' ? 'rate_limited' : 'server', false);
      }
    }
    if (Number.isInteger(data.pause?.streak) && data.pause.streak >= 0 && data.pause.streak < 20) {
      this.pause.streak = Math.max(this.pause.streak, data.pause.streak);
    }
    // The time of the last attempt of a reading: a date in the future is invalid.
    const attempt = data.lastAttempt;
    if (typeof attempt === 'number' && Number.isFinite(attempt) && attempt <= wall) {
      if (this.lastAttemptWall === undefined || attempt > this.lastAttemptWall) {
        this.lastAttemptWall = attempt;
        this.lastAttemptMono = Math.max(this.lastAttemptMono ?? -Infinity, mono - (wall - attempt));
      }
    }
    // The refused token: its marks under the salt of /data.
    const oldSalt = this.salt;
    const oldMark = this.refusedMark;
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) {
      this.salt = data.salt;
      this.refusedMark =
        Array.isArray(data.refused) &&
        data.refused.length === LABELS.length &&
        data.refused.every((m) => typeof m === 'string' && /^[0-9a-f]{2}$/.test(m))
          ? [...data.refused]
          : undefined;
    }
    // A refusal seen in this run (before /data was read) is kept under the new salt.
    const creds = this.config ? credentialsOf(this.config) : undefined;
    const carried =
      oldMark &&
      oldSalt &&
      creds &&
      LABELS.every((l, i) => keyMark(oldSalt, creds, l) === oldMark[i]);
    if (carried) this.markRefused(creds);
    // The events announced: fingerprints under the salt of /data, and the target they belong to.
    if (Array.isArray(data.announced) && this.salt === data.salt) {
      const good = data.announced.filter((m) => typeof m === 'string' && /^[0-9a-f]{12}$/.test(m));
      this.storedSource = typeof data.source === 'string' ? data.source : undefined;
      this.announced = [...new Set([...good, ...this.announced])].slice(-MAX_ANNOUNCED);
    }
    if (this.salt) {
      for (const key of this.seenKeys) this.rememberMark(mark(this.salt, `ev:${key}`));
    }
    const wasUnreadable = this.dataState === 'unreadable';
    this.dataState = result.status;
    this.publishStatus();
    if (first || wasUnreadable) this.schedule();
    // What this run counted before /data was read is written now.
    if (wasUnreadable || hadCreations || carried) this.save();
  }

  snapshot() {
    return {
      salt: this.salt,
      refused: this.refusedMark ?? null,
      pause:
        this.pause.untilMono > this.monotonic()
          ? { until: this.pause.untilWall, why: this.pause.why, streak: this.pause.streak }
          : { streak: this.pause.streak },
      lastAttempt: this.lastAttemptWall ?? null,
      source: this.storedSource ?? null,
      announced: this.announced,
      creations: this.creations.map(({ wall }) => ({ wall })),
    };
  }

  /** Saves the state, bounded in time; never over an unreadable /data. Resolves true when saved. */
  async save() {
    if (this.dataState !== 'ok' && this.dataState !== 'missing') return false;
    if (!this.salt) this.salt = this.random(16);
    let timer;
    let onHalt;
    const { signal } = this.halt;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('timeout'), SAVE_TIMEOUT);
      onHalt = () => resolve('stopped');
      if (signal.aborted) onHalt();
      else signal.addEventListener('abort', onHalt, { once: true });
    });
    try {
      const job = this.store.save(this.snapshot()).then(() => 'ok');
      job.catch(() => {});
      const outcome = await Promise.race([job, late]);
      if (outcome === 'stopped') return false;
      if (outcome !== 'ok') this.logger.warn('/data not saved in time');
      else if (this.dataState === 'missing') this.dataState = 'ok';
      this.noteSave(outcome === 'ok');
      return outcome === 'ok';
    } catch (err) {
      this.logger.warn(`/data not saved: ${err?.code ?? err?.message ?? err}`);
      this.noteSave(false);
      return false;
    } finally {
      this.timers.clearTimeout(timer);
      signal.removeEventListener('abort', onHalt);
    }
  }

  noteSave(ok) {
    if (this.saveFailed === !ok) return;
    this.saveFailed = !ok;
    this.publishStatus();
  }

  // --- Guards -----------------------------------------------------------------------

  markRefused(credentials) {
    if (!this.salt) this.salt = this.random(16);
    this.refusedMark = LABELS.map((l) => keyMark(this.salt, credentials, l));
  }

  isRefused(credentials) {
    return Boolean(
      this.refusedMark &&
      this.salt &&
      LABELS.every((l, i) => keyMark(this.salt, credentials, l) === this.refusedMark[i]),
    );
  }

  /** A pause of `ms` (60 s to 6 h; a pause read back from /data keeps its remaining time). */
  setPause(ms, why, grow = true) {
    const delay = Math.min(PAUSE_MAX, Math.max(grow ? PAUSE_MIN : 1, ms));
    const mono = this.monotonic();
    this.pause.untilMono = mono + delay;
    this.pause.untilWall = this.now() + delay;
    this.pause.why = why;
    if (grow) this.pause.streak = Math.min(this.pause.streak + 1, 19);
    if (this.pauseTimer) this.timers.clearTimeout(this.pauseTimer);
    this.pauseTimer = this.timers.setTimeout(() => {
      this.pauseTimer = undefined;
      this.publishStatus();
    }, delay + 1);
  }

  paused(mono) {
    return mono < this.pause.untilMono;
  }

  /** Tasks created in the 24 hours before `mono`; `spare`: only those made while /data could not keep them. */
  used(mono, spare = false) {
    this.creations = this.creations.filter((s) => mono - s.mono < CAP_WINDOW);
    return this.creations.filter((s) => !spare || s.spare).length;
  }

  /** /data cannot keep a creation now: not read (unreadable, too slow) or the last save failed. */
  unsafe(unsaved) {
    return unsaved || (this.dataState !== 'ok' && this.dataState !== 'missing');
  }

  /** Why no creation may leave now, or undefined. Read once per decision. */
  blocked({ deadline, gen, unsaved = false }) {
    const mono = this.monotonic();
    const config = this.config;
    if (!this.running || gen !== this.generation) return 'stopped';
    if (deadline - mono < SEND_MARGIN) return 'time';
    if (this.paused(mono)) return 'paused';
    for (const issue of BLOCKING) if (config.issues.includes(issue)) return issue;
    if (this.isRefused(credentialsOf(config))) return 'refused';
    if (this.used(mono) + 1 > config.maxPerDay) return 'cap';
    if (this.unsafe(unsaved) && this.used(mono, true) + 1 > SPARE_CREATIONS) return 'data_unsafe';
    return undefined;
  }

  /** One job at a time, at most MAX_QUEUE waiting. */
  enqueue(fn) {
    if (this.waiting >= MAX_QUEUE) throw new NotDone('queue_full');
    this.waiting += 1;
    const job = this.queue.then(fn);
    this.queue = job.catch(() => {});
    return job.finally(() => {
      this.waiting -= 1;
    });
  }

  /**
   * A request to the provider of `config`, bounded by `deadline` (monotonic).
   * A reading is cut by stop(); a creation (`write`) is not.
   */
  call(config, req, { deadline, write = false, limit } = {}) {
    const left = deadline - this.monotonic();
    if (left < 500) return Promise.reject(new ApiError('timeout', { sent: 'no' }));
    return request(config, {
      ...req,
      write,
      limit,
      timeout: Math.min(HTTP_TIMEOUT, left),
      signal: write ? undefined : this.halt.signal,
      fetchImpl: this.fetchImpl,
      now: this.now,
    });
  }

  /**
   * A 401 on the tasks or a creation: the token itself, or only the target?
   * The account answers: its own 401 confirms the refusal ('refused'), a
   * success says the target is not allowed ('forbidden'), anything else
   * proves nothing (undefined); a 429 or a 5xx of the account pauses, as on
   * any route.
   */
  async confirmRefusal(config, deadline) {
    if (deadline - this.monotonic() < 1_000) return undefined;
    try {
      await this.call(config, accountRequest(config), { deadline, limit: MAX_SMALL_ANSWER });
      return 'forbidden';
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'refused') return 'refused';
      await this.onFailure(err, config, deadline);
      return undefined;
    }
  }

  /** What a failure changes for the next requests (pause, refusal, status). */
  async onFailure(err, config, deadline) {
    if (err.code === 'refused') {
      const verdict = await this.confirmRefusal(config, deadline);
      if (verdict === 'refused' && credentialsOf(config) === credentialsOf(this.config)) {
        this.markRefused(credentialsOf(config));
      } else if (verdict === 'forbidden') {
        this.lastIssue = { code: 'forbidden' };
      }
      return verdict;
    }
    if (err.code === 'rate_limited') {
      this.setPause(err.retryAfter ?? PAUSE_MIN * 2 ** this.pause.streak, 'rate_limited');
    } else if (err.code === 'server') {
      this.setPause(PAUSE_MIN * 2 ** this.pause.streak, 'server');
    }
    return undefined;
  }

  /** A message with the name of the provider (by default the one of the configuration). */
  say(message, provider = this.config?.provider) {
    return named(message, PROVIDERS[provider]?.name ?? 'Asana / ClickUp / Linear');
  }

  // --- Readings -------------------------------------------------------------------------

  /** The interval between two readings now (doubled after a refused target, 1 h at most). */
  interval() {
    const base = (this.config?.pollMinutes ?? 5) * 60_000;
    return Math.max(base, Math.min(base * this.spacing, MAX_SPACING));
  }

  /**
   * The next reading: `delay` from now when given (a new target or token),
   * else one interval after the last attempt; never before the pause ends,
   * never before /data is read or found unreadable.
   */
  schedule(delay) {
    if (!this.running || !this.config || this.dataState === undefined) return;
    if (this.pollTimer) this.timers.clearTimeout(this.pollTimer);
    const mono = this.monotonic();
    let wait = delay;
    if (wait === undefined) {
      wait =
        this.lastAttemptMono === undefined
          ? this.dataState === 'unreadable'
            ? this.interval()
            : 0
          : this.lastAttemptMono + this.interval() - mono;
    }
    wait = Math.max(0, wait);
    if (this.paused(mono)) wait = Math.max(wait, this.pause.untilMono - mono + 1);
    const gen = this.generation;
    this.pollTimer = this.timers.setTimeout(() => {
      this.pollTimer = undefined;
      if (this.running && gen === this.generation) this.runReading(gen);
    }, wait);
  }

  /** One reading of every page, in the queue. Never with a refused token or during a pause. */
  runReading(gen) {
    const config = this.config;
    if (!config || BLOCKING.some((i) => config.issues.includes(i))) return;
    if (this.isRefused(credentialsOf(config))) return;
    if (this.paused(this.monotonic())) {
      this.schedule();
      return;
    }
    let job;
    try {
      job = this.enqueue(() => this.reading(config, gen));
    } catch (err) {
      if (!(err instanceof NotDone)) throw err;
      this.schedule(this.interval());
      return;
    }
    job.catch((err) => this.logger.error(`Reading failed: ${err?.message ?? err}`));
  }

  async reading(config, gen) {
    if (!this.running || gen !== this.generation) return;
    const deadline = this.monotonic() + READ_BUDGET;
    // The attempt is dated in /data before the request: a restart waits for it.
    this.lastAttemptMono = this.monotonic();
    this.lastAttemptWall = this.now();
    await this.save();
    try {
      if (config !== this.config || this.isRefused(credentialsOf(config))) return;
      const tasks = await this.readAll(config, deadline, gen);
      if (gen !== this.generation || config !== this.config) return;
      this.spacing = 1;
      this.pause.streak = 0;
      this.lastIssue = undefined;
      this.markNew(tasks, config);
      this.cache = {
        tasks,
        mono: this.monotonic(),
        wall: this.now(),
        source: sourceOf(config),
      };
      this.logger.info(
        `Read ${tasks.length} open task(s) with a due date from ${PROVIDERS[config.provider].name}`,
      );
      this.publishCounts();
      this.checkEvents();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (gen !== this.generation || err.code === 'paused') return;
      this.logger.warn(
        `Reading of ${PROVIDERS[config.provider].name} failed: ${err.code}${err.status ? ` (${err.status})` : ''}`,
      );
      const verdict = await this.onFailure(err, config, deadline);
      if (err.code === 'refused' && verdict === undefined) {
        // A 401 the account did not confirm: not read, spaced like a refused target.
        this.lastIssue = { code: 'read_failed', why: 'refused' };
        this.spacing = Math.min(this.spacing * 2, 64);
      } else if (verdict === 'forbidden' || err.code === 'forbidden' || err.code === 'not_found') {
        this.lastIssue = { code: err.code === 'not_found' ? 'not_found' : 'forbidden' };
        this.spacing = Math.min(this.spacing * 2, 64);
      } else if (err.code === 'too_many') {
        this.lastIssue = { code: 'too_many' };
      } else if (!['rate_limited', 'server'].includes(err.code) && verdict !== 'refused') {
        this.lastIssue = { code: 'read_failed', why: err.code };
      }
    } finally {
      if (gen === this.generation) {
        await this.save();
        this.publishStatus();
        this.schedule();
      }
    }
  }

  /** Every page of open tasks due up to today; more than MAX_PAGES: 'too_many'. */
  async readAll(config, deadline, gen) {
    const today = localParts(this.now(), config.timeZone).date;
    const tasks = new Map();
    let cursor;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (!this.running || gen !== this.generation) throw new ApiError('network');
      if (this.paused(this.monotonic())) throw new ApiError('paused');
      const req = listRequest(config, {
        today,
        cursor: typeof cursor === 'string' ? cursor : undefined,
        page,
      });
      const json = await this.call(config, req, { deadline });
      const out = readPage(config, json, page);
      for (const task of out.tasks) tasks.set(task.id, task);
      if (out.more) throw new ApiError('unreadable');
      if (out.next === undefined) return [...tasks.values()];
      cursor = out.next;
    }
    throw new ApiError('too_many');
  }

  /**
   * `since` on each task: undefined when it was there at the first reading of
   * the target in this run (the 2-hour rule decides), else the wall time of
   * the reading before the one that first saw it (a moment before it is not
   * fired: the task was created after its own due, e.g. by a scene).
   */
  markNew(tasks, config) {
    const prev = this.cache?.source === sourceOf(config) ? this.cache : undefined;
    const keyOf = (t) => `${t.id}|${t.at ?? t.date}`;
    const known = new Map(prev ? prev.tasks.map((t) => [keyOf(t), t.since]) : []);
    for (const task of tasks) {
      task.since = known.has(keyOf(task)) ? known.get(keyOf(task)) : prev?.wall;
    }
  }

  /** The last reading, when recent enough to publish from: two intervals, 2 hours at most. */
  freshCache() {
    const c = this.cache;
    if (!c || !this.config || c.source !== sourceOf(this.config)) return undefined;
    const age = this.monotonic() - c.mono;
    const limit = Math.min(2 * this.interval() + DUE_TICK, 2 * 60 * 60_000);
    return age >= 0 && age <= limit ? c : undefined;
  }

  /** Every minute: the counters and the events of the last reading (no request). */
  tick() {
    if (!this.running) return;
    this.publishCounts();
    this.checkEvents();
    this.publishStatus();
  }

  // --- Device ---------------------------------------------------------------------------

  /** The ids of the one device: per provider and target (another target is another device). */
  ids(config = this.config) {
    return this.gladys.externalIds(DEVICE_TYPE, `${config.provider}-${config.target}`);
  }

  device(config = this.config) {
    const ids = this.ids(config);
    const feature = (key, name) => ({
      name,
      external_id: ids.feature(key),
      category: 'counter-sensor',
      type: 'integer',
      min: 0,
      max: 100000,
      read_only: true,
      has_feedback: false,
      keep_history: true,
    });
    return {
      name: `${PROVIDERS[config.provider].name} tasks`,
      external_id: ids.device,
      features: [feature(FEATURES.DUE_TODAY, 'Due today'), feature(FEATURES.OVERDUE, 'Overdue')],
    };
  }

  /** Scan: the device of the configured target (none while the configuration is incomplete). */
  async scan() {
    const config = this.config;
    const ok = config && !BLOCKING.some((i) => config.issues.includes(i));
    await this.gladys.publishDiscoveredDevices(ok ? [this.device(config)] : []);
  }

  /** A device created or updated: the SDK forgot its values, sent again when fresh. */
  deviceCreated() {
    this.publishCounts();
  }

  /** The counters, from a fresh reading only, to a created device only. */
  publishCounts() {
    const cache = this.freshCache();
    if (!cache || !this.running) return;
    const ids = this.ids();
    const devices = Array.isArray(this.gladys.devices) ? this.gladys.devices : [];
    if (!devices.some((d) => d?.external_id === ids.device)) return;
    const counts = classify(cache.tasks, this.now(), this.config.timeZone);
    Promise.resolve()
      .then(() =>
        this.gladys.publishChangedStates([
          { device_feature_external_id: ids.feature(FEATURES.DUE_TODAY), state: counts.dueToday },
          { device_feature_external_id: ids.feature(FEATURES.OVERDUE), state: counts.overdue },
        ]),
      )
      .catch((err) => this.logger.warn(`Counters not published: ${err?.message ?? err}`));
  }

  // --- Events -----------------------------------------------------------------------------

  rememberMark(m) {
    if (this.announced.includes(m)) return;
    this.announced.push(m);
    if (this.announced.length > MAX_ANNOUNCED)
      this.announced.splice(0, this.announced.length - MAX_ANNOUNCED);
  }

  isAnnounced(key) {
    return (
      this.seenKeys.has(key) ||
      Boolean(this.salt && this.announced.includes(mark(this.salt, `ev:${key}`)))
    );
  }

  remember(key) {
    this.seenKeys.add(key);
    if (this.seenKeys.size > 2 * MAX_ANNOUNCED) {
      const first = this.seenKeys.values().next().value;
      this.seenKeys.delete(first);
    }
    if (!this.salt) this.salt = this.random(16);
    this.rememberMark(mark(this.salt, `ev:${key}`));
  }

  /**
   * The events reached since the last check, from a fresh reading: fired
   * once, oldest first, 20 per check at most (the rest at the next minute);
   * older than 2 hours, remembered without firing. A target this run knows
   * nothing about is learnt first, without firing. An event is published
   * only once /data keeps it: a save that fails (or an unreadable /data)
   * publishes nothing, so that a restart never fires it a second time.
   */
  checkEvents() {
    if (!this.running) return;
    const gen = this.generation;
    this.eventJob = this.eventJob
      .then(() => this.runEvents(gen))
      .catch((err) => this.logger.warn(`Events not checked: ${err?.message ?? err}`));
  }

  async runEvents(gen) {
    const cache = this.freshCache();
    if (!cache || !this.running || gen !== this.generation) return;
    const config = this.config;
    if (!this.salt) this.salt = this.random(16);
    const source = sourceOf(config);
    const sourceMark = mark(this.salt, `src:${source}`, 8);
    const learn = this.knownSource !== source && this.storedSource !== sourceMark;
    // A target learnt is written too: a restart must not learn it again.
    let changed = this.storedSource !== sourceMark;
    this.knownSource = source;
    this.storedSource = sourceMark;
    const events = reachedEvents(cache.tasks, this.now(), config);
    const fire = [];
    for (const event of events) {
      if (this.isAnnounced(event.key)) continue;
      if (!learn && event.fresh && fire.length >= MAX_EVENTS_PER_CHECK) continue;
      this.remember(event.key);
      changed = true;
      if (!learn && event.fresh) fire.push(event);
    }
    if (!changed) return;
    const saved = await this.save();
    if (!fire.length) return;
    if (!saved) return this.unfired(fire.length);
    for (const event of fire) {
      if (!this.running || gen !== this.generation) return;
      const data = eventData(event.task, {
        timeZone: config.timeZone,
        provider: PROVIDERS[config.provider].name,
      });
      let timer;
      const late = new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve('timeout'), STATUS_TIMEOUT);
      });
      try {
        const sent = Promise.resolve(this.gladys.publishSceneEvent(event.trigger, data));
        sent.catch(() => {});
        if ((await Promise.race([sent.then(() => 'ok'), late])) !== 'ok')
          this.logger.warn(`Scene event ${event.trigger} not acknowledged in time`);
      } catch (err) {
        this.logger.warn(`Scene event ${event.trigger} not published: ${err?.message ?? err}`);
      } finally {
        this.timers.clearTimeout(timer);
      }
    }
  }

  unfired(count) {
    this.logger.warn(
      `${count} scene event(s) not fired: /data could not keep them (a restart would fire them again)`,
    );
  }

  // --- Creation ---------------------------------------------------------------------------

  /** The task of the scene fields, checked: { name, notes, date }; throws NotDone. */
  prepareTask(fields, config) {
    const oneLine = (v) => (typeof v === 'string' ? v.replace(CONTROLS, ' ').trim() : '');
    const name = oneLine(fields.name);
    if (!name) throw new NotDone('empty_name');
    if (name.length > MAX_NAME) throw new NotDone('long_name');
    const notes =
      typeof fields.notes === 'string' ? fields.notes.replace(CONTROLS_BUT_LINES, ' ').trim() : '';
    if (notes.length > MAX_NOTES) throw new NotDone('long_notes');
    let date;
    const due = fields.due;
    if (due !== undefined && due !== null && due !== '') {
      const text =
        typeof due === 'number' ? String(due) : typeof due === 'string' ? due.trim() : '';
      if (/^\d{1,3}$/.test(text) && Number(text) <= MAX_DUE_DAYS) {
        date = addDays(localParts(this.now(), config.timeZone).date, Number(text));
      } else if (validDate(text)) {
        date = text;
      } else if (text !== '') {
        throw new NotDone('bad_due');
      }
    }
    return { name, notes, date };
  }

  /** Creates one task in the target of the configuration; throws NotDone when nothing could start. */
  async create(fields, budget) {
    const deadline = this.monotonic() + budget;
    const config = await this.configForAction();
    for (const issue of BLOCKING) if (config.issues.includes(issue)) throw new NotDone(issue);
    const task = this.prepareTask(fields ?? {}, config);
    await this.dataForCreate();
    const gen = this.generation;
    return this.enqueue(() => this.createOne({ task, deadline, gen }));
  }

  async createOne({ task, deadline, gen }) {
    let late = this.blocked({ deadline, gen });
    if (late) return { ok: false, sent: 'no', code: late };
    const entry = { mono: this.monotonic(), wall: this.now() };
    // Counted before the request leaves: a crash after it cannot free the slot.
    this.creations.push(entry);
    const saved = await this.save();
    // Read again after the save, this creation set apart: the integration,
    // the configuration, the refusal, the pause, the cap, the spare budget
    // when the save failed, as they are now, just before the request.
    this.release(entry);
    late = this.blocked({ deadline: deadline + SEND_MARGIN, gen, unsaved: !saved });
    if (late) {
      // Refused after all: /data no longer counts it either.
      await this.save();
      return { ok: false, sent: 'no', code: late };
    }
    entry.spare = !saved;
    this.creations.push(entry);
    const config = this.config;
    const name = PROVIDERS[config.provider].name;
    try {
      const json = await this.call(config, createRequest(config, task), {
        deadline: this.monotonic() + HTTP_TIMEOUT,
        write: true,
        limit: MAX_SMALL_ANSWER,
      });
      const created = readCreated(config, json);
      this.pause.streak = 0;
      this.logger.info(`Task created in ${name}`);
      await this.save();
      return { ok: true, ...created, provider: config.provider };
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.sent !== 'maybe') this.release(entry);
      this.logger.warn(
        `Task in ${name} ${err.sent === 'maybe' ? 'may have been created' : 'not created'}: ${err.code}${err.status ? ` (${err.status})` : ''}`,
      );
      const verdict = await this.onFailure(err, config, deadline);
      await this.save();
      this.publishStatus();
      const code = err.code === 'refused' && verdict === 'forbidden' ? 'forbidden' : err.code;
      return { ok: false, sent: err.sent, code, provider: config.provider };
    }
  }

  release(entry) {
    const i = this.creations.indexOf(entry);
    if (i >= 0) this.creations.splice(i, 1);
  }

  // --- Handlers -----------------------------------------------------------------------

  /** Scene action "create_task": outputs, or an error for the scene log. */
  async sceneCreate(fields = {}) {
    let out;
    try {
      out = await this.create(fields, SCENE_BUDGET);
    } catch (err) {
      if (err instanceof NotDone) throw sceneError(this.say(reasonMessage(err.code)));
      throw err;
    }
    if (!out.ok) {
      if (out.sent === 'maybe')
        throw sceneError(this.say(T.uncertain(reasonOf(out.code)), out.provider));
      throw sceneError(this.say(reasonMessage(out.code), out.provider));
    }
    return { id: out.id, url: out.url, name: out.name };
  }

  /**
   * Button "Test the account": one request to the account (never a reading:
   * the tasks are read at their interval), at most once per 10 s. A success
   * lifts a refusal of the same token.
   */
  async testConnection() {
    let config;
    try {
      config = await this.configForAction();
      for (const issue of CHECK_BLOCKING) {
        if (config.issues.includes(issue)) throw new NotDone(issue);
      }
      const mono = this.monotonic();
      if (this.lastButtonMono !== undefined && mono - this.lastButtonMono < BUTTON_SPACING)
        throw new NotDone('spacing');
      if (this.paused(mono)) throw new NotDone('paused');
      this.lastButtonMono = mono;
      const gen = this.generation;
      return this.say(await this.enqueue(() => this.runCheck(config, gen)), config.provider);
    } catch (err) {
      if (err instanceof NotDone) return this.say(reasonMessage(err.code, NOT_CHECKED));
      throw err;
    }
  }

  async runCheck(config, gen) {
    if (!this.running || gen !== this.generation) return reasonMessage('stopped', NOT_CHECKED);
    const deadline = this.monotonic() + BUTTON_BUDGET;
    let message;
    try {
      const json = await this.call(config, accountRequest(config), {
        deadline,
        limit: MAX_SMALL_ANSWER,
      });
      const account = readAccount(config, json);
      // Accepted token lifts the refusal, when it is still the one configured.
      if (credentialsOf(config) === credentialsOf(this.config) && this.refusedMark) {
        this.refusedMark = undefined;
        this.schedule();
      }
      this.pause.streak = 0;
      const cache = this.freshCache();
      message = T.check.ok(
        account,
        cache ? classify(cache.tasks, this.now(), config.timeZone) : undefined,
      );
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      // A 401 of the account route alone marks nothing: the readings confirm.
      if (err.code === 'refused') message = T.check.refused;
      else {
        await this.onFailure(err, config, deadline);
        message = reasonMessage(err.code, NOT_CHECKED);
      }
    }
    await this.save();
    this.publishStatus();
    return message;
  }

  // --- Status -------------------------------------------------------------------------

  /** "14:05" in the time zone of the configuration. */
  clock(wall) {
    return localParts(wall, this.config.timeZone).time;
  }

  currentStatus() {
    const c = this.config;
    if (!c) return undefined;
    const issue = BLOCKING.find((code) => c.issues.includes(code));
    if (issue) return { connected: false, message: this.say(T.status[issue]) };
    if (this.isRefused(credentialsOf(c)))
      return { connected: false, message: this.say(T.status.refused) };
    if (this.paused(this.monotonic())) {
      return {
        connected: false,
        message: this.say(T.status.paused(this.clock(this.pause.untilWall), this.pause.why)),
      };
    }
    if (this.lastIssue) {
      const { code, why } = this.lastIssue;
      const message =
        code === 'read_failed'
          ? T.status.read_failed(reasonOf(why))
          : T.status[code === 'not_found' ? 'forbidden' : code];
      return { connected: false, message: this.say(message) };
    }
    const cache = this.freshCache();
    let message;
    if (cache) {
      const counts = classify(cache.tasks, this.now(), c.timeZone);
      message = this.say(
        T.status.ready(counts.dueToday, counts.overdue, this.clock(cache.wall), c.maxPerDay),
      );
    } else {
      message = this.say(T.status.waiting);
    }
    for (const extra of [
      this.dataState === 'unreadable' && T.status.data_unreadable,
      this.dataState !== 'unreadable' && this.saveFailed && T.status.data_unwritable,
    ]) {
      if (!extra) continue;
      message.en += extra.en;
      message.fr += extra.fr;
    }
    return { connected: true, message };
  }

  /** One status at a time, the same one never twice, bounded in time. */
  publishStatus(state = this.currentStatus()) {
    if (!state || !this.running) return;
    const gen = this.generation;
    this.statusJob = this.statusJob.then(async () => {
      if (gen !== this.generation) return;
      const key = JSON.stringify(state);
      if (key === this.lastStatus) return;
      let timer;
      const late = new Promise((resolve) => {
        timer = this.timers.setTimeout(() => resolve('timeout'), STATUS_TIMEOUT);
      });
      try {
        const sent = Promise.resolve(
          this.gladys.setConnectionStatus(state.connected, state.message),
        );
        sent.catch(() => {});
        if ((await Promise.race([sent.then(() => 'ok'), late])) === 'ok') this.lastStatus = key;
        else this.logger.warn('Status not published in time');
      } catch (err) {
        this.logger.warn(`Status not published: ${err?.message ?? err}`);
      } finally {
        this.timers.clearTimeout(timer);
      }
    });
  }
}
