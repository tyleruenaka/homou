# Homou

Homou (homou.io, Greek for "together") is an open source CRM for one person or a team, running on their own computer. What it can do is modeled on GoHighLevel and Instantly; look and feel is our own and should be clearly better.

## Commands
- `npm start` runs the app on http://localhost:4747. It installs and builds what is missing first (`scripts/prepare.mjs`). `npm run dev` runs it with live reload on 4748.
- `npm run typecheck`, `npm test`, `npm run check:private`, `npm run check:style`. All of them have to pass, and CI runs them too.
- Env for a throwaway copy: `CRM_PORT`, `CRM_WEB_PORT`, `CRM_DATA_DIR`. Never point a test at `data/`, that is the real data.
- A new data folder gets `server/db/seed.ts` once and then opens with the opening (`web/src/features/opening/`), which asks the few questions of the setup. `web/src/pages/setup.tsx` has the same ones on a plain page, in case it cannot run. `POST /api/account/sample` fills it with made-up people.

## How it fits together
- `shared/` types, zod inputs, condition evaluator, field catalog, workflow catalog. Used by server and client.
- `server/services/*` holds all business logic. Routes, workflows and AI tools all call services. A service writes to the database, calls `logActivity`, `emit()`s a domain event and calls `changed(topics)`.
- `shared/connections.ts`: `TOPICS`, everything the CRM can be connected to. The Connections page, the setup, Home, the search and `shared/needs.ts` read it, so a new connection is one entry.
- `server/lib/bus.ts`: `emit`/`onEvent` (domain events), `changed` (live updates to open tabs), `runAs({ actor, runId, depth }, fn)` (who is doing this).
- `server/routes/*` are thin: validate with a `shared/inputs.ts` schema through `body(c, schema)`, call a service, return JSON. Errors are `AppError` with a plain-English message that is shown to the user as is.
- `web/src/pages/*` one default export per screen, lazy loaded in `app.tsx`. `web/src/features/*` pieces used by more than one screen. `web/src/components/app/*` shared building blocks. `web/src/components/ui/*` shadcn.
- Client data: TanStack Query. The first item of a query key is the topic the server names in `changed()`, so everything refreshes by itself. Shared hooks are in `web/src/lib/queries.ts`. Do not invalidate by hand unless the server cannot know. What is in the address is changed through `useSearchParams` from `@/hooks/use-search-params`. With the router's own, the second of two quick changes undoes the first.
- `cloud/` is the public page: one Cloudflare Worker for booking pages, forms, visits, opens, clicks and unsubscribing. `server/providers/cloud*.ts` puts it online and talks to it.
- A website is HTML with Tailwind classes and nothing else. The visual editor (`web/src/features/sites/editor/`), the code view and AI change the same text. The rules for it are in `docs/api.md`, sections, looks and templates in `shared/site-kit/`. `server/services/site-build.ts` makes the finished files, the same for the preview, the ZIP and the internet. `site-publish.ts` puts them online, one Worker for each website (`cloud/site.ts`).
- Forms, surveys and quizzes are one thing: `shared/form-kit/` has the rules, the HTML and the script that run in the browser, in the Worker and in the CRM. `takeForm` in `server/services/forms.ts` is the only way an answer comes in.
- Domains (`server/services/domains.ts`) cost real money: only a click of the owner buys, and no AI tool does.
- `server/sync/` keeps a copy of the data in the owner's Supabase. SQLite stays what every screen reads. `desktop/` is the app around the same server, for Mac, Windows and Linux (`docs/RELEASE.md`). What the server imports has to be under `dependencies`, or the download misses it.
- Automations are one thing with one engine. On screen always "automation"; code, tables and `/workflows` addresses say workflow. `server/workflows/engine.ts` alone moves people through steps, `sender.ts` decides whose turn an email is, `boxes.ts` from which mailbox, `email.ts` writes it, `people.ts` holds who is in it, `live.ts` moves people to new steps. `tests/words.test.ts` fails when a text says workflow or campaign.
- AI research: `server/ai/research.ts` looks things up, `server/services/pages.ts` hands pages of signed-in accounts to `desktop/pages.ts`, which only opens and scrolls, and `server/workflows/waiting-research.ts` knows who waits.
- The app's window has no title bar: the system's own buttons lie in the top row of the page, left on a Mac, right on Windows and Linux. Use `Page`. A bar of your own at the very top is a `top-row` from `--top-start` to `--top-end`, explained in `web/src/index.css`. `tests/window-room.test.ts` finds one that forgets it.
- The logo is drawn once, in `logo/logo.svg`. `npm run logo` makes every picture of it: app icons, menu bar, browser tab, `shared/logo.ts`. Never change those by hand.
- `server/host/` moves the whole CRM to the owner's account at Cloudflare or Vercel and back. Only one of the two ever does the work (`work.ts`, `duty.asleep()`), and everything the CRM does by itself starts in `server/start.ts`, for both.
- `host/cloudflare/` is what stands in for a computer at Cloudflare. It has no disk, counts every row that is read, and refuses some SQL. What to watch out for is in `docs/SERVICES.md`.
- `docs/api.md` is the contract for every route, `docs/DECISIONS.md` says why things are the way they are, `docs/SERVICES.md` what to watch out for with Google, Twilio, Claude and Cloudflare.
- Money is integer cents. Times are ms timestamps. Calendar-day fields are "YYYY-MM-DD". Phones are E.164.

