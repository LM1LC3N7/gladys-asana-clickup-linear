# Asana, ClickUp or Linear tasks

**Unofficial** connector, not affiliated with Asana, ClickUp nor Linear. Never tested with a real
account yet: it follows the public documentation of the three APIs.

## What it does

You choose ONE provider and ONE target in it: an Asana project, a ClickUp list or a Linear team.

- **A device "<Provider> tasks"** with two counters: the open tasks due today, and the open tasks
  overdue. Click "Scan" in the integration page, then add the device. The tasks are read every
  5 minutes by default (2 to 60), a restart included.
- **Scene trigger "Task due"**: an open task reached its due time. A task due on a day without a time
  fires at the hour set in the configuration (9 by default).
- **Scene trigger "Task overdue"**: an open task is past its due time, or past its due day (from the
  following midnight). For a task with a time, both triggers fire at that time.
- Each trigger fires once per task and due, a restart included: an event is written to `/data`
  before it fires, so while `/data` cannot be written or read, no trigger fires. Variables: `name`,
  `due`, `all_day`, `url`, `provider`. After an installation or a change of target, the first
  reading only learns the tasks (nothing fires); an event older than 2 hours (the integration was
  stopped) does not fire. A task that appears after its own moment (for example a task due today,
  created by a scene after the hour of "Task due") does not fire that moment: only the later ones.
- **ClickUp**: its API gives no flag for a due without a time; ClickUp keeps such a day at 04:00 in
  the time zone of the user who set it. A ClickUp due exactly at 04:00 in the time zone of the
  configuration is therefore read as a day without a time, and any other as a time: a real 04:00
  due counts as a day, and a day set by a user in another time zone counts as a time.
- **Scene action "Create a task"**: a name (500 characters at most), notes (optional, 5000 at most),
  a due date (optional: `YYYY-MM-DD`, or a number of days from today, 0 to 365). The task goes to the
  target of the configuration and nowhere else. Outputs: `id`, `url`, `name`.
- **Button "Test the account"**: one request to the account behind the token, and the counters of the
  last reading. It does not read the tasks.

## Configuration

1. **Provider**: Asana, ClickUp or Linear. Only its fields are read.
2. **Token**: Asana, My apps > Personal access tokens; ClickUp, Settings > Apps > API Token; Linear,
   Settings > Security & access > Personal API keys. Kept by Gladys in its database, never shown
   again, sent only to the provider chosen (`app.asana.com`, `api.clickup.com` or `api.linear.app`).
3. **Target**: Asana, the digits after `/project/` in the address of the project; ClickUp, the
   digits after `/li/` in the address of the list; Linear, the UUID of the team (Ctrl+K, "Copy model
   UUID" on the team page).
4. **Time zone** (IANA name, `Europe/Paris` by default): the days of the dues are read in it.
5. **Hour of "task due"** for a day without a time, **reading interval**, **tasks created per
   24 hours at most** (10 by default, 1 to 100).

## Limits and safety

- **Cap**: the tasks created over a rolling 24 hours, kept in `/data` across a restart. While `/data`
  cannot be read or written, 2 tasks per 24 hours at most, counted in memory only: each restart gives
  them back.
- **No second try**: a creation without a clear answer (timeout, cut connection, 429, 5xx, an
  unexpected answer) may have been done: it counts, and it is not tried again, so that it never
  makes two tasks. Check the target.
- **One request at a time**; after a 429 the integration waits what the provider asks (60 s to 6 h),
  after a 5xx 60 s, doubled on repeat.
- **Refused token**: a 401 on the tasks confirmed by a 401 of the account stops every reading and
  creation with that token, a restart included, until you type another one or "Test the account"
  accepts it. A 401 on the tasks while the account answers means "no access to the target": the
  readings go on, spaced (up to one hour).
- More than 1000 tasks listed in the target (Asana: all its open tasks, with a due or not; ClickUp
  and Linear: the open tasks due up to today): the counters are not published.
- The token is not written in the logs, the status nor `/data`.

## Rate limits

Asana: 150 requests per minute (free domain); ClickUp: 100 per minute per token; Linear: 2,500 per
hour. One reading is one request per 100 tasks, every 5 minutes by default.

Asana, ClickUp and Linear and their logos are trademarks of Asana, Inc., Mango Technologies, Inc. (ClickUp) and Linear Orbit, Inc. respectively. This integration is unofficial and is not affiliated with, endorsed or sponsored by Asana, Inc., Mango Technologies, Inc. or Linear Orbit, Inc.
