# Read-only SQL for agents on Supabase

An MCP server that runs as a Supabase Edge Function. An agent (Claude, Cursor, your own) connects to it and answers questions from your tables by writing SQL. It reads only the tables and columns you grant, it can't change anything, and it tells the agent when rows are hidden from it.

That last part matters on Supabase. A table with row-level security and no policy for the agent's role returns 0 rows and no error, so an agent will tell you that you have no customers:

```json
{"columns":["count"],"rows":[["0"]],"notes":["public.customers: Row-level security hides its rows from you, so an empty result doesn't mean there are none. Only a view or a function can show them."]}
```

[Supabase's own MCP server](https://supabase.com/docs/guides/ai-tools/mcp) connects your coding agent to the whole project. This one is for an agent that should see a few tables.

## Set it up

You need the [Supabase CLI](https://supabase.com/docs/guides/local-development) and a project.

1. Edit [`setup.sql`](setup.sql) for your tables, choose a password, and run it in the SQL editor.

2. Copy the **Session pooler** connection string from **Connect** in the dashboard. Replace the `postgres` before the dot with `agent_reader`, and put in the role's password.

3. Set the two secrets and deploy:

   ```bash
   git clone https://github.com/chainwright/supabase-readonly-mcp && cd supabase-readonly-mcp
   export MCP_API_KEY="$(openssl rand -hex 32)"
   supabase link --project-ref <project-ref>
   supabase secrets set MCP_API_KEY="$MCP_API_KEY" \
     AGENT_DB_URL="postgresql://agent_reader.<project-ref>:<password>@<pooler-host>:5432/postgres"
   supabase functions deploy readonly-sql --use-api
   ```

4. Add it to your agent. For Claude Code:

   ```bash
   claude mcp add --transport http my-database \
     https://<project-ref>.supabase.co/functions/v1/readonly-sql \
     --header "Authorization: Bearer $MCP_API_KEY"
   ```

The agent gets two tools, `list_tables` and `query`.

## What stops it

Postgres does. The function never judges a query by its text.

- **Its own login.** `agent_reader` belongs to no other role, so `reset role` leads nowhere. Before each call the function asks Postgres what the role can do, and refuses to run if it can write to a table, bypass row-level security, switch to a role with more access than its own, or open connections through the `http` or `dblink` extension.
- **A read-only transaction.** A `security definer` function that deletes rows fails here, even though the role may call it. So does `net.http_get`.
- **One `select`.** The query goes into `declare cursor`, which takes nothing else.
- **No partial answers.** More than 200 rows, 50,000 characters or 5 seconds is an error. An agent given part of a table will add it up and report the total.
- **Values as Postgres prints them.** JSON would round a long id inside `jsonb`, drop microseconds and turn `NaN` into `null`. Only booleans and small integers are converted, so `jsonb` arrives as a string.
- **A null comes with a note.** Models like to read an empty `shipped_at` as "not shipped yet". The note says the tool can't tell what the null means. If you know, say so in your agent's instructions.

### pg_net

With `pg_net` on (Database Webhooks need it), every role can read other callers' queued requests and responses, including `Authorization` headers, and the project owner [can't revoke that](https://github.com/supabase/pg_net/issues/320) yet. This server refuses any query that opened a table in `net`. It finds out from the locks Postgres holds for the transaction, so going through a view or a function doesn't help.

This protects queries that come through the server. Anyone holding the role's password can still connect directly and read `net`, so keep it in the function's secrets.

## Before you point it at production

- The agent can read everything the role can, and whoever runs the agent sees it.
- Everyone with the token shares one role. If each user should see their own rows, use [Supabase Auth with MCP](https://supabase.com/docs/guides/getting-started/byo-mcp) instead.
- A query can change session settings, and `auth.uid()` reads one (`request.jwt.claims`). A policy that relies on `auth.uid()` or `current_setting(...)` doesn't hold back the agent, so give its role policies that don't.
- A heavy query can hold a connection for 5 seconds.
- `security definer` functions and views owned by `postgres` skip row-level security. The role can call any function in a schema it can use, unless you revoke that.

## Tests

`test/remote.mjs` attacks a deployed function: writes, hidden columns, a second statement, reading `net` through a view, a function and an error message. Use a throwaway project, because `test/schema.sql` drops and creates tables.

Run `test/schema.sql` in the SQL editor of a project with `pg_net` enabled, deploy as above, then:

```bash
cd test && npm install
MCP_URL=https://<project-ref>.supabase.co/functions/v1/readonly-sql MCP_API_KEY=... \
OWNER_DB_URL="postgresql://postgres.<project-ref>:<password>@<pooler-host>:5432/postgres" \
npm test
```

All 37 checks passed on a hosted project on 1 January 2027 (Postgres 17.12, pg_net 0.20.4).

MIT license. Not affiliated with Supabase.
