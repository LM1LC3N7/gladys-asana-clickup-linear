// -----------------------------------------------------------------------------
// What each provider is asked and how its answer is read: the open tasks of
// the target (an Asana project, a ClickUp list, a Linear team), the creation
// of a task in it, and the account behind the token. Every field name of the
// three APIs lives here; the rest of the module sees one shape of task:
//   { id, name, url, date: 'YYYY-MM-DD', at?: ms }
// `at` is set when the due has a time, `date` is the local day of the due.
// An answer that does not have the documented shape is 'unreadable', never
// an empty list.
// -----------------------------------------------------------------------------

import { MAX_EVENT_TEXT, PAGE_SIZE } from './constants.js';
import { ApiError } from './http.js';
import { localParts, validDate, zonedToInstant } from './time.js';

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The web addresses each provider gives its tasks (anything else is dropped). */
const URL_HOSTS = {
  asana: /^https:\/\/app\.asana\.com\//,
  clickup: /^https:\/\/app\.clickup\.com\//,
  linear: /^https:\/\/linear\.app\//,
};
/** A cursor of the next page, sent back as given (bounded, URL-safe once encoded). */
const CURSOR = /^[\x21-\x7e]{1,512}$/;

const ASANA_FIELDS = 'name,due_on,due_at,completed,permalink_url';

const unreadable = (sent = 'no') => new ApiError('unreadable', { sent });

// eslint-disable-next-line no-control-regex
export const CONTROLS = /[\u0000-\u001f\u007f]+/g;
// eslint-disable-next-line no-control-regex
export const CONTROLS_BUT_LINES = /[\u0000-\u0008\u000b-\u001f\u007f]+/g;

/** A display text: a string, its controls replaced, bounded. */
export function cleanText(value, max = MAX_EVENT_TEXT) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROLS, ' ').trim().slice(0, max);
}

const urlOf = (provider, value) =>
  typeof value === 'string' && value.length <= 300 && URL_HOSTS[provider].test(value) ? value : '';

// --- Requests ---------------------------------------------------------------------------

const LINEAR_LIST = `query Due($team: ID!, $today: TimelessDate!, $after: String) {
  issues(first: ${PAGE_SIZE}, after: $after, filter: {
    team: { id: { eq: $team } },
    dueDate: { lte: $today },
    state: { type: { nin: ["completed", "canceled"] } }
  }) {
    nodes { id identifier title dueDate url }
    pageInfo { hasNextPage endCursor }
  }
}`;

const LINEAR_CREATE = `mutation Create($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier title url } }
}`;

const LINEAR_VIEWER = 'query Me { viewer { id name } }';

/**
 * The request of one page of open tasks due up to `today` (the local date of
 * the time zone), `cursor` the next-page token of the previous answer.
 */
export function listRequest(config, { today, cursor, page = 0 }) {
  if (config.provider === 'asana') {
    const q = new URLSearchParams({
      project: config.target,
      completed_since: 'now',
      limit: String(PAGE_SIZE),
      opt_fields: ASANA_FIELDS,
    });
    if (cursor) q.set('offset', cursor);
    return { method: 'GET', path: `/api/1.0/tasks?${q}` };
  }
  if (config.provider === 'clickup') {
    const end = zonedToInstant(today, '23:59', config.timeZone) + 60_000;
    const q = new URLSearchParams({
      archived: 'false',
      include_closed: 'false',
      subtasks: 'true',
      order_by: 'due_date',
      due_date_lt: String(end),
      page: String(page),
    });
    return { method: 'GET', path: `/api/v2/list/${config.target}/task?${q}` };
  }
  return {
    method: 'POST',
    path: '/graphql',
    body: {
      query: LINEAR_LIST,
      variables: { team: config.target, today, after: cursor ?? null },
    },
  };
}

/** The request of the account behind the token (the test button). */
export function accountRequest(config) {
  if (config.provider === 'asana')
    return { method: 'GET', path: '/api/1.0/users/me?opt_fields=name' };
  if (config.provider === 'clickup') return { method: 'GET', path: '/api/v2/user' };
  return { method: 'POST', path: '/graphql', body: { query: LINEAR_VIEWER } };
}

/**
 * The request creating ONE task in the target. `task`: { name, notes, date }
 * (`date` 'YYYY-MM-DD' or undefined).
 */
export function createRequest(config, task) {
  if (config.provider === 'asana') {
    const data = { name: task.name, projects: [config.target] };
    if (task.notes) data.notes = task.notes;
    if (task.date) data.due_on = task.date;
    return {
      method: 'POST',
      path: '/api/1.0/tasks?opt_fields=name,permalink_url',
      body: { data },
    };
  }
  if (config.provider === 'clickup') {
    const body = { name: task.name };
    if (task.notes) body.description = task.notes;
    if (task.date) {
      // A day without a time: ClickUp keeps it at 04:00 local (as its own app does).
      body.due_date = zonedToInstant(task.date, '04:00', config.timeZone);
      body.due_date_time = false;
    }
    return { method: 'POST', path: `/api/v2/list/${config.target}/task`, body };
  }
  const input = { teamId: config.target, title: task.name };
  if (task.notes) input.description = task.notes;
  if (task.date) input.dueDate = task.date;
  return { method: 'POST', path: '/graphql', body: { query: LINEAR_CREATE, variables: { input } } };
}

