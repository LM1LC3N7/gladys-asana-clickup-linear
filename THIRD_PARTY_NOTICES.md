# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`). Its
code is its own: no third-party code is copied or ported.

## Asana API, ClickUp API v2 and Linear GraphQL API

At run time the integration calls ONE of three services, the one chosen in the
configuration, with the personal token of the user's own account there:

- Asana: `https://app.asana.com/api/1.0/tasks` (read the tasks of a project,
  create one) and `https://app.asana.com/api/1.0/users/me` (the account);
- ClickUp: `https://api.clickup.com/api/v2/list/{list_id}/task` (read, create)
  and `https://api.clickup.com/api/v2/user` (the account);
- Linear: `https://api.linear.app/graphql` (`issues`, `issueCreate`, `viewer`).

The request and answer formats and the rate limits come from the public
documentation (`https://developers.asana.com/reference`,
`https://developer.clickup.com/reference`, `https://linear.app/developers`,
read on 2026-12-04); no SDK nor code of any of them is used, copied or
shipped. Using the APIs is subject to the terms of the user's accounts.
"Asana", "ClickUp" and "Linear" are names of their owners, used here only to
say which service is called.

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), the Gladys SDK.

Asana, ClickUp and Linear and their logos are trademarks of Asana, Inc., Mango Technologies, Inc. (ClickUp) and Linear Orbit, Inc. respectively. This integration is unofficial and is not affiliated with, endorsed or sponsored by Asana, Inc., Mango Technologies, Inc. or Linear Orbit, Inc.
