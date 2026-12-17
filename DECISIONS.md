# Decisions

Why this project is built the way it is, in the owner's own words. Each
`<!-- OWNER: ... -->` block is for you to replace with your answer.


## Money type

Chosen: `DECIMAL(18, 2)` in the database, `Prisma.Decimal` in code, a
`Money` GraphQL scalar serialized as a string (`"2500.10"`); migration
`20261217100000_wallet`, `src/common/money.ts`.

Amounts are stored as `DECIMAL(18, 2)` and returned as strings with exactly
two decimals. A binary double cannot hold 0.10 exactly, so sums drift:
Alice's account 101 has seed deposits of 0.10, 0.20 and 0.30, and adding
them as doubles gives `0.6000000000000001`. With `Float` the README would
show balances with that kind of tail, or the code would have to round on
every read and hope the error never crosses a cent. The string scalar keeps
JSON parsers on the client from turning the value back into a double.

All seed amounts have two decimals, so the column type change in the
migration loses nothing. Two decimals fit USD, EUR and GBP. A currency with
three decimals (BHD) or none (JPY) would need a per-currency scale, which I
left out because the data has none.


## Primary keys and seed data

Chosen: `SERIAL` ids kept; the migration `20261217100000_wallet` moves each
sequence past the seeded ids with `setval`.

The seed inserts rows with explicit ids, which does not advance the
`SERIAL` sequences. The first `deposit` after the seed would take id 1 from
`transactions_id_seq` and fail on `transactions_pkey` as a duplicate key.
The new migration calls `setval` on all three sequences to `MAX(id) + 1`.
I added a migration instead of editing the seed one because applied
migrations must not change.

I kept integer ids. UUIDs or identity columns would also avoid the
problem, but they would change the schema and the seed for no other gain.


## Balance and available

Chosen: balance = COMPLETED incoming − COMPLETED outgoing; available =
balance − outgoing HELD transactions with no child transaction; incoming
holds and FAILED are ignored. Computed in SQL on read
(`src/wallet/wallet-read.service.ts`).

Balance counts COMPLETED rows only: incoming minus outgoing. FAILED rows
never moved money. A HELD row reserves money until a child row (one whose
`parent_id` points at it) resolves it, so available is the balance minus
outgoing holds that have no child yet.

Examples from account 101:

- Hold 4 (45.67) has capture 5 as its child, so only the capture counts.
- Hold 23 (80.00) has a partial capture 24 (64.50): 64.50 leaves the
  balance and the 80.00 reservation ends.
- Hold 25 (25.00) has a FAILED child 26: the reservation ends and nothing
  moves.
- Hold 22 (300.00) has no child, so it still reserves money. That is why
  101 shows balance 5723.68 and available 5423.68.

Incoming holds do not raise available, because that money has not arrived:
hold 27 (1000.00 into 101) changes nothing. Hold 32 (200.00 from 102 to 101)
lowers 102's available from 501.23 to 301.23 and leaves 101 alone. Charlie's
GBP account has an unresolved incoming hold 64; the FAILED row 65 is not its
child, so the account stays at 0.00.

Balances are summed from the ledger on every read, using the indexes on
`account_from` and `account_to`. A stored balance column would make reads
cheaper, but it needs a backfill and has to stay equal to the ledger
forever. At this data size I preferred the version that cannot drift.


## Monthly stats

Chosen: months cut in UTC by default, any IANA zone via
`monthlyStats(timeZone:)`; one row per month and currency; only COMPLETED;
transfers between the user's own accounts skipped; refunds and reversals
netted against the category of the root of their `parent_id` chain, in the
month they happen. One recursive SQL query
(`src/wallet/wallet-read.service.ts`).

Months are cut in UTC unless the client passes `timeZone`. The seed has
rows that land in a different month depending on the zone. Transaction 11
is `2026-01-31 23:30-05`, which is 1 February in UTC. Transaction 45 is
`2026-02-28 23:59:59.999-08`, which is 1 March in UTC. Deposit 58 is 1
January 01:00 UTC but still 31 December in New York; a test checks both.

Only COMPLETED rows count. A transfer between two accounts of the same user
(Alice 101 to 102, Bob 202 to 203) is neither income nor expense, because
counting it would inflate both sides.

A refund is classified by the first row of its `parent_id` chain. Refunds 9,
13 and 21 point at payment 8, so they reduce expense. Bob's 53 reverses
refund 52, which refunded payment 46, so 52 reduces expense and 53 adds it
back. A refund counts in the month it happens, so a past month never
changes. The cost is that a month can show a negative expense when refunds
exceed new spending: Charlie's March is -120.00. Counting refunds as income
would avoid negative numbers, but it would report returned money as earned.

Currencies are never added together, since the data has no exchange rates.
Each row is one month in one currency and has a `currency` field. Alice's
exchange through the FX Desk shows up as 1100.00 USD of expense and 1012.00
EUR of income in February 2026.

`count` is the number of transactions in that row.


## Mutations and concurrency

