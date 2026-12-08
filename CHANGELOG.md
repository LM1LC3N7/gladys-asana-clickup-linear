# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-08

### Changed

- Trademark notice of Asana, ClickUp and Linear in the README, the docs and THIRD_PARTY_NOTICES

## [0.1.1] - 2026-12-04

### Added

- One provider chosen in the configuration (Asana, ClickUp or Linear), with a
  personal token and one target (an Asana project, a ClickUp list, a Linear
  team); only the fields of the provider chosen are read.
- A device with two counters, tasks due today and tasks overdue, read every
  `poll_minutes` (5 by default, 2 to 60), a restart included.
- The scene triggers "Task due" and "Task overdue", once per task and due, with
  the variables `name`, `due`, `all_day`, `url` and `provider`.
- The scene action "Create a task" in the configured target, with a cap per
  rolling 24 hours (`max_tasks_per_day`, 10 by default); outputs `id`, `url`,
  `name`.
- The button "Test the account".

### Fixed

- ClickUp: a due without a time is recognised as ClickUp keeps it (04:00 in
  the time zone, Get Tasks has no `due_date_time`): it is no longer counted
  overdue all day, nor fires its triggers at 04:00.
- A scene trigger fires only once `/data` kept it: a failing `/data` fires
  nothing, and a restart never fires it twice.
- A day-only task created after the hour of "Task due" (by a scene) no longer
  fires "Task due" at once.
- A creation refused after its save is taken out of `/data` again.
- A 401 the account does not confirm spaces the readings (doubled); a 429 or
  5xx of the account pauses.
- `stop()` cuts the reading in flight and no longer waits for a save that
  hangs.
- A midnight that does not exist (Havana, Beirut) starts the day at the end of
  the gap.
- Docs and status: the spare budget is in memory, given back at each restart;
  Asana's limit of 1000 counts every open task.

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr), as in the template's other modules.

[Unreleased]: https://github.com/LM1LC3N7/gladys-asana-clickup-linear/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-asana-clickup-linear/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-asana-clickup-linear/releases/tag/v0.1.1
