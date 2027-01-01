# Contributing

Thanks for helping. Small, focused changes are the easiest to say yes to. For anything big, open an issue first so nobody builds the wrong thing.

## Start
You need Node 24 or newer.

```
npm install
npm run dev        # http://localhost:4748, reloads when you change something
```

Work in a throwaway copy, never in the data you use every day:

```
CRM_DATA_DIR=data-test CRM_PORT=4757 CRM_WEB_PORT=4758 npm run dev
```

A new copy starts in practice mode, so nothing is sent. "Look around with sample data" in the setup gives you people to work with.

## Before you open a pull request
```
npm run typecheck
npm run build
npm test
npm run check:private
npm run check:style
```

The same five run on every pull request. They need no accounts and no keys: `tests/` has stand-ins for Google, Twilio, Cloudflare and Supabase. No test may reach the internet.

Three test files and a script run the CRM in Cloudflare's own runtime on your computer. It is large, so it is not a part of this project. `npm install miniflare` in any other folder, then:

```
export CRM_MINIFLARE=/that/folder/node_modules/miniflare
npx vitest run tests/host-cloudflare-runtime.test.ts tests/host-cloudflare-move.test.ts tests/host-whole.test.ts
node host/cloudflare/tests/suite/run.mjs tests/contacts.test.ts     # any test of the server, inside the runtime
node host/cloudflare/tests/kill.mjs 50                              # ends it 50 times while it sends
```

Run them after a change to the database, to `host/` or to what the CRM does by itself.

## Where things are
Read `CLAUDE.md` first. It is short and holds the structure, the code rules and the design rules, for people and for AI alike. Then:

- `logo/logo.svg`: the logo, and the only place where it is drawn. Run `npm run logo` after changing it.
- `docs/api.md`: every route and who calls it.
- `docs/DECISIONS.md`: what was decided and why. Add a line when you decide something.
- `docs/SERVICES.md`: what we learned the hard way about Google, Twilio, Claude and the others.

## Rules that matter most
- The smallest change that does the job. No new dependency without a strong reason. If there is one, or a version changed, run `npm run notices`: people who get the app get the licence of everything in it.
- Match the style around your change.
- Something people will notice gets a line in `CHANGELOG.md`.
- A fixed bug comes with a test that failed before.
- Screens: try it at 1280 and 390 pixels wide, in light and dark. Put a screenshot in the pull request.
- Everything that leaves the CRM goes through `sendMessage`. What an agent may do is decided in `decide()`, not in its prompt.

## House style
`npm run check:style` compares your branch with `main` and looks only at what is new. Another branch to compare with goes at the end: `npm run check:style -- next-version`. On a pull request it marks the line.

It fails for:
- A new comment in the code. Let names and types say it. These may stay: a licence, what a tool needs to work (`/// <reference>`, `@vite-ignore`), and a link to an issue or a document outside that explains it.
- A check that was switched off, such as `@ts-ignore` or `eslint-disable`. Fix what it found.
- A pull request without one of its five headings, or with nothing under it. The template has them.

It gives a hint, and never fails, for long dashes and stock words in what you write, and for more than 1,000 changed lines.

## Adding a connection
One entry in `TOPICS` in `shared/connections.ts`, under what people want it for. The Connections page, the first-time setup, Home and the search show it from there. The types then point to the rest: its logo in `web/src/components/app/brand-logo.tsx`, what is inside its card in `web/src/features/settings/connections.tsx`, how it is doing and what "Test it" does in `server/services/connection-tests.ts`, and whether it is connected in `server/services/setup.ts`.

An AI company is the one exception: it is an entry in `shared/models.ts`, and the topic takes it from there. How to talk to it is in `server/ai/providers/`, its models and prices are in `server/ai/catalog.ts`.

`more: true` folds it away until somebody connects it, for the ones few people need. A topic only exists once something in it works.

## Changing the database
Everybody gets your change by themselves with the update: the database on their computer, their Supabase, and every other computer on it. Nobody runs SQL by hand. What you do:

1. Change `server/db/schema.ts` and run `npm run db:generate`. Records to convert? Add the SQL for it at the end of the new file in `server/db/migrations`. Too much for SQL? A line `SELECT in_code('name');` runs a function from `IN_CODE` in `server/db/update.ts` at that place, inside the same transaction. The rules below count for it too.
2. Run `npm test` once. It writes `tests/versions/<your migration>.json`. Commit that too.

That is all. `tests/updates.test.ts` and `tests/updates-between.test.ts`, which runs the other half of it, take a full database and a full Supabase of every earlier version through your change and compare every record. They also fail when a step is missing, and say which.

- The same migration runs on several computers and on a copy of what is in Supabase. It has to come out the same everywhere: no `random()`, no current time, no `rowid`. Work ids and times out from what is in the records.
- Renaming and dropping is fine. Never change a primary key, and never edit a migration that is already out: write another one.
- Another name for a table is `ALTER TABLE ... RENAME TO`. Then what a computer changed while it was away still goes up. Moving records over with `INSERT ... SELECT` and `DROP TABLE` loses exactly that.
- Records you make from others need a foreign key to them. Otherwise they come back from a computer that had not heard yet that the others were deleted.
- Changed `server/sync/setup.sql`? Raise `VERSION` in `server/sync/supabase.ts`, and connected projects get it by themselves.
- A table or column that should stay on the computer goes on the lists at the top of `server/sync/tables.ts`.
- A new table goes into `RULES` and `STAYS` in `server/db/eyes.ts`: who may see it, and with whom it is deleted. The tests fail until it does.

## Adding a route or an AI tool
A route needs a line in `LINES` in `server/lib/rights.ts`: who may use it. A POST that only reads gets the mark `look`. An AI tool needs its name in `TOOL_LINES` there. The tests fail until it has one, and then `tests/net.test.ts` walks it as a teammate who only sees their own, so give it something to ask with in `QUERIES`, `BODIES` or `ARGS`. How it all works is in `docs/api.md`, "Teams".

## Nothing private
Use made-up people everywhere, also in tests and screenshots: `name@example.com`, `(415) 555-0123`, keys with "example" in them. `npm run check:private` looks for real-looking addresses, numbers, keys and folder names, and for your own name.

It cannot look into pictures or into old commits. Check those yourself.
