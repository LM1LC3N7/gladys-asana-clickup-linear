# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** (Node 22+, ESM, no build step, its
only runtime dependency `@gladysassistant/integration-sdk`): the tasks of ONE
target at Asana (project), ClickUp (list) or Linear (team), chosen in the
configuration. Two counters, two scene triggers, one scene action that creates
a task, one test button.

## Commands

```bash
npm install
npm test                         # node --test, virtual clock and scripted APIs
npm run lint && npm run format:check
node scripts/mutants.mjs         # mutation check of the guards (use memcap)
```

## Architecture

```
index.js            SDK wiring only (src/handlers.js)
src/app.js          queue, readings, events, creation, cap, pause, refusal, status
src/providers.js    every field name of the three APIs: requests and answers
src/http.js         the only network code: bounded answers, "no" / "maybe" outcomes
src/tasks.js        due today / overdue, the moments of the events (pure)
src/time.js         wall times in a time zone (pure)
src/config.js       the configuration, read strictly
src/store.js        /data (one JSON file, one write at a time)
```

## Rules

- External ids, manifest keys, scene and trigger keys are forever.
- Never log the token; /data holds no token, no task name, no id in clear.
- A creation that may have been done is never tried again; the cap counts it.
- Guards and pauses decide on the monotonic clock; the wall clock places the
  dues in the calendar and dates /data.
- Versions belong to the Release workflow; the User-Agent reads package.json.
- Every user-visible change adds a line under `## [Unreleased]`.
- Texts are bilingual (en, fr): manifest, src/i18n.js, docs/en.md, docs/fr.md.
