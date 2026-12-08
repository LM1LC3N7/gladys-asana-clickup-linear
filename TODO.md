# TODO

## Before announcing

- [ ] Test with real Asana, ClickUp and Linear accounts: the counters, both
      triggers (a task with a time, a day-only task), a creation with and
      without a due date, a 401 with a revoked token, a target without access.
- [ ] ClickUp: check on a real list that a day-only due comes back at 04:00
      local of the user who set it (developer.clickup.com/docs/general-time;
      Get Tasks has no `due_date_time`: see Decisions).
- [ ] Linear: check the scalar name `TimelessDate` and the `issues` filter on
      the live schema (introspection needs a key).
- [ ] Test on a real Gladys 5.1+: install, status, the device, the triggers and
      the scene action outputs, a switch of provider.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store
      (after the first release: the store validator needs the GHCR image).
- [ ] Store field left out of the manifest: `keywords` (tasks, to-do, Asana,
      ClickUp, Linear, project, due, overdue).

## Decisions

- 2026-12-08 — Logo: not found; three services in one module, so no single logo goes on the cover; trademark notice for the three owners added (not checked against their sites)
- Version 0.1.0 set by hand (package.json, lock, manifest, `docker_image`)
  when leaving the template; the User-Agent reads package.json.
- One module, three providers (lot 28 proposal, question 2): `provider` select
  (Asana by default), one at a time; only the token and target of the provider
  chosen are read (`normalizeConfig`).
- Built on gladys-plivo-telnyx (approved, same author) for the queue, /data,
  cap, pause, refusal fingerprints, spare budget and "may have been done"; on
  gladys-todoist for the calendar code (`src/time.js`).
- One target for everything (read and create): the scene cannot name another
  project, list or team. Asana: the project gid; ClickUp: the list id; Linear:
  the team id (UUID). Each target is its own device (`<provider>-<target>`).
- Readings: Asana lists the incomplete tasks of the project
  (`completed_since=now`, 100 a page) and the module keeps those with a due;
  ClickUp asks `due_date_lt` the end of today, open tasks, subtasks; Linear
  asks `dueDate <= today`, state not completed nor canceled. 10 pages at most
  (1000 tasks): beyond, "too many", nothing published.
- Pace: 5 minutes by default (2 to 60), far under the published limits (Asana
  150/min free, ClickUp 100/min, Linear 2,500/h). The time of the attempt is
  saved in /data before the request; a restart waits for the rest of the
  interval; an unreadable /data waits a whole interval.
- Days: in the time zone of the configuration (IANA, Europe/Paris by
  default); Gladys gives none to integrations. ClickUp keeps an instant and
  answers no flag (`due_date_time` exists only in a creation): it keeps a day
  without a time at 04:00 in its user's time zone, so a due exactly at 04:00
  in the time zone of the configuration is read as a day (a real 04:00 due is
  a day too; a day set from another time zone is an instant: in the docs). A
  creation with a day sends 04:00 local and `due_date_time: false`. Linear
  dues are days. A midnight that does not exist (Havana, Beirut) starts the
  day at the end of the gap.
- Overdue: a due time passed, or from the midnight after a day-only due. For a
  task with a time, "due" and "overdue" fire at the same moment.
- Events: fired once per task and due (salted 12-hex fingerprints in /data,
  1000 kept), published only after the save that keeps them succeeded (a
  failing or unreadable /data fires nothing); the first reading of a target
  with no record learns silently; a task new since the previous reading does
  not fire a moment that came before that reading (no scene loop on a task
  created after due_hour); a
  moment older than 2 hours is remembered, never fired; 20 per check at most;
  only from a reading at most two intervals old (2 h at most).
- Refusal: a 401 on the tasks or a creation is confirmed by the account route;
  its own 401 marks the token (two 8-bit fingerprints, labels a and b); a
  success there means "no access to the target" (doubled spacing up to 1 h,
  never a refusal). ClickUp answers 401 for a team not authorized. A 401 of
  the test button alone marks nothing. A new token is always tried (compared
  in memory during the run). A 401 the account does not confirm: "not read",
  spacing doubled (1 h at most); a 429 or 5xx of the account pauses as on any
  route. stop() cuts the reading in flight (never a creation) and no longer
  waits for a save that hangs.
- "May have been done": timeout, cut, 429 (lot 27 lesson), 5xx, any 4xx but
  400/401/403/404, an unreadable 2xx, a Linear `success: false` or an unknown
  GraphQL error code. Counted, never tried again. Linear GraphQL errors
  AUTHENTICATION_ERROR, FORBIDDEN, input errors: not done.
- 429: Retry-After, else ClickUp `X-RateLimit-Reset` (s) or Linear
  `X-RateLimit-Requests-Reset` (ms), bounded 60 s to 6 h, kept in /data.
- Test button: account only, 10 s between two; it never reads the tasks.
- Mutation check: `scripts/mutants.json`, run with `node scripts/mutants.mjs`.
- Checks on 2026-12-04: `gi ci` green (Node 24 and 22, Docker, store
  validator, Gladys core manifest validator), suite 20 times under
  `node:22-alpine` without a failure, 25 mutants all killed, `gi install`
  RUNNING in the sandbox, `npm audit --omit=dev` clean (ws 8.23.1).

## Next patch

- Review r2 minors (`_lots/lot28/reviews/asana-clickup-linear-r2.md`): m1, events learned during a write failure no longer fire while the process runs, even when /data comes back (a restart within 2 h fires them); m2, docs should tell to set the config time zone to the ClickUp account one (a day set from Auckland becomes the day before); m3, the scene anti-loop guard only works to the polling interval, bounded by the cap.