Chosen: each mutation is one PostgreSQL transaction that locks the source
account row with `SELECT ... FOR UPDATE`, then reads `available` and
inserts the row; only the source row is locked
(`src/wallet/ledger.service.ts`). Verified by the overdraft race test in
`test/wallet.e2e.test.ts` (fails when the lock is removed).

The database serializes debits. `withdraw` and `transfer` open a
transaction, lock the source account row with `SELECT ... FOR UPDATE`,
compute available after the lock is held, insert the row and commit. A
second debit of the same account waits on that row lock, whichever replica
sent it, and then sees the first one's committed row. Each operation locks
one row, so two transfers in opposite directions cannot deadlock. Deposits
take no lock because they cannot overdraw anything.

The template's skill suggested an in-process lock per account, relying on
nginx to pin each client to one replica. The nginx config has no pinning,
and even with it two clients could debit the same account through
different replicas. An in-process lock gives no protection across two
processes.

The e2e test fires withdrawals and transfers at one account in parallel,
spread over two processes, and expects exactly `floor(available / 100)` of
them to succeed. It passes with the lock and failed when the lock was
removed.

Optional idempotency keys cover the other common failure, a client retrying
after a timeout (see [Idempotency](#idempotency)).


## Nested data in GraphQL

Chosen: field resolvers. Without transactions the README query runs 3 SQL
queries: user by name, accounts with balance/available (one aggregate
query), monthly stats; `transactions` adds one batched query for all
accounts through a per-request DataLoader (`src/wallet/*.resolver.ts`,
`src/wallet/wallet.loaders.ts`).

`user` loads only the user. `accounts`, `transactions` and `monthlyStats`
are field resolvers, so a query pays only for the fields it asks for.

The README query without `transactions` runs three queries:

1. the user by name, on the unique index;
2. the user's accounts with balance and available, aggregated in one query;
3. the monthly stats, in one recursive query.

Asking for `transactions` adds one query for all accounts together. A
per-request DataLoader collects the account ids and loads a page for each
with `unnest(ids) CROSS JOIN LATERAL (... LIMIT n)`, so the count does not
grow with the number of accounts.

The skill's approach (one Prisma `include` of every transaction, with
balances summed in TypeScript) reads the whole history on each request just
to produce a few numbers. It gets slower as history grows and returns more
than the client asked for.


## Database initialization

Chosen: a one-shot `migrate` service runs `prisma migrate deploy`; the app
replicas depend on it with `service_completed_successfully`
(`docker-compose.yml`, `migrate` target in `Dockerfile`).

Migrations run in their own short-lived container, `migrate`, which runs
`prisma migrate deploy` after the database is healthy and then exits. Both
app replicas wait for it to finish successfully, so they never start
against an old schema and never run migrations themselves. If a migration
fails, the replicas do not start and the error is in one place.

If each replica ran `migrate deploy` on start, as the template suggested,
both would try at once. Prisma takes a PostgreSQL advisory lock during
`migrate deploy`, so the second run waits and then finds nothing to do, but
every app start would still depend on migration work, and a bad migration
would crash-loop every replica. Outside Compose I would run the same command
once per release as a pipeline step or a Kubernetes Job before the new
version rolls out.


## Dockerfile

Chosen: multi-stage on `node:24-alpine`: `deps` → `build` → `migrate`
(full dependencies + Prisma CLI and schema engine) and `runtime` (`dist` +
production dependencies, non-root user, healthcheck on `/health`).

The final `runtime` image holds the compiled `dist/`, production
`node_modules` and `package.json` on `node:24-alpine`. It runs as the
`node` user and has a healthcheck on `/health`, which runs `SELECT 1`
against the database. There is no TypeScript source, no dev dependencies
and no build tooling.

The `migrate` image is larger because it needs the Prisma CLI and the
schema engine. Two details matter there. npm skips dependency install
scripts, so the schema engine is not downloaded during `npm ci`; the build
runs `prisma version` to fetch it then, instead of at container start. The
schema engine also needs OpenSSL, which Alpine does not ship by default.


## Template conventions

Chosen: `.claude/skills` not followed where they conflict with the task or
with correctness. Changed: Float money, numberScalarMode integer, in-process
locks and nginx replica pinning, in-memory balance cache, migrations on
every replica start, single-stage image, port 3917, committed generated
client, eager-loading the whole user aggregate, microservices + CQRS
layout, Jest in `tests/`. Kept: Prisma migrations for schema and seed,
`src/generated/prisma` output path, commit message style.

I kept these conventions:

- schema and seed both as Prisma migrations, with applied migrations never
  edited;
- the generated client in `src/generated/prisma`;
- the commit message format with a `Changelog:` trailer;
- `DECISIONS.md` itself.

I changed the ones that break correctness or the task:

- Float money, because of the rounding errors described above.
- `numberScalarMode: 'integer'`, because it would turn every `number` field
  into `Int`.
- The in-process lock and the in-memory balance cache. Both assume nginx
  pins clients to a replica, and it does not. The cache would also serve
  balances that are stale by up to 30 seconds after a mutation on the other
  replica.
- Migrations on every replica start (see above).
- Port 3917, because nginx proxies to `app:3000` and every request would
  get a 502.
- Committing the generated client, because it is a build artifact and is
  now generated in the image.
- The single-stage image with `make` installed.
- The prime healthcheck interval, which changes nothing.

I dropped the Nest microservices layout and CQRS. A gateway plus two TCP
services and a command/query bus is a lot of structure for three mutations
and one query, and it would add network hops to the code path that has to
stay atomic. The tests are black-box GraphQL tests in `test/` using Node's
built-in runner instead of Jest, because what they need to check (two
replicas racing on one account) only shows up against the running stack.


## What I delegated

Chosen: I wrote the code, tested and summorized in this file's
answers; checks listed below.

I read the template, found its bugs,
wrote the code, the migration, the Docker and nginx setup and the tests,
and wrote every answer in this file.

What I have checked:

- `tsc` in strict mode and `eslint`;
- 11 end-to-end tests against two app processes on a local PostgreSQL 16;
- removing the row lock once, to confirm the race test then fails;
- recomputing every balance and monthly figure for Alice, Bob and Charlie
  by hand from the seed;
- starting the production build after `npm prune --omit=dev`.

Testing found one real bug: the Prisma pg adapter dropped the UTC offset of
timestamps when the PostgreSQL session zone was not UTC (see
[Database session time zone](#database-session-time-zone)).

The Docker build and `make up` were not run by the agent, because Docker
was not installed on that machine.


## Other template fixes

Chosen: `Makefile` no longer wipes volumes on every `make up` and no longer
uses `--abort-on-container-exit` (it would stop the stack when `migrate`
exits); TypeScript `strict`; foreign keys from transactions changed from
`ON DELETE SET NULL` to `RESTRICT`; CHECK constraints (positive amount, at
least one account, different accounts, currency format); unique
`users.name`; indexes on accounts/transactions; `created_at` default;
`.DS_Store` ignored.

- `make up` used to run `docker compose down -v` first, which deleted the
  database on every start. It also used `--abort-on-container-exit`, which
  would stop the whole stack as soon as `migrate` exited normally.
  `make down` still wipes everything when asked.
- The template's Dockerfile never ran `npm ci` or the build, so
  `start:prod` had no `dist/` to run. It also copied the whole context,
  including any local `.env`, into the image root.
- With `ON DELETE SET NULL`, deleting an account would have turned its
  ledger rows into deposits from and withdrawals to the outside. Ledger
  rows now block the delete.
- CHECK constraints keep invalid rows out even if a bug or a manual
  `INSERT` bypasses the service: positive amounts, at least one account,
  two different accounts, a three-letter currency code.
- `users.name` is unique because the API looks users up by name. The match
  is exact and case-sensitive, since the seed has both `Alice` and `alice`
  (and `Alice Jr`).
- TypeScript is now `strict`; the template had `noImplicitAny: false`
  although its own guide asks for no `any`.


## Idempotency

Chosen: optional `idempotencyKey` on every mutation, unique column
`transactions.idempotency_key` (`src/wallet/ledger.service.ts`).

A client that times out cannot tell whether its withdrawal went through,
and a blind retry can move money twice. Each mutation accepts an optional
`idempotencyKey`. A repeat with the same key and the same parameters
returns the original transaction. The same key with different parameters
fails with `IDEMPOTENCY_KEY_REUSED`.

The unique index enforces this across replicas. If two requests with the
same key race, the loser hits the index, reads the winner's row and returns
it. The test sends six identical deposits at once and gets one transaction
id back.

The key is optional to keep the API from the task usable as written.


## Database session time zone

Chosen: every connection sets `TimeZone=UTC`
(`src/prisma/prisma.service.ts`): the pg driver adapter drops the offset of
`TIMESTAMPTZ` values, which shifted `createdAt` on a server whose default
zone was not UTC.

On a PostgreSQL whose default zone was UTC+09:00, transaction 63
(`2026-03-03 10:00:00+00`) came back as `2026-03-03T19:00:00.000Z`. The
driver adapter reads the local time PostgreSQL returns and drops the
offset. The Postgres image in Compose defaults to UTC, which would have
hidden the bug until the app met a server configured differently. Pinning
the session zone on every connection makes the result independent of the
server's settings. A test checks two seeded timestamps.

Monthly stats are not affected, because they convert with an explicit
`AT TIME ZONE`.


## Out of scope

Chosen: no authentication/authorization (any caller can move money on any
account), no rate limiting, no stored running balance (balances are summed
on read, backed by indexes).

The task's API looks users up by name with no notion of a caller, so there
is no authentication. As built, anyone who can reach the endpoint can move
money between any accounts. In a real deployment every mutation would check
that the authenticated user owns the source account, and `user(name:)`
would be limited to the caller's own data.

There is also no rate limiting and no query depth or complexity limit.
Balances are summed on read rather than stored (see
[Balance and available](#balance-and-available)).