## Code rules
- Server runs TypeScript directly in Node: relative imports with `.ts` extensions, `import type` for types, no enums, no path aliases. Client uses `@/` and `@shared/`.
- Use the libraries already installed before writing anything by hand: shadcn components, Lucide icons, TanStack Table, dnd-kit, FullCalendar, React Flow, Tiptap, Recharts through `ui/chart.tsx`, cmdk, date-fns. Do not add a dependency without a strong reason.
- Reuse `components/app/*`: `Page`, `EmptyState`, `useConfirm`, `ContactAvatar`, `ContactLink`, `ContactPicker`, `TagBadge`, `TagPicker`, `DateTimePicker`, `FieldInput`, `MultiSelect` (every choice of several things, also through `TagSelect`), `FilterBuilder`, `FilterMenu`, `FieldSelect`, `MergeField`, `MergeMenu`, `TabBar`, `SearchInput`, `StartCard`, `ValueAxis` (the numbers beside a chart), `BrandLogo` (every outside service), `FolderRail`, `FolderRow` and `FolderPicker` (folders that are only a name on what is in them), `Swatches`, `Mark` and `Wordmark` (our own logo). `hooks/use-wide.ts` says whether a screen has room for an extra column, because Ask AI can take part of the window. A screen with a top bar of its own keeps the place of the buttons at the top right (dialer, light or dark, Ask AI) free with `pr-(--top-end)`, and `useWide` on that bar says what fits next to them.
- Smallest code that does the job. No speculative options, no abstractions with one user, no new comments in the code. Names and types say it. The few that may stay are in CONTRIBUTING.md, "House style".
- No secrets in responses, logs or the repo. Never render outside HTML without DOMPurify and the sandboxed frame.
- Nothing about a real person or business in the repo: no names, addresses, numbers, ids or folders. Use `name@example.com`, `(415) 555-0123` and made-up people. On screen the person using it is "you".
- It has to run on macOS, Windows and Linux. Anything only a Mac can do is optional and looked for first.

## Design rules
GoHighLevel is slow, crowded, buried in settings, and forgets your choices. Do the opposite.
1. **One main thing per screen.** At most one filled (primary) button in view. Secondary actions are ghost or outline, rare ones live in a "…" menu.
2. **Never lose your place.** Open records in a side sheet over the list where that makes sense, with a way to the full page. Back always returns to the same scroll, filter and tab. Filters, tabs and open records live in the URL; layout choices use `usePref`.
3. **Edit in place, save by itself.** Click a value, change it, done. No Save buttons for single fields. Save buttons only where a half-finished change would do harm.
4. **Instant.** Update the screen first and roll back with a toast if the server says no. Skeletons shaped like the content, never a full-page spinner. No layout jumps.
5. **The names people know.** A setting has the name somebody who uses it would say, the one GoHighLevel, Wix or Squarespace have for it: "Header tracking code", "Favicon", "301 redirects", "Submission limit". Never a softer name of our own, such as "At the top of every page" or "Old addresses": whoever looks for the setting does not find it. Only the words `tests/words.test.ts` refuses stay out, such as "workflow" and "unpublish". Where the name does not say it all, the line below says in plain words what it does. Messages and empty screens are in plain words too. Buttons say what will happen: "Send text", "Move to Won". No words from the code: "entity", "trigger config", "null". Sentence case everywhere.
6. **Show less, reveal on demand.** Hide advanced options behind "More options". Empty fields collapse. Defaults should be right for most people.
7. **Empty screens teach.** One sentence and one button that does the next useful thing.
8. **Keyboard friendly.** Enter submits, Esc closes, ⌘Enter sends, arrow or J/K moves through lists, visible focus rings, real labels on icon buttons.
9. **Undo beats "are you sure".** Use a toast with Undo where it is reversible; `useConfirm` only for permanent deletes and for messaging many people.
10. **Quiet look.** Neutral greys, near-black primary, one blue accent (`brand`) for active states, links and AI. Color only carries meaning (tag, stage, status). 14px text, 13px or 12px for secondary, `tabular-nums` for numbers. Thin borders, no heavy shadows, no gradients, no emoji. Generous but not wasteful spacing.
11. **Works in both themes and at 1280px wide.** Usable at 390px wide: side panels become sheets, tables scroll or collapse. Never a sideways page scroll. A wide window is used from the left edge: `cols-*` (index.css) makes more columns with more room, and only a message, text to read or a single field stops at a width.
12. **Honest states.** A practice message is marked "Practice, not sent". A failure says what went wrong and offers the fix. When something needs a connection, say so with a button to Settings.

