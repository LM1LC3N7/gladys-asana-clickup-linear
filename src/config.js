// -----------------------------------------------------------------------------
// The configuration typed in Gladys, read strictly. One provider is active
// (Asana, ClickUp or Linear) and only ITS token and target are read: the
// fields of the others are ignored, whatever they hold. An option out of its
// bounds is brought back inside them; an empty or unreadable one takes its
// default. What is wrong is said by a code (`issues`), never by echoing the
// value.
// -----------------------------------------------------------------------------

import { BOUNDS, CONFIG, DEFAULTS, PROVIDER_KEYS } from './constants.js';
import { validTimeZone } from './time.js';

/** A strict integer option: '' or text = the default; a decimal refused; bounded. */
export function integerOption(raw, key) {
  const [min, max] = BOUNDS[key];
  let n;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && /^\s*-?\d+\s*$/.test(raw)) n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULTS[key];
  return Math.min(max, Math.max(min, n));
}

/** A token: printable ASCII, 8 to 300, never CR, LF, a control or a space. */
export const validToken = (token) =>
  typeof token === 'string' && /^[\x21-\x7e]{8,300}$/.test(token);

/**
 * The target where the tasks are read and created, per provider:
 *   - Asana: the gid of a project, digits;
 *   - ClickUp: the id of a list, digits (it goes into the URL path);
 *   - Linear: the id of a team, a UUID.
 */
export const TARGET_RULES = {
  asana: /^\d{1,30}$/,
  clickup: /^\d{1,30}$/,
  linear: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
};

const FIELDS = {
  asana: { token: CONFIG.ASANA_TOKEN, target: CONFIG.ASANA_PROJECT },
  clickup: { token: CONFIG.CLICKUP_TOKEN, target: CONFIG.CLICKUP_LIST },
  linear: { token: CONFIG.LINEAR_KEY, target: CONFIG.LINEAR_TEAM },
};

const text = (raw) => (typeof raw === 'string' ? raw.trim() : '');

export function normalizeConfig(raw = {}) {
  const issues = [];
  const rawProvider = raw[CONFIG.PROVIDER];
  let provider = DEFAULTS[CONFIG.PROVIDER];
  if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
    if (PROVIDER_KEYS.includes(rawProvider)) provider = rawProvider;
    else issues.push('bad_provider');
  }

  // Only the fields of the provider chosen are read. A pasted "Bearer " is dropped.
  const fields = FIELDS[provider];
  const token = text(raw[fields.token]).replace(/^Bearer\s+/i, '');
  if (!token) issues.push('no_token');
  else if (!validToken(token)) issues.push('bad_token');
  const target = text(raw[fields.target]).toLowerCase();
  if (!target) issues.push('no_target');
  else if (!TARGET_RULES[provider].test(target)) issues.push('bad_target');

  const rawZone = text(raw[CONFIG.TIME_ZONE]);
  let timeZone = DEFAULTS[CONFIG.TIME_ZONE];
  if (rawZone) {
    if (rawZone.length <= 64 && validTimeZone(rawZone) === rawZone) timeZone = rawZone;
    else issues.push('bad_time_zone');
  }

  const bad = (code) => issues.includes(code);
  return {
    provider,
    token: bad('bad_token') ? '' : token,
    target: bad('bad_target') ? '' : target,
    timeZone,
    dueHour: integerOption(raw[CONFIG.DUE_HOUR], CONFIG.DUE_HOUR),
    pollMinutes: integerOption(raw[CONFIG.POLL_MINUTES], CONFIG.POLL_MINUTES),
    maxPerDay: integerOption(raw[CONFIG.MAX_PER_DAY], CONFIG.MAX_PER_DAY),
    issues,
  };
}

/** The credentials as one value (for the refusal mark and change detection): provider included. */
export const credentialsOf = (config) => `${config.provider}\n${config.token}`;

/** What the readings depend on: a change of it starts a new baseline of the events. */
export const sourceOf = (config) => `${config.provider}\n${config.target}`;