// --- Answers ------------------------------------------------------------------------------

function asanaTask(raw, timeZone) {
  if (!raw || typeof raw !== 'object' || raw.completed === true) return undefined;
  if (typeof raw.gid !== 'string' || !ID.test(raw.gid)) return undefined;
  const base = { id: raw.gid, name: cleanText(raw.name), url: urlOf('asana', raw.permalink_url) };
  if (typeof raw.due_at === 'string') {
    const at = Date.parse(raw.due_at);
    if (Number.isFinite(at)) return { ...base, at, date: localParts(at, timeZone).date };
  }
  if (validDate(raw.due_on)) return { ...base, date: raw.due_on };
  return undefined;
}

function clickupTask(raw, timeZone) {
  if (!raw || typeof raw !== 'object') return undefined;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return undefined;
  const type = raw.status?.type;
  if (type === 'closed' || type === 'done') return undefined;
  const due = typeof raw.due_date === 'string' ? raw.due_date : String(raw.due_date ?? '');
  if (!/^\d{9,14}$/.test(due)) return undefined;
  const at = Number(due);
  const base = { id: raw.id, name: cleanText(raw.name), url: urlOf('clickup', raw.url) };
  const date = localParts(at, timeZone).date;
  // ClickUp answers no flag for a due without a time (`due_date_time` exists
  // only in the request of a creation): it keeps such a day at 04:00 in the
  // time zone of the user who set it (developer.clickup.com/docs/general-time).
  // So a due exactly at 04:00:00.000 of its day in the time zone of the
  // configuration is read as a day; anything else as an instant.
  const dayOnly = at === zonedToInstant(date, '04:00', timeZone);
  return dayOnly ? { ...base, date } : { ...base, at, date };
}

function linearTask(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return undefined;
  if (!validDate(raw.dueDate)) return undefined;
  const id = typeof raw.identifier === 'string' ? cleanText(raw.identifier, 20) : '';
  const title = cleanText(raw.title);
  return {
    id: raw.id,
    name: id ? cleanText(`${id} ${title}`) : title,
    url: urlOf('linear', raw.url),
    date: raw.dueDate,
  };
}

/** One page: `{ tasks, next }` (`next`: the cursor or page of the next one, or undefined). */
export function readPage(config, json, page = 0) {
  const tz = config.timeZone;
  if (config.provider === 'asana') {
    if (!Array.isArray(json?.data)) throw unreadable();
    const offset = json.next_page?.offset;
    return {
      tasks: json.data.map((t) => asanaTask(t, tz)).filter(Boolean),
      next: typeof offset === 'string' && CURSOR.test(offset) ? offset : undefined,
      more: json.next_page != null && !(typeof offset === 'string' && CURSOR.test(offset)),
    };
  }
  if (config.provider === 'clickup') {
    if (!Array.isArray(json?.tasks)) throw unreadable();
    const last = json.last_page === true || json.tasks.length < PAGE_SIZE;
    return {
      tasks: json.tasks.map((t) => clickupTask(t, tz)).filter(Boolean),
      next: last ? undefined : page + 1,
      more: false,
    };
  }
  const issues = json?.data?.issues;
  if (!Array.isArray(issues?.nodes)) throw unreadable();
  const end = issues.pageInfo?.endCursor;
  const hasNext = issues.pageInfo?.hasNextPage === true;
  const good = typeof end === 'string' && CURSOR.test(end);
  return {
    tasks: issues.nodes.map(linearTask).filter(Boolean),
    next: hasNext && good ? end : undefined,
    more: hasNext && !good,
  };
}

/** The task created, `{ id, url, name }`; an answer without it: may have been done. */
export function readCreated(config, json) {
  let raw;
  if (config.provider === 'asana') raw = json?.data && { ...json.data, id: json.data.gid };
  else if (config.provider === 'clickup') raw = json;
  else {
    const out = json?.data?.issueCreate;
    raw = out?.success === true ? out.issue : undefined;
    if (raw) raw = { ...raw, name: raw.identifier ? `${raw.identifier} ${raw.title}` : raw.title };
  }
  if (!raw || typeof raw.id !== 'string' || !ID.test(raw.id)) throw unreadable('maybe');
  const url = config.provider === 'asana' ? raw.permalink_url : raw.url;
  return { id: raw.id, url: urlOf(config.provider, url), name: cleanText(raw.name) };
}

/** The name of the account, or '' when it does not read. */
export function readAccount(config, json) {
  let name;
  if (config.provider === 'asana') name = json?.data?.name;
  else if (config.provider === 'clickup') name = json?.user?.username;
  else name = json?.data?.viewer?.name;
  if (config.provider === 'asana' && !json?.data) throw unreadable();
  if (config.provider === 'clickup' && !json?.user) throw unreadable();
  if (config.provider === 'linear' && !json?.data?.viewer) throw unreadable();
  return cleanText(name, 60);
}