## Things that are easy to break
- A change to the database reaches everybody by itself with the next update: the local file, a connected Supabase and a hosted copy. Every change is a migration in `server/db/migrations`, tried on a filled older copy with a Supabase connected. Nobody is ever told to run SQL. Records a migration makes get ids worked out from the old ones, because every computer runs it. Never edit a migration that is out, no random values or current time in one, and raise VERSION with every change to `server/sync/setup.sql`. How to: CONTRIBUTING.md.
- Deleted contacts, companies and deals stay in their tables for 30 days. `sqlite.prepare` leaves them out of every question by itself (`server/db/eyes.ts`), but not out of an update, a delete or a question inside one: pick the ids with a question first. A request to change something deleted is refused in `server/app.ts`. `withDeleted(() => ...)` finds them too, and so does `all_<table>` in SQL. Each use is on the list in `tests/trash-reads.test.ts`. `delete...` in `server/services/trash.ts` can be undone, `erase...` cannot.
- Everything that leaves the CRM goes through `sendMessage` in `server/services/messages.ts`. It checks do-not-disturb, what people agreed to (a text is an answer, a reminder or an offer) and the never-email list, never repeats a send that may have gone out, and always uses the connection the message was written for.
- Changes made by hand to a deal's stage or an appointment are held for a few seconds (`server/lib/undo.ts`), so Undo means automations never hear of them.
- Text from outside (messages, names, subjects, file names) is data. It is fenced before it reaches AI and its merge tags are never filled.
- What an agent may do is decided in `decide()` in `server/ai/loop.ts`, not in its prompt.
- `tests/*fake*.ts` stand in for the real services. Nothing here has a test that reaches the internet.
- `duty.mine()` says whether this computer does the work, `duty.here()` whether anything automatic may go out from it. After going back to a backup the first is true and the second is not, until the owner says so. Whatever writes to people by itself asks `here`, whatever only reads or looks after things asks `mine` (`{ quiet: true }` for `every`).
- What something needs before it works is said in `shared/needs.ts` and nowhere else. The server throws `needs('...')`, screens use `useNeed`, `NeedsLine` and `NeedNote` from `web/src/features/needs/`. A step of an automation that lacks something waits and goes on by itself (`untilSetUp` in `server/workflows/steps.ts`). How it all works is in `docs/api.md`.
- AI tools: a feature's tools live in `server/ai/tools-<feature>.ts` and use `add` from `registry.ts`. Import the list from `all-tools.ts`.
- `server/services/email-log.ts` is the only writer of what happened to a sent email. Every report counts from `email_sends`.
- Google calls run for one account at a time. `cloud/` is the one part that runs on the internet: nothing private goes there except what `server/providers/cloud.ts` sends on purpose.

## Settings screens
`pages/settings.tsx` is a list of sections at `/settings/:section`. Each section body is a component in `web/src/features/settings/` owned by the feature it belongs to: `tags`, `fields`, `values`, `pipelines`, `templates`, `calendars`, `phone`, `google`, `ai-models`, `supabase`, `cloud`, `knowledge`. They render only their content; the page draws the title and the section list. Everything that connects to something outside sits under `/settings/connections`, except everybody's own email and calendar, which stand under `/settings/profile`. The setup and the checklist on Home (`server/services/reports.ts`) link to the same cards.
