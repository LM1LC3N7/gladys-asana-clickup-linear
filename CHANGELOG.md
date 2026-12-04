# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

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

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr), as in the template's other modules.
