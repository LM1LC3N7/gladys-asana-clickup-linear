// -----------------------------------------------------------------------------
// The tasks read, judged against a wall instant and the time zone of the
// configuration. Pure.
//
//   - overdue: a task with a time, past that time; a task with a day only,
//     past that day (from the next midnight);
//   - due today: due today and not overdue.
// The scene events, each with its moment:
//   - task_due: the due time, or `due_hour` of the due day for a day only;
//   - task_overdue: the due time, or the midnight after the due day.
// -----------------------------------------------------------------------------

import { MAX_EVENT_AGE, SCENE_TRIGGERS } from './constants.js';
import { localParts, nextDate, zonedToInstant } from './time.js';

const pad = (n) => String(n).padStart(2, '0');

/** The moment a task becomes overdue (ms). */
export function overdueAt(task, timeZone) {
  return task.at ?? zonedToInstant(nextDate(task.date), '00:00', timeZone);
}

/** The moment "task due" fires (ms). */
export function dueAt(task, timeZone, dueHour) {
  return task.at ?? zonedToInstant(task.date, `${pad(dueHour)}:00`, timeZone);
}

/** `{ dueToday, overdue }`: the counts of the two sensors. */
export function classify(tasks, wall, timeZone) {
  const today = localParts(wall, timeZone).date;
  let dueToday = 0;
  let overdue = 0;
  for (const task of tasks) {
    if (overdueAt(task, timeZone) <= wall) overdue += 1;
    else if (task.date === today) dueToday += 1;
  }
  return { dueToday, overdue };
}

/** The due as people read it: "2026-12-04" or "2026-12-04 18:30" (time zone of the configuration). */
export function dueText(task, timeZone) {
  if (task.at === undefined) return task.date;
  const { date, time } = localParts(task.at, timeZone);
  return `${date} ${time}`;
}

/**
 * The events whose moment is reached at `wall`: `[{ key, trigger, at, task }]`,
 * oldest first. `fresh`: false for those older than 2 hours, and for those
 * of a task new since the previous reading (`since`, its wall time) whose
 * moment came before it (never fired, only remembered).
 */
export function reachedEvents(tasks, wall, { timeZone, dueHour }) {
  const out = [];
  for (const task of tasks) {
    const stamp = task.at ?? task.date;
    // A task first seen by a later reading, whose moment had passed by the
    // reading before (it was not there then): learnt, never fired.
    const late = (at) => task.since !== undefined && at <= task.since;
    for (const [trigger, at] of [
      [SCENE_TRIGGERS.DUE, dueAt(task, timeZone, dueHour)],
      [SCENE_TRIGGERS.OVERDUE, overdueAt(task, timeZone)],
    ]) {
      if (at > wall) continue;
      out.push({
        key: `${trigger}|${task.id}|${stamp}`,
        trigger,
        at,
        fresh: wall - at <= MAX_EVENT_AGE && !late(at),
        task,
      });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** The data of a scene event (flat, primitives only). */
export function eventData(task, { timeZone, provider }) {
  return {
    name: task.name,
    due: dueText(task, timeZone),
    all_day: task.at === undefined,
    url: task.url,
    provider,
  };
}
