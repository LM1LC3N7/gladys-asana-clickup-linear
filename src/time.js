// -----------------------------------------------------------------------------
// Wall times in a time zone, without a library. Pure. Taken from gladys-todoist
// (same author).
//
// A date-only due ("2026-10-14") is a day of the time zone of the
// configuration, never of the container, which runs in UTC.
// -----------------------------------------------------------------------------
const formatters = new Map();

function formatter(timeZone) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, format);
  }
  return format;
}

/** The IANA zone when the runtime knows it, else UTC. */
export function validTimeZone(timeZone) {
  if (typeof timeZone !== 'string' || !timeZone) {
    return 'UTC';
  }
  try {
    formatter(timeZone);
    return timeZone;
  } catch {
    return 'UTC';
  }
}

function wallParts(instant, timeZone) {
  const parts = {};
  for (const { type, value } of formatter(timeZone).formatToParts(new Date(instant))) {
    parts[type] = value;
  }
  return parts;
}

/** The offset of the zone at an instant, in ms (Paris in October: +2 h). */
function offsetAt(instant, timeZone) {
  const p = wallParts(instant, timeZone);
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return wall - (instant - (((instant % 1000) + 1000) % 1000));
}

/** "2026-10-14" + "19:00" in Europe/Paris -> the instant (ms). */
export function zonedToInstant(date, time, timeZone) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = String(time ?? '00:00')
    .split(':')
    .map(Number);
  const wall = Date.UTC(y, m - 1, d, h || 0, min || 0);
  // Two passes: the offset at the guessed instant, then at the corrected one
  // (a DST change between them moves the answer by an hour).
  const guess = wall - offsetAt(wall, timeZone);
  const instant = wall - offsetAt(guess, timeZone);
  if (instant + offsetAt(instant, timeZone) === wall) return instant;
  // A wall time that does not exist (inside a spring-forward gap: midnight
  // in Havana or Beirut): the first instant after the gap, never one before.
  const sides = [guess - 6 * 3_600_000, guess + 6 * 3_600_000].map(
    (at) => wall - offsetAt(at, timeZone),
  );
  let lo = Math.min(...sides);
  let hi = Math.max(...sides);
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2000) * 1000;
    if (mid + offsetAt(mid, timeZone) >= wall) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** An instant as the wall date and time of a zone: { date: '2026-10-14', time: '19:00' }. */
export function localParts(instant, timeZone) {
  const p = wallParts(instant, timeZone);
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** The date of the day after `date` ("2026-10-31" -> "2026-11-01"). */
export function nextDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** The date `days` after `date` ("2026-10-31" + 1 -> "2026-11-01"). */
export function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** A real calendar date "YYYY-MM-DD" (2026-02-30 refused). */
export function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
