# Asana, ClickUp or Linear tasks for Gladys Assistant

**Unofficial**, not affiliated with Asana, ClickUp nor Linear. Never tested with a real account yet:
the API formats come from their public documentation (read on 2026-12-04); the tests run against fake
servers built from it.

A Gladys Assistant external integration for the tasks of ONE target at
[Asana](https://asana.com/) (a project), [ClickUp](https://clickup.com/) (a list) or
[Linear](https://linear.app/) (a team), the provider chosen in the configuration (one at a time, only
its token and target read), with a personal token.

- One device with two counters: tasks due today, tasks overdue (read every 5 minutes by default,
  2 to 60, a restart included).
- Two scene triggers: "Task due" (its due time, or a set hour for a day without a time) and "Task
  overdue" (its due time passed, or the midnight after its due day), each once per task and due
  (written to `/data` before it fires: none while `/data` cannot be written).
- One scene action, "Create a task", in the configured target only, with a cap per rolling 24 hours
  (1 to 100, 10 by default) kept across a restart while `/data` reads and writes (otherwise 2 per
  24 hours at most, counted in memory: each restart gives them back); a creation without
  confirmation is not tried again.
- One button, "Test the account" (one request to the account, no reading).
- One request at a time; a pause after a 429 or a 5xx; a token refused (401 on the tasks, confirmed
  by a 401 of the account) is not used again until it changes or the button accepts it.

APIs: Asana `https://app.asana.com/api/1.0` (Bearer token,
[documentation](https://developers.asana.com/reference)); ClickUp `https://api.clickup.com/api/v2`
([documentation](https://developer.clickup.com/reference)); Linear `https://api.linear.app/graphql`
([documentation](https://linear.app/developers)).

Guides: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test                 # node --test, virtual clock and scripted APIs
npm run lint && npm run format:check
node scripts/mutants.mjs # mutation check of the guards (use memcap)
```

Requires Gladys 5.1.0 or later. Licence: Apache-2.0 (`LICENSE`); notices in
`THIRD_PARTY_NOTICES.md`.

Asana, ClickUp and Linear and their logos are trademarks of Asana, Inc., Mango Technologies, Inc. (ClickUp) and Linear Orbit, Inc. respectively. This integration is unofficial and is not affiliated with, endorsed or sponsored by Asana, Inc., Mango Technologies, Inc. or Linear Orbit, Inc.
