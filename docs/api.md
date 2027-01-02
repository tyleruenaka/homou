# The API

What the screens and the server agreed on. Contacts, opportunities, messages, calendars and settings are not in here, read `server/routes/crm.ts` for those. Everything below is under `/api` and only answers on this computer. Who may ask what in a team is under Teams.

## Automations (`server/routes/workflows.ts`)
On screen they are automations. The code, the tables, `/api/workflows` and `/workflows` keep the word workflow. Types are in `shared/campaigns.ts`, `shared/workflows.ts` and `shared/views.ts`, what may be sent is in `shared/inputs.ts`. Fixed paths stand before `/:id`.

- An automation is a row in `workflows`, a person going through it a row in `workflow_runs`, and `workflow_people` has one row per person and automation: file columns, mailbox, label, when they start. Where they are is only in their run, read with `PERSON_STATUS` (`server/workflows/people.ts`).
- It emails a list (an "Email campaign") when `settings.sending` is set and it has an email step: `emailsAList`. Only people who were added by hand, from a list or by another automation wait for their turn. Whoever a trigger brings gets everything right away.
- The steps have versions, "Make changes live" is a new one. Settings and switched-off wordings count at once.
- Email step, in `config`: `subject` and `html` are wording A, `wordingId` its id ("a" when missing), `others` the wordings after it, `thread` is `reply` or `new`. A step without `thread` was made before there was a choice and is sent the old way. Read and write them with `wordingsOf` and `withWordings`.

| Route | Returns |
|---|---|
| `GET /workflows` | `WorkflowSummary[]`, last changed first |
| `POST /workflows` `{ name, description?, folder?, graph?, settings?: SettingsPatch, list?: true }` | `Workflow`, a draft. Texts and emails go out from 8 AM to 8 PM (`DAYTIME`) unless `settings.window` says otherwise, null is at any hour. `list` starts with what fits a list of people: `DEFAULT_SENDING`, `LIST_EMAIL`, every connected mailbox, stop when they reply, once per person |
| `GET /workflows/email-stats?kind=campaigns\|all&from=&to=` or `&range=30d` | `EmailReport` without `steps`. Over every email campaign, or over every automation |
| `POST /workflows/write` `{ workflowId, stepId, prompt, model? }` | `{ wordings: Wording[] }` written by AI. Nothing is saved |
| `GET /workflows/contact/:contactId` | `PersonView[]`, one per automation, the ones they are still in first |
| `GET /workflows/source/:recordId` | `{ id, name } \| null`: the automation an opportunity or an appointment came from, by the same rule as the numbers |
| `GET /workflows/runs/:runId` | `WorkflowRunView & { logs: WorkflowLog[] }` |
| `POST /workflows/runs/:runId/stop` | `{ ok: true }` |
| `POST /workflows/runs/:runId/retry` | `WorkflowRunView`, from the failed step |
| `GET /workflows/:id` | `WorkflowSummary` |
| `PATCH /workflows/:id` `{ name?, description?, folder?, graph?, settings?: SettingsPatch, wordingsOff? }` | `Workflow`. `graph` is the draft. `folder` is a name, null for none, and does not count as a change. The names, also of empty folders, are the saved choice `automation_folders`. Settings are merged key by key and count at once. 400 when shares do not add up to 100 or do not name exactly the chosen mailboxes, and when `sending: null` while people are in it |
| `DELETE /workflows/:id` | `{ ok: true }` |
| `POST /workflows/:id/duplicate` | `Workflow`, without people and without a first or last day |
| `GET /workflows/:id/check?practice=` | `Check`: what stops it, what it still needs, what is worth reading, how long it takes |
| `GET /workflows/:id/changes` | `ChangeCheck`: what "Make changes live" means for the people in it |
| `POST /workflows/:id/publish` `{ practice?, people?: 'move' \| 'stay', finished?: boolean }` | `Workflow`. Turn on, carry on and make changes live are this one call. `people` is `stay` when left out. 422 with `data: Check` when something is missing |
| `POST /workflows/:id/pause` | `Workflow`. Everybody stays where they are |
| `POST /workflows/:id/unpublish` `{ stopRuns }` | `Workflow`, off. People who have not started stay on the list |
| `GET /workflows/:id/counts` | `Record<stepId, { done, waiting, failed, paths?: Record<branchId, number> }>` for the cards. People, each once |
| `GET /workflows/:id/stats?from=&to=` or `?range=30d` | `AutomationStats`. Days in the account timezone, both included. Leave them out for all time |
| `GET /workflows/:id/activity?type=&before=&limit=&personId=` | `Activity[]`, newest first |
| `GET /workflows/:id/people?show=&at=&search=&sort=&dir=&limit=&offset=&ids=` | `PeopleList`. `show`: a `PersonStatus`, `answered`, `interested` (all good labels), `only_interested` or another `Interest`, several with commas. `at`: a step id |
| `POST /workflows/:id/people` `PeopleInput` | `PeopleImport`. `to` says whose the new ones from a file are, whoever adds them when it is left out. Works on, off and paused. With addresses nobody could check and without `unsure`, nobody is added and `ask` says how many |
| `POST /workflows/:id/people/update` `{ ids, action?: 'pause' \| 'resume' \| 'stop' \| 'skip', interest? }` | `{ changed }`. `skip`: past a step that failed |
| `POST /workflows/:id/people/remove` `{ ids }` | `{ removed }` |
| `POST /workflows/:id/mailboxes/:mailboxId/let-go` | `{ people }`: its people go on from the other mailboxes |
| `POST /workflows/:id/preview` `{ stepId, wordingId, personId? }` | `EmailPreview`, from the draft |
| `POST /workflows/:id/test-email` `{ stepId, wordingId, to, personId? }` | `{ ok, simulated }`. One real email to the owner's own address. Never counted |
| `POST /workflows/:id/test-notification` `{ stepId, contactId? }` | `{ to }`. The email or the SMS of an "Internal notification", to the address or the phone of whoever asks |
| `POST /workflows/:id/test` `{ contactId, stepId? }` | `WorkflowRunView & { logs }`. Runs the draft now, or only that step: waits are skipped, nothing is sent or changed, AI steps do run |
| `GET /workflows/:id/runs?status=&stepId=` | `WorkflowRunView[]`, newest first, 200 max. `stepId`: people at that step, or who did it |

`ids` of people are rows of `workflow_people` everywhere. `GET /conversations?channel=campaign` is everyone who replied to an email campaign, and each conversation carries `campaign: { id, name, personId, interest }`.

Live topics: `workflows` for automations, their people and the never-email list, `workflow-runs` for runs, `emails` for sent, opened, clicked and replied, `mailboxes` for mailbox changes.

**Addresses in the browser**
| Address | Screen |
|---|---|
| `/workflows`, `?tab=email-stats`, `?tab=mailboxes&box=<id>`, `?tab=never-email`, `?show=campaigns\|other`, `?folder=<name>` | the list and its tabs |
| `/workflows/new`, `?file=<fileId>`, `?contacts=1`, `?folder=<name>` | a new automation |
| `/workflows/:id`, `?tab=people\|stats\|settings`, `?step=`, `?w=<wordingId>`, `?person=`, `?run=`, `?show=`, `?at=` | one automation. `?tab=people&run=` and `?status=failed` from old links keep working |
| `/campaigns`, `/campaigns/:id`, `/automations/*` | go to `/workflows`, `tab=blocklist` to `never-email`, `tab=results` to `email-stats` |

**What the pieces ask of each other**
| From | Name |
|---|---|
| `server/workflows/people.ts` | `PERSON_STATUS`, `addPeople`, `listPeople`, `personsOf`, `updatePeople`, `removePeople`, `listActivity` |
| `server/workflows/store.ts` | `listSummaries`, `summaryOf`, `createWorkflow`, `saveWorkflow`, `publish(id, { practice, people, finished })`, `pauseWorkflow`, `unpublish`, `counts` |
| `server/workflows/check.ts` | `checkWorkflow(id, practice)`, `changesOf(id)` |
| `server/workflows/engine.ts`, `answers.ts`, `boxes.ts`, `email.ts` | `endRun(run, outcome, reason)`, `labelPeople(workflowId, ids, interest)`, `letGo(workflowId, mailboxId)`, `previewStep`, `testStep` |
| `server/services/email-report.ts` | `statsByWorkflow(id?)`, `statsByVariant(id)` by "<step id>/<wording id>", `reportOne(workflow, range)`, `reportAll(range, kind)`, `cameFrom(recordId)`, `EMAIL_LISTS` |
| `server/services/automation-stats.ts` | `automationStats(workflowId, range)` |
| `server/services/never-email.ts` | `listBlocked`, `block`, `unblock`, `blockedAs`, `neverEmail`, `namesFor` |
| `server/ai/email-write.ts` | `writeEmail({ workflowId, stepId, prompt, model? })` |
| `web/src/features/workflows` | `AddPeopleDialog({ open, onOpenChange, workflowId?, contactIds?, fileId? })`, `InterestBadge`, `InterestMenu`, `PersonState({ person })`, `labelAnswer({ workflowId, personId }, interest)` |
| `web/src/features/stats` | `StatsTab({ workflow })`, `AllEmailStats`, `StepNumbers({ workflowId, stepId })` |
| `web/src/features/mailboxes` | `MailboxesTab`, `NeverEmail` |
| `web/src/lib/queries.ts` | `useMailboxes`, `useCameFrom(recordId)` |

**With a team** there are `TEAM_STEPS` (assign, followers), `TEAM_TRIGGERS` (assigned_changed, teammate_answered) and `TEAM_FIELDS` in `shared/workflows.ts`. Of these, alone there is what says whose something is: assign, assigned_changed, and whom a new task or opportunity is for. `fieldsOf(def, team)` gives the settings of a step, for the screen and for AI. `PATCH /workflows/:id` takes `openedAt` with `graph` and answers 409 `stale`. 403 `no_right` when a member has it send from somebody else's own mailbox or number.

### AI research (`server/ai/research.ts`, `server/workflows/steps.ts`)
The step `ai_research`. `config`: `prompt` (what to find out) and `output` (what to give back), both with merge tags, `accounts` (ids of accounts it may use), `goOn` and `includeKnowledge` (missing counts as true), `depth` (`quick`, `normal` when left out, `thorough`) and `model` (`fast` when left out, and it has to be able to use tools). It gives `{{steps.ai_research_1.text}}`, which reaches a later AI step fenced as outside text.

| `depth` | Searches | Public pages | Pages of accounts, scrolling counted |
|---|---|---|---|
| `quick` | 1, a `fast` one | 0 | 5 |
| `normal` | 3 | 3 | 10 |
| `thorough` | 6 | 8 | 20 |

- On its own AI only hears the name, company, websites and place of the person. Anything else is what `prompt` and `output` put in.
- Its tools are `search_web`, `find_people` (not at `quick`), `read_page`, `open_account_page` and `scroll_down`. `read_page` only takes an address from a search, a page that was read, `prompt`, `output` or the websites on file.
- With an account ticked and no Perplexity key it runs with the account pages alone.
- Search fees count in what AI costs and in the limit per month.
- The run is in `ai_runs`. Of an account page it keeps the address, the title and how much was read, not the text.
- One look-up runs at a time, in a line of its own, so other AI steps do not stand behind it.
- Only an owner may turn on or try a step that uses accounts (`borrowsAccounts` in `check.ts`). Trying it is 403 `no_right` for anybody else.
- In a test run the searches and pages are real. Without a key and an account it only says what it would do.

**What it waits for.** `state.label` is what the People tab says. When an appointment that was ahead begins while they wait, the step is skipped.

| Label | When | They go on |
|---|---|---|
| Waiting for your computer | An account is ticked and the desktop app is not there | Once it has been there for 90 seconds. With `goOn: false` after Resume, and then at once |
| Waiting for you to sign in to (name) | The account is signed out | Once somebody signed in again |
| Waiting for Perplexity | No key, a refused one, no credit, or it did not answer a single search | Once it works. One person who can go tries for all every 15 minutes. Without a key, those with an account ticked go on |
| Waiting for AI | It refused before anything was paid | The same, by step and model. When AI was switched off, everybody as soon as it is on again |
| none | The CRM just started or is closing | After 15 seconds |

With a team the first two say "the owner's computer" and "an owner". A computer that goes away in the middle of a look-up puts them back to waiting. A look-up that takes over 10 minutes is tried once more, then fails. One that the CRM was closed on three times fails too, and so does one that broke off three times after something was paid, or that Perplexity turned down three times. When the CRM closes or the run is stopped, a look-up ends before its next search or page.

## Never email (`server/routes/blocklist.ts`)
| Route | Returns |
|---|---|
| `GET /blocklist`, `POST /blocklist` `{ values?: string[], digests?: string[], digest?: string, reason?, sticky? }`, `DELETE /blocklist/:id` | `Blocked[]`: addresses, whole domains, and SHA-256 digests that nothing automatic writes to. `reason` may also be `competitor_conflict`. When `sticky` is true, every send (even manual or approved) is stopped and `DELETE` answers 403 |

An entry that came as a digest has the value `sha256:<digest>`, and the screen calls it "Hidden address or domain". The digest is made of the address or domain in small letters without spaces around it. A permanent entry also stays when an automation goes from practice to real. To put an entry back, send its `reason` along.

`blockedAs(address)` says whether an address is on the list. `neverEmail(contactId, address)` is what `sendMessage` asks for everything the owner did not write or approve (409 `never_email`), copies included: whoever wrote or booked in the last 24 hours may get an answer, but never after they unsubscribed. An agent asks first. Automations pass everyone on the list over, also those, and "Message many" leaves them out (`blocked` in its check).

## AI (`server/routes/ai.ts`)
| Route | Returns |
|---|---|
| `GET /ai/status` | `AiStatus` |
| `POST /ai/connect` `{ mode: 'signin' }` or `{ mode: 'key', key }` | `AiStatus`. Makes one tiny test call first and only saves on success |
| `POST /ai/disconnect` | `AiStatus` |
| `PATCH /ai/settings` `{ paused?, monthlyCapUsd?, disclosure? }` | `AiStatus` |
| `GET /ai/tools` | `ToolInfo[]` |
| `GET /ai/agents`, `POST /ai/agents`, `GET/PATCH/DELETE /ai/agents/:id` | `AgentView[]`, `AgentView`. `look` is the face, a `color` and a `face` by number: given once per agent, and changed with `PATCH { look }`. `working` is true while a run is going, `latest` is the last one that ended |
| `POST /ai/agents/:id/missed` `{ look }` | the people in `missed`, who came while no AI was connected or it did not answer (sign-in ended, plan limit, no credit, no internet): the agent looks at them after all, one after the other, or lets them go |
| `GET /ai/agents/:id/report?days=` | `AgentReport` for the last 7 to 90 days |
| `POST /ai/runs/:id/done` `{ done }` | `{ ok: true }`. Takes what an agent passed on to the owner off the list, or puts it back |
| `GET /ai/agents/templates` | `AgentTemplate[]`. The support agent keeps track in a pipeline only when there is one with "support" in its name |
| `POST /ai/agents/draft` `{ prompt }` | `AgentTemplate` written by AI from a sentence |
| `POST /ai/agents/:id/run` `{ contactId?, task?, test? }` | `AiRunView` straight away with status `running`; progress arrives as the `ai-runs` topic |
| `GET /ai/runs?agentId=&contactId=&kind=&limit=` | `AiRunView[]` newest first |
| `GET /ai/runs/:id` | `AiRunView` |
| `POST /ai/runs/:id/stop` | `{ ok: true }` |
| `GET /ai/approvals?status=pending` | `ApprovalView[]` |
| `POST /ai/approvals` `{ tool, input, contactId? }` | `ApprovalView` (201). Puts a tool of Ask AI under For review without running it. It is done in the name of whoever asked, with what they may do and see, whoever says yes. 400 for a tool that only looks something up. `title` is what the CRM will do, worked out from `input`, and while it waits it is worked out again each time somebody looks |
| `GET /ai/approvals/count` | `{ count }` pending |
| `GET /ai/approvals/:id` | `ApprovalView` |
| `PATCH /ai/approvals/:id` `{ args }` | `ApprovalView`. Edit before approving; checked against the tool's schema |
| `POST /ai/approvals/:id/approve` `{ always?: boolean }`, `POST /ai/approvals/:id/deny` | `ApprovalView`. `always` sets that agent's tool to auto (never allowed for destructive tools) |
| `GET /ai/threads` | `{ id, title, updatedAt }[]` past Ask AI chats |
| `GET /ai/threads/:id` | `AiRunView[]` oldest first, one per question |
| `POST /ai/chat` `{ threadId, message, context?: { path, contactId?, opportunityId? } }` | Server-sent events: `text` `{ delta }`, `step` `AiStep`, `done` `AiRunView`, `error` `{ error, code, data? }`, where `data.until` is when a plan limit is over |
| `POST /ai/reply` `{ contactId, channel, instruction? }` | `{ runId, body, subject?, actions: SuggestedAction[] }` |
| `POST /ai/rewrite` `{ text, how }` | `{ text }`. `how` is `shorter`, `friendlier`, `professional`, `fix` or free text |
| `POST /ai/about` `{ website, text? }` | `{ text }` for "About your business", written from the front page and up to three more pages of that website. `text` is what stands in the box so far, and every fact in it is kept. Saves nothing. 400 `unreadable` says why the website could not be read |
| `POST /ai/action` `{ tool, args, contactId? }` | `{ result }`. Runs one suggested action the user clicked |
| `GET /ai/brief/:contactId`, `POST /ai/brief/:contactId` | `{ text, updatedAt, stale } \| null`; POST writes a fresh one |
| `POST /ai/updates/:contactId` | `{ actions: SuggestedAction[] }` CRM updates suggested from the latest conversation |
| `POST /ai/morning` | `{ text }` wording for the Home brief, built from `GET /reports/today` |
| `POST /ai/workflow-draft` `{ prompt, graph?, list?, model? }` | `WorkflowDraft`: `{ name, graph, list, settings?, notes }`. Valid against `findProblems` except things only the user can choose. `graph` given means edit it, `list` that it is for a list of people. In the answer `list` says whether it is, and `settings` what the steps need, such as tracking opens |

Any AI route answers 409 with `code: 'not_connected'`, `data: 'claude'` when no AI is connected (the word is from when there was only one), 429 `code: 'ai_limit'` when a plan limit or cap is reached, 423 `code: 'ai_paused'` when AI is paused.

## AI models (`server/routes/models.ts`)
`shared/models.ts` has the companies, the words about them, and how a model is named: the company, a slash and its own name for it, or one of `smart` (the default), `fast` (quick jobs) and `best`. That is what a chat, an agent and an AI step hold. Topic `ai`.
| Route | Returns |
|---|---|
| `GET /ai/models` | `ModelsView`: every company, the models of the connected ones, what the three words stand for now, what you picked, and which company `listens` when you dictate |
| `PATCH /ai/models` `{ smart?, fast? }` | `ModelsView`. `null` goes back to choosing by itself |
| `POST /ai/companies/:company/connect` `{ mode: 'key', key }`, `{ mode: 'signin' }` or `{ mode: 'local', address? }` | `ModelsView`. One tiny question first, saved only when that works (400 `connect_failed`) |
| `POST /ai/companies/:company/signin` | `{ url }` of a page of the company, which comes back to `/auth/callback`. Where `signin` is `browser`. For `claude` Claude Code itself opens the page with `claude auth login`, `url` is null, and `login` in the view says how it goes: `open`, `trying`, or `failed` with a message. Once somebody said yes it connects by itself |
| `DELETE /ai/companies/claude/signin` | `ModelsView`. Stops that |
| `POST /ai/companies/:company/refresh` | `ModelsView`, with its own list of models read again. For `claude` it looks anew who is signed in to Claude Code, which `signin` says: `here`, `out` (nobody), `missing` (not on this computer), `looking`, or `null` when it did not answer. Whoever was signing in and did it by hand is connected then |
| `DELETE /ai/companies/:company` | `ModelsView` |

An error that comes from a model carries `ModelErrorData`: the company and the model. The screen offers another one that is connected. Nothing switches by itself. `model_gone`: the company does not offer it any more. `model_closed`: this account may not use it, or it cannot do what is needed there.

## Phone (`server/routes/phone.ts`)
Types in `shared/views.ts`. As many numbers as wanted, one of them the default. `sid` is Twilio's id of a number.
| Route | Returns |
|---|---|
| `GET /phone/status` | `PhoneStatus`, with a `PhoneLine` per number: what it can do, price, whether its texts get through (`texting.state`: `setting_up` until a text from it arrived, and only then `registered`, in the words of `NUMBER_SAYS`), what uses it, its own greeting, and whether it is still at Twilio |
| `POST /phone/connect` `{ accountSid, authToken }` | `PhoneStatus`. With the same account again it only takes a new key, and the numbers stay |
| `GET /phone/countries` | `PhoneCountry[]`: where numbers can be bought, and which kinds |
| `GET /phone/available?country=&kind=&areaCode=&place=&contains=` | `PhoneOffer[]` with today's price from Twilio. Only numbers that need no address |
| `GET /phone/owned` | `PhoneOwned[]`: on the account and not used here |
| `POST /phone/buy` `{ phoneNumber, monthly }` | `PhoneStatus`. Only ever called from an explicit click that shows number and price. 409 `search_again` when it was not offered at that price in the last half hour. Twilio is asked once, and a lost answer is looked up on the account |
| `POST /phone/use` `{ sid, takeOver? }` | `PhoneStatus`. Use a number already on the account. 409 `number_in_use` with `data.usedBy` when it works for another tool and `takeOver` is not set |
| `PATCH /phone/lines/:sid` `{ label?, greeting?, toVoicemail?, isDefault?, memberId?, ring?, record?, notice?, transcripts? }` | `PhoneStatus`. `:sid` may be the number itself, which is how somebody changes their own: who rings and the greeting. In `ring` another phone stands next to the ids of people, as `+14155550123`, or `+14155550123@<id>` when it only rings in the hours of that person. Only an owner adds one or changes its hours, in the US or Canada (400), everybody whose number it is may take it out. With another `memberId` the number rings that person alone, and its own greeting stays with whoever had it (`greetingOf`, `of`): it is there again when the number comes back to them. `notice` is what the other side hears about recording, empty for nothing. 409 `terms` with `data.link` when Twilio's terms for transcripts are still open |
| `GET /phone/lines/:sid/uses` | `PhoneUses`: what giving it back would touch |
| `POST /phone/lines/:sid/leave` | `PhoneStatus`. Back to its old settings, still on the account. 502 `cannot_restore` when that fails |
| `POST /phone/lines/:sid/give-back` `{ number }` | `PhoneStatus`. Cancels it at Twilio. Only ever called from an explicit click |
| `POST /phone/lines/:sid/repair` | `PhoneStatus`. Its calls come here again, after somebody changed that at Twilio |
| `POST /phone/disconnect` `{ force? }` | `PhoneStatus`. Restores the original settings of every number. 502 `cannot_restore` when that fails; `force` forgets them anyway |
| `PATCH /phone/settings` `{ voicemailGreeting?, ringSeconds? }` | `PhoneStatus`. For all numbers |
| `PUT /phone/greetings/:who` `{ fileId }`, `DELETE /phone/greetings/:who` | `PhoneStatus`. A greeting in somebody's own voice, and back to the written one. `:who` is a number, the id of a person (for their numbers) or `all`, which only an owner changes. The file is what `web/src/lib/phone-sound.ts` makes: WAV, 8,000 Hz, one channel, 16 bits, under two minutes. `spoken` in the status has them. The one of somebody who left stays for the 30 days in which they can be brought back, and is then deleted here and at Twilio |
| `GET /phone/token` | `{ token, identity }` for the browser phone |
| `POST /phone/sync` | `{ ok: true }` check for new texts and calls now |
| `GET /phone/recordings/:callId` | redirect to the audio saved on this computer, 404 until it is ready. One that is deleted under Files is gone from its call too (`recordingFileId` empty) and is not fetched again. The transcript stays |
| `GET /phone/from?contactId=&for=` | `{ number, problem, note? }`: the number somebody is texted from when nobody picks another one. `for=call` for calls |
| `POST /phone/dial` `{ phone, contactId?, from?, provider?, taskId?, again?, tab?, check?, context? }` | `Dialed`: `{ phone, contactId, name, connected, practice, from, provider, approve? }`. Checks a call before it is made: emergency numbers, do not disturb, sample people, your own number. `connected` false means there is no line yet, `practice` that nothing rings. With `taskId` it is a call from the list and the rules of the list count too: not at night there, not a wrong number, nobody a second time today unless `again`. With `tab` it takes the line, and 409 `busy` when another window is on a call. Through Bluebox it builds up to 2,000 characters of lead context from `context`, past conversations, custom fields and notes, starts the call via `approveAndDial`, and returns 502 `bluebox_off`, 502 `bluebox_locked` when its key cannot be read, 502 `bluebox_old`, 409 `bluebox_busy` while another call goes on, 409 `bluebox_stuck` when that one is older than any call can be, or 409 `bluebox_blocked` when they told Bluebox never to call again. `check` only checks and starts nothing |
| `GET /phone/bluebox` | `BlueboxStatus`: whether it is connected (`on`), whether whoever asks sits at its computer (`here`), whether it runs, why not (`problem`) and its voices |
| `POST /phone/bluebox/connect` `{ url? }`, `PATCH /phone/bluebox` `{ mode?, voice? }`, `POST /phone/bluebox/disconnect` | `BlueboxStatus`. 400 `invalid_url` for an address that is not on this computer, 409 `not_here` from another one and online |
| `GET /phone/bluebox/calls/:sid` | `BlueboxCall`: `waiting`, `live`, `over`, or `gone` when it never began or nothing is kept of it. `note`: what is in the way of one that waits. Topic `calls` |
| `DELETE /phone/bluebox/calls/:sid` | `{ ok }`. Takes back one that waits. 409 `over` once it began |
| `POST /phone/line` `{ tab, on }` | `{ ok: true }`. Which window is on a call. Said every few seconds while it goes on, and forgotten after 90 seconds of silence |
| `GET /phone/blocked` | `{ why }`: why Twilio blocks calls to US and Canadian phones, or `null`. Asked when a call ended at once, because the browser is not told |
| `GET /phone/caller?phone=&line=` | `{ contactId, name, companyName }` or `null`. In a team also `of` and `first`: whose contact it is, and who is asked first. For somebody one does not see `contactId` and `name` are null |
| `GET /phone/calls?contactId=&since=&who=&number=&missed=&search=&limit=&before=` | `RecentCall[]`, newest first, 30 without `limit` and 1,000 at most. `before`: the id of the last one you have, for what is older. `who`: `me` or a teammate, for what they made, took or missed. `number`: one of yours. `search` finds names, numbers, notes and what was said, and `found` has the words around it |
| `GET /phone/calls/:id` | The `Call` with its transcript, and `writing` while there is none. 404 for somebody who does not see the contact |
| `POST /phone/calls/:id/write` | `{ ok }`. Writes it down again after that failed |
| `POST /phone/calls` `{ phone, contactId?, direction, sid?, line?, answered?, outcome?, notes? }` | `Call`. With `sid` a call running in the browser, without it one made on another phone. `line` is your number |
| `PATCH /phone/calls/:id` `{ outcome?, taskId?, at?, notes?, onContact? }` | `Resulted`: the call, and what became of its tasks. `outcome` is the id of a result, `null` takes it back with everything it did. `at` is when to call again. `before` in the answer is what to send for Undo. `onContact` also keeps the notes on the contact |
| `GET /phone/results` | `CallResult[]`: what can be said about a call, in the order of the owner. `off` is hidden, `gone` removed and only there for old calls |
| `POST /phone/results` `{ name, then }` | `CallResult`. `then`: `done`, `next_day` or `ask` |
| `PATCH /phone/results` `{ results }` | `{ results, usedBy }`. The whole list: order, names, hidden ones. An own one that is missing is removed, and `usedBy` names the automations that still use what was removed or hidden just now |
| `GET /phone/list?tab=` | `CallRow[]`: everybody with an open call task, and for each whether and from when on they can be called. `tab` is the window that asks, so its own call does not count as one in another window |
| `POST /phone/list/check` `{ ids, agreed? }` | `CallCheck`: whom calling these contacts would reach, who waits because it is night there, and who is left out and why |
| `POST /phone/list` `{ ids }` | `{ taskIds, added }`. Puts them on the list of calls, each of them once |

**Handing a call over** (`server/providers/twilio-handover.ts`). `sid` is the id of the call at Twilio, which every browser on it gets as `callSid`.
| Route | Returns |
|---|---|
| `GET /phone/handover/who` | `CanAnswer[]`: the teammates who take calls, those who can answer right now first |
| `POST /phone/handover` `{ sid, to: { memberId } \| { phone }, ask }` | `HandoverView`. Only by whoever has the call. `ask`: the customer hears music, and the browser calls the other one with what is in `connect`. 409 `over` when they hung up, `busy` while an older script is replaced. When whoever gets it does not see the contact, the notes so far move from the call to the contact |
| `POST /phone/handover/talk` `{ sid, talk }` | `{ ok }`. Which call the talk before it is. Without it nobody can be given the customer, so the browser says it until it worked |
| `POST /phone/handover/now` `{ sid }` | `HandoverView`. Whoever was asked gets the customer. 409 `over` when the customer hung up, `gone` when the other one did |
| `POST /phone/handover/back` `{ sid }` | `{ ok }`. It rings whoever gave it away, and then takes a message. 409 `taken` when somebody has it or picked up their phone |
| `GET /phone/handover?sid=` | `HandoverView` or `null` when it is over. `picked`: a phone was picked up, and whether by a person is not known yet. Topic `handover` |

`POST /phone/calls` with `answered` by somebody else's browser makes it their call. The setting `phone_handovers` holds what is under way, `watchHandovers()` looks after it every 3 seconds, and `conclude()` writes down how it ended. Somebody who hangs up while they wait for whoever is asked first counts as an answered call, and somebody who was handed over right away and reached nobody as a missed one. A browser is told with `kind` what rings: `ask`, `give` or `back`.

**Recordings and transcripts.** Each number says for itself whether its calls are recorded (`Line.record`), what the other side hears about it (`notice`) and whether they are written down (`transcripts`). A number without `record` goes by the one switch for all from before (`phone_settings.record`), which nothing changes any more. `server/providers/twilio-transcripts.ts` hands a recording to Twilio, asks every ten seconds how far it is, and keeps what is under way or failed in the setting `phone_transcripts`. The text on the call has one turn a line, `[0:05] Them: Hello`, with `Us` for our side: `writeSaid()` and `readSaid()` in `shared/calls.ts`. Voicemails are plain text. `web/src/features/phone/recording.tsx` has the one player and the one transcript, for the call log and the conversation.

**Who makes the call.** `callProvider()` in `server/providers/call-provider.ts` picks it. Bluebox counts only at the computer it is connected on. With both, it is Twilio while Bluebox is set to practice, and else Bluebox. `provider` asks for one of them, and `from` for Twilio. When that one is not there, no other one calls instead. `phone.bluebox` of `GET /connections` says whether calls go through Bluebox. Clicking Call by hand while Bluebox is connected shows a "Call through Bluebox" button in the Call pop-up that starts the call in one click via `approveAndDial` with up to 2,000 characters of lead context (`blueboxContext()` in `server/providers/bluebox-context.ts`). Automations can also place AI calls directly through the `ai_call` step for leads who agreed to AI calls. With `approve.live` false it is not known yet whether it rings, and nothing starts it again. With `approve.unlisted` nothing is kept of the call: it is practice with somebody real, or a teammate's own phone. `lookAfterBluebox()` in `bluebox-calls.ts` follows open calls (setting `bluebox_calls`) every 3 seconds, on the computer Bluebox runs on, and writes them down like every other call.

**An incoming call** leaves the conversation unread once it is over, also when somebody answered (`keepCall()` in `messages.ts`). When it is open all the time, a click on its line in the list reads it. Whose customer or number it was hears who answered.

**How a call went.** `shared/calls.ts` has the seven results, `server/services/call-results.ts` the own ones (setting `call_results`) and what each does. A result is kept by id, so a new name changes nothing else. `setResult()` acts on the open call tasks of that person, remembers what it did, and an Undo puts back exactly that. Older words ("Left a voicemail") are read as the closest result by `resultId()`.

**The list of calls** is nothing but the open tasks of type `call`. `server/services/call-list.ts` says who can be called, and `mayCall()` checks it again for every single call. `server/lib/their-time.ts` knows what time it is for somebody: their own time zone, or the ones their area code lies in. `web/src/features/phone/session.ts` holds one sitting, for one window.

**In a team** members get only their own lines from `GET /phone/status`, without prices or the account. `POST /phone/dial` answers with `of` for somebody one does not see, and `POST /phone/calls` with `null` for a teammate's own phone, which is never a contact.

**In automations** a result is the event `call.result` `{ callId, direction, result }`, sent once the few seconds for Undo are over (`tellResults()`, which also sends what a closed CRM still owes). The trigger `call_ended` with `status: 'picked'` and `results: id[]` starts with it, once per call. The step `wait_call` waits for the next result of that person after it and goes on by `branches` on `call.result`, or by the last one after `timeout`. A `create_task` step of type `call` makes no second open call for the same person.

**Texts and emails to many people**
| Route | Returns |
|---|---|
| `POST /contacts/message/check` | Who gets it, who is left out and why, how many were never told how to stop, so theirs says it (`needStop`), for whom it is night (`night`), and an example |
| `POST /contacts/message` `{ ..., id? }` | `{ id, messageIds, skipped }`. All of them are written at once or none. With the same `id` again nothing is sent twice |
| `GET /contacts/message/going` | `ManyView[]`: what is still going out, how far it is and when it will be done |
| `POST /contacts/message/going/:id` `{ do: 'pause' \| 'go' \| 'stop' }` | `{ stopped }` |

`server/services/many.ts` sends them, one a second. They wait for the morning where it is night, for the internet or your account when nothing gets through (`stuck`, and `why` says it), and for the next day when T-Mobile takes no more (error 30023). When the CRM was closed for more than three days they are paused instead of going out late.

**Which number.** `numberFor()` in `server/services/phone-numbers.ts` decides for everything that texts or calls. `fromNumbers` holds one number, or several that take turns, where one person always gets the same one. It is on `POST /messages`, `POST /contacts/message`, the "Send text" step (`config.fromNumbers`, input `phone_numbers`) and an agent's `scope`. Left out, it is the number they last wrote to or called, or that you picked for them since, and the default for someone new. A number that is gone or cannot text stops the send with the reason. Nothing goes out from another one instead. `GET /connections` lists the numbers for pickers under `phone.numbers`.

## Registering for texts to US phones (`server/routes/registration.ts`)
Everything is under `/phone/registration` and answers with a `RegistrationView` (`shared/registration.ts`), except where it says otherwise. The tax ID is not part of any request: it is checked in the browser tab and never leaves it.

`texts` is written from what stands in the form now. `registered` is what the owner said yes to and what went out. When the business is corrected at Twilio before the campaign is out, the words for the chat form get the new name by themselves, and texts of the owner's own wait for them. `nextStep(view)` is where the wizard opens.

| Route | What it does |
|---|---|
| `GET /` | How it stands. The first time, it also looks at Twilio in the background |
| `PATCH /` `Partial<RegistrationForm>` | Saves fields. 409 when it was sent already and can't be changed |
| `POST /look` | Asks Twilio now, and goes on with whatever was waiting for the answer |
| `POST /check` | Runs all checks and, once Twilio has verified the business, the free rehearsal |
| `POST /rehearse` | The rehearsal again |
| `POST /draft` `{ fields }` | `Partial<RegistrationForm>` written by AI. Nothing is saved |
| `POST /send` `{ price, move? }` | **Costs money.** 409 `price_changed` when `price` (cents) is not the one on the button, `check_again`, `guided`, `lost`, `profile`, and `move` when a number is still in the messaging service of a registration the owner started over from (`leftBehind`). With `move: true` it goes over right before the campaign goes out |
| `POST /ask-again` `{ price }` | After an answer got lost: looks first. **Costs money** only when nothing is there and `price` is not null |
| `POST /business/again`, `/campaign/again` | Sends it again after a rejection, free. 409 `edit_there` when Twilio only allows it on its own site |
| `POST /campaign/new` `{ price }`, `/business/email` `{ price }` | **Costs money.** Replaces a campaign that was turned down (409 `over` when the business has to be registered again too, `kind` when Twilio called it the wrong kind and it still is), and repeats the email check for companies on a stock exchange (409 `unsure` when Twilio did not answer) |
| `POST /business/text` | Sends the text that wants a YES once more, also after Twilio turned the business down for not answering |
| `POST /start-over` | Forgets a registration that was turned down, to register another way |
| `POST /numbers/release` | Takes the numbers in `leftBehind` out of the old messaging service, for whoever sends the new campaign on Twilio's site |
| `POST /numbers/:sid` `{ swap?, move? }` | Adds a number. 409 `only_one` and `elsewhere` ask before they take something away |
| `POST /numbers/:sid/test` `{ phone }` | `{ ok, text }`. One text to the owner's phone, about 1 cent |
| `GET /carriers?from=&to=` | `{ why, link }` when carriers would stop a text between these two, else `null` |
| `POST /consent` `{ ids, how, marketing }` | `{ noted, had, stopped, declined, noPhone }`. Writes down where a list of people agreed |

`sendMessage` refuses a text US carriers would stop with 409 `not_registered` and `data.link`. Automations skip the step with that reason.

## Google (`server/routes/google.ts`)
One Google app per CRM, made by the owner, lets in every account. Types in `shared/views.ts`. The app, the note about a new address and shared inboxes stand on the card in Connections, and everybody's own account under My profile (`MY_ACCOUNT` in `shared/connections.ts`). `isOwn(mailbox, me)` in `shared/campaigns.ts` says which is which, and `isSomebodys(id)` the same on the server: notices and the card lead there, and `placeOf(me, mailbox)` does it on the screens. Alone it goes by what an account is used for, so `keepPlace` writes it down (`memberId`, or `shared`) before a calendar is switched or another one becomes the main one.

| Route | Returns |
|---|---|
| `GET /google/status` | `GoogleStatus` with the app and what counts for every account |
| `POST /google/app` `{ pasted }` or `{ clientId, clientSecret }`, `personal?` | `GoogleAppView`. `pasted` is the file Google offers to download. Asks Google whether it knows the app before saving it. `done.address` is about the address the CRM is open at. The secret is stored encrypted and never sent back |
| `POST /google/address` | `GoogleStatus`. The owner says that the outside address was added at Google, which nobody can ask Google for. Bringing a file with it, or a sign-in there, says so by itself. Another address starts over |
| `GET /google/open?tag=&account=&email=&calendar=true&mine=true` | redirect to Google's sign-in page. Opened in a window of its own. `tag` is any new name, `account` signs that one in again and leaves it whose it is, `email` is picked at Google already, `calendar` asks for the calendar too, `mine` is for whoever asks and not for the business. The desktop app has to hand it to the real browser, because Google refuses windows inside an app |
| `POST /google/open?tag=...` (the same) | `{ url }`: a page for the ordinary browser, for the desktop app while the CRM runs online. Nobody is signed in in that browser |
| `GET /google/go?ticket=&yes=1` | that page. Says whose sign-in it is, and with `yes` leads on to Google and ties the sign-in to this browser. The ticket is good once, for three minutes |
| `GET /google/open/:tag` | `SignInView`: how that sign-in goes. Topic `google`. It stays `waiting` when Google shows an error on its own page |
| `GET /google/callback` | a small page that closes itself, or a redirect for the sign-in of the booking page |
| `PATCH /google/settings` `{ signatureFromCrm?, inviteGuests? }` | `GoogleStatus` |
| `POST /google/sync` | `{ ok: true }` after checking every account |

## Reports (`server/routes/reports.ts`)
| Route | Returns |
|---|---|
| `GET /reports/today?timezone=&who=` | `HomeView` for Home: `TodayView` with `waitingTotal`, because `waiting` holds 300 people at most. `who=me` also has who waits and is nobody's. A teammate gets their own short `setup`. `practiced`: something was written in practice, so Home says that practice mode is on. `timezone` is the one of the computer it is shown on, without it the account's |
| `GET /reports/overview?from=&to=&pipelineId=&who=` | `OverviewReport`. `from` and `to` are days ("2026-03-01"), both included, in the account timezone. `pipelineId` narrows only the deal numbers |

### News outside the CRM (`server/services/notices.ts`)
`sendNotices()` once a minute. `wantsNotice` in `shared/team.ts` says which kind somebody wants in which way: `crm` under the bell, `computer` as a push notification, `email` and `text`. Alone, email and the daily summary are off until they are chosen. What `notify` marked with `mail: 'due'` goes to that person as one email, at most one in five minutes, from the main mailbox and belonging to no contact. Whoever has the CRM open only gets it when it stays unread for five minutes. It is marked `sent` before it leaves, so after a crash one is missing and none comes twice. A message of somebody who is nobody's is in every bell, is never sent to all of them, and leaves the bells of the others once one of them answers or takes that person. By text only for what somebody switched on. In the first minute of their hours everybody hears once what is due and whom they meet. Whoever was added and never came in hears nothing.

On the computer itself the page shows them (`web/src/features/command/alerts.ts`), for whoever is alone too: what is new and unread, while no tab of the CRM has the focus (tabs ask each other), except the kinds with `computer: false` in `notices` of `PATCH /me`, which goes by `crm` until it is chosen. Phones show none of these, they get a push. A conversation that is open is read once its window has the focus. A click opens the `link`. An incoming call is shown by the same rule, whatever is chosen. Nothing comes while the CRM is not open anywhere.

**Internal notification** (`server/workflows/notify.ts`), the step `notify_me`. `type` is `notification` (left out: the same), `email` or `sms`. A notification goes by what each person chose for `automation`. An email or an SMS goes out at once, whatever they chose, from the main mailbox or the first number that can text, and belongs to no contact. `to` is a `Who`, and `followers` adds those of the contact. `custom` with `address` or `phone` sends it somewhere else instead. Whoever opted out gets none, also not as Cc or Bcc. Whoever cannot be reached gets it under the bell with the reason, for an address of its own whoever made the automation and the admins, and the automation goes on. At most 20 SMS and 50 emails an hour to the same one, counted before they leave. After a crash in the middle nothing goes out a second time: it stands under the bell.

**Push on phones** (`server/services/push.ts`, `web/public/sw.js`, `web/src/features/command/push.ts`). `pushNews()` runs as soon as the bell changes and sends what is new, unread and chosen for `computer` to every phone of that person. Each computer does that for the phones that sign in to it, also when another one does the work, and looks back ten minutes for lines that come in late. A phone belongs to the session it signed in with, so signing out, a new password or leaving the team ends it. What goes out is locked for that phone (RFC 8291) and signed with a key of this CRM (RFC 8292). Key and phones are the secret setting `push`, which never goes to Supabase. 404 or 410 from the push service takes the phone off. Only the push services of browsers are accepted as an address (`pushInput`).

| Route | What it does |
|---|---|
| `GET /me/push` | `PushView`: the public key, and the phones of whoever asks |
| `POST /me/push` `{ endpoint, keys, again? }` | The phone somebody is signed in on gets them. The page sends it with `again` each time it opens, which does nothing for a phone that was turned off from another device |
| `POST /me/push/test` | One to try, on the phone that asks |
| `DELETE /me/push/:id` | No more on this phone |

## First run (`server/routes/setup.ts`)
| Route | Returns |
|---|---|
| `GET /setup` | `SetupView`. `pending` only in a brand new copy, until setup is finished or skipped, or someone was added |
| `POST /setup/pipeline` `{ key }` | `SetupView`. Turns the pipeline a new copy came with into another of `pipelines` |
| `POST /setup/finish` | `SetupView` |

`GET /` carries `data-opening="first"` on its `<html>` while setup is pending, so the page is black with the light of the opening before anything is loaded (`web/index.html`, and the same in `desktop/start.html`). `web/src/features/opening/list.ts` is the list of its scenes. `data-film` in the app marks what it hands over to: the logo, the name of the business, the greeting and Home itself. How far somebody came is the saved choice `opening`, on the plain page at `/setup` only where the CRM should run (`host`). When that is Cloudflare or Vercel and it was connected, the window that starts the move opens right after the setup (`web/src/features/settings/online-next.tsx`).

## Backups and saved choices (`server/routes/crm.ts`)
| Route | Returns |
|---|---|
| `GET /backups`, `POST /backups` | `{ name, size, createdAt }[]`, newest first, and `{ name }` of a new one |
| `POST /backups/:name/restore` | `{ startsAgain }`. Saves how it is now, answers, and starts the CRM anew with that backup. On Windows it only stops, and `startsAgain` is false, except in the desktop app. `since` in `GET /health` tells the new start from the old one. `app` in there is `homou-crm`, and was `open-crm`: apps and start files look for the end of it |
| `GET /hold` | `HoldView` or null: automations are on hold since going back to a backup, and what is waiting |
| `DELETE /hold` | turns them on again |
| `GET /prefs`, `PUT /prefs/:key` `{ value }` | every per-screen choice at once, by key. The names of folders are the team's, so changing those tells every open tab (topic `prefs`). They are a list of names and nothing else, and `file_folders` needs the right `write`, `automation_folders` the right `automations`, and `contact_folders`, `company_folders` and `opportunity_folders`, for fields, the right `setup`. `setup_dismissed` is the owner's (`TEAM_PREFS` in `rights.ts`) |

## Deleted (`server/routes/crm.ts`, `server/services/trash.ts`)
| Route | Returns |
|---|---|
| `POST /contacts/delete` `{ ids }`, `DELETE /companies/:id`, `DELETE /opportunities/:id` | `{ ok: true }`, for contacts also `appointments`: how many planned ones went off the calendar with them. Everything can come back for 30 days (`DELETED_DAYS`) |
| `GET /trash?search&limit&offset` | `DeletedList`: `total`, the page of `rows`, and with the first page the `ids` of all of them, for "select all" |
| `POST /trash/back` `{ ids }` | `{ back }`. A deal brings its contact along |
| `POST /trash/erase` `{ ids }` | `{ erased }`. For good, and only what is in the list |

While something is deleted, every other route acts as if it did not exist. Three answers say that it can come back:
- `404` with `data: { deleted: true }` for one contact, company or opportunity, and for every change to something that is deleted or belongs to it, except `/phone/calls/:id`.
- `409` with the code `deleted` and `data: { contactId, name, what }`, when an email or phone belongs to somebody who was deleted. `showError` turns it into an offer to bring them back.
- `deleted: true` on a match of `GET /contacts/existing` and `GET /companies/existing`.

`POST /contacts/import` has `back`: the ids of people from the file who had been deleted. `POST /workflows/:id/people` has it as a number. An activity `contact_back` and a notification say that somebody came back because they wrote, called or booked.

## One field on many (`server/services/edit-many.ts`)
| Route | Returns |
|---|---|
| `POST /contacts/many`, `POST /companies/many`, `POST /opportunities/many` `{ ids, values, automations? }` | `{ was, undo }`: the ones that changed, with what they had, and a locked note about this edit for Undo. `values` goes by path, such as `{ 'contact.city': 'Oakland' }`, and null empties. `fieldsForMany` in `shared/fields.ts` says which fields, plus `contact.company_id` and `opportunity.lost_reason`. A wrong value changes nobody. Whoever is gone or has it already is left out |
| the same with `{ changes: was, undo }` | Undo: every one gets its own values back. With a stage or a status, `was` has `dates`: when it was closed and since when it is in its stage, locked, so nobody can make them up. To a teammate who does not see everything, `was` says `left` for a company, and the server knows which one it was, for one Undo and until it ends. Both count for five minutes. With `undo`, whoever this very edit ended an automation for goes on in it, right where they stood |
| `POST /contacts/many/check`, `POST /companies/many/check`, `POST /opportunities/many/check` `{ ids, values }` | `{ starts: { id, name }[], goals: { id, name, people }[], waits: { id, name, people }[] }`: the automations and agents that listen for it, those where some of the people get to a goal by it, and those where some stand at "Wait for condition" with a condition about this field. Changes nothing. Only when `automations` is true do they start, and do people go on after the goal or the wait. Otherwise it ends there for whoever got there by the edit (`server/workflows/quiet.ts`) |

Automations hear of a stage or a status a few seconds after the whole edit is through, for all of its opportunities together (`asOneMove` in `server/services/opportunities.ts`). Undo in that time means they never do, so a goal and a "Wait for condition" about it wait that long too. Each move is told the way it was made: one by hand next to a change without the tick makes only itself heard.

More than 25 at once need the right `bulk`.

## Tasks (`server/routes/crm.ts`)
| Route | Returns |
|---|---|
| `GET /tasks?contactId=&companyId=&opportunityId=&done=` | `TaskView[]`, by due date, finished ones by when they were done. `companyName` is the task's own company, or else the contact's |
| `POST /tasks`, `PATCH /tasks/:id` | `TaskView` |
| `POST /tasks/many` `{ changes: [{ id, ...fields }] }` | `TaskView[]`. Each task with its own values, so Undo can put every one back. All of them or none. One that is gone is left out |
| `POST /tasks/delete` `{ ids }`, `DELETE /tasks/:id` | `{ ok: true }` |

## Your own fields (`server/routes/crm.ts`, `server/services/fields.ts`)
`folder` is the name of the folder a field is shown in, or null. The first field in a folder says where it stands (`byFolder` in `shared/fields.ts`). The names are also kept in `contact_folders`, `company_folders` and `opportunity_folders`, so an empty folder stays in Settings. A record only shows folders that have fields.

| Route | Returns |
|---|---|
| `GET /fields` | `CustomField[]`, in order |
| `POST /fields` `{ object, name, type?, options?, position?, key?, folder? }`, `PATCH /fields/:id` | `CustomField`. `renames` in a change says which choices got another name. An empty `folder` takes it out |
| `POST /fields/order` `{ ids, folders?: { [id]: string \| null } }` | `{ ok: true }`. Send all fields of that kind of record. `folders` moves some of them in the same step |
| `DELETE /fields/:id` | `{ usedBy }`. What was filled in is kept |

## Mailboxes (`server/routes/mailboxes.ts`)
Types in `shared/campaigns.ts`. A mailbox is a connected Google account, from any Workspace or plain Gmail, or one at another mail server or Resend (`provider`). `config` has the servers of the second kind and never a password. `readsMail`: what people write to it comes in. At Cloudflare one at a mail server is not `connected`, and `problem` says why. `main` is the one everyday email to someone new goes out from. Any of them can share its calendar.

| Route | Returns |
|---|---|
| `GET /mailboxes` | `MailboxView[]`, main first |
| `PATCH /mailboxes/:id` `{ name?, signature?, paused?, dailyLimit?, rampUp?, rampStart?, rampStep?, gapMin?, gapExtra?, tags?, replyTo?, skipWords?, knownOnly?, importDays?: 0 \| 30, main?: true, syncMail?, newContactsFromMail?, syncCalendar? }` | `MailboxView`. `paused` is only about automations: writing by hand, incoming email and the calendar go on. `paused: false` also ends a rest and forgives what came back before. `newContactsFromMail` and `knownOnly` are the two answers to whose emails come in, and either one ends `asksWhose`. 409 `sign_in` when Google was never asked for its calendar |
| `POST /mailboxes/connect` `{ provider: 'smtp' \| 'resend', email, name?, smtp?, smtpPass?, imap?, imapPass?, apiKey?, webhookSecret? }` | `MailboxView`. `smtp` and `imap` are `{ host, port, secure, user }`, `imap` also has `mailbox`, the folder. Tries it first and saves nothing when it fails. 409 when the address is connected already |
| `PATCH /mailboxes/:id/credentials`, the same without `provider` and `email` | `MailboxView`. What is left out stays as it is. Another server needs its password again, also when its name came in from Supabase. `imap: null`: it only sends. An empty `webhookSecret`: replies stop coming in from Resend |
| `PATCH /mailboxes` `{ ids, patch }` | `MailboxView[]`, all of them. The same change for many. `patch` takes `addTags` and `removeTags` instead of `tags` |
| `GET /mailboxes/today` | `{ text }`: what holds emails to lists back today, in a sentence or two |
| `GET /mailboxes/protection`, `PATCH /mailboxes/protection` `{ bounceLimit?, bounceAfter?, perCompany?, firstPlain?, defaults? }` | `Protection`. Counts for every automation and mailbox. `defaults` is what a new list of people starts with, with `windows` for the sending hours |
| `POST /mailboxes/:id/inbox-check` `{ workflowId, stepId, wordingId }` | `MailboxView`. Sends that email for real to the owner's other mailboxes. Where each landed comes into `inboxCheck` by itself. 429 after 3 on a day. Counted nowhere |
| `POST /mailboxes/:id/check` | `MailboxView` after looking up SPF, DKIM, DMARC and MX and signing in |
| `DELETE /mailboxes/:id?deleteMail=true` | `{ ok: true }`. Signs out at Google. Its numbers stay |
| `GET /mailboxes/:id/mail` | `{ count }` of emails here that came from it, which `deleteMail` takes out |
| `GET /mailboxes/wanted`, `PUT /mailboxes/wanted` `{ emails }` | `string[]` addresses that still have to be connected |
| `GET /mailboxes/from?contactId=&threadId=` | `{ id }`: which mailbox an email to someone starts from |

How much may go out is decided in `server/services/protection.ts` and nowhere else. Whatever sends to many people asks `canSendNow(mailbox, now, own)` before each email (`why` in plain words, `until` when it ends by itself), and `limitToday`, `gapFor`, `freeAt`, `companyFull`, `tooManyBack` and `plainText` for the parts. `own` is what an automation has set for itself in `settings.sending`. `boxesOf(settings.email, mailboxes)` in `shared/campaigns.ts` says which mailboxes were picked, by hand and by tag, and `listSenders(workflow)` in `server/workflows/boxes.ts` what each of them may do right now. `checkBounces` and `restMailbox` in `mailboxes.ts` pause one by itself and tell the owner once.

## Email in both directions (`server/providers/google-mail.ts`, `server/services/strangers.ts`, routes in `server/routes/crm.ts`)
What a mailbox brings in is `mailRules(id)`: only people who are in the CRM, or everyone (`newContactsFromMail`, or `knownOnly` the other way round). Every new one starts with the first, and `asksWhose` is true until somebody answered. When the answer is everyone, what strangers wrote between connecting and `answeredAt` comes in too, quietly like older mail. The screens ask with `AskWhose`, offer the same at the account with `WhoseMail`, and `useAsking()` has the ones that wait. For the main one the rule stands in the state of its account and for the others in their row, so `updateMailbox` carries it along when another one becomes the main one. An answer to something the CRM or you wrote belongs to the person it was written to, whatever address it comes from.

Someone who is not here yet becomes a contact of the type `other` with the source `Email`, `Text message` or `Call`. Automations and agents for new contacts skip them unless a filter names `contact.type` or `contact.source` (`meantFor`). `server/providers/mail-kind.ts` decides from the email alone whether a person wrote it, what they are called, and whether a warm-up tool sent it.

| Route | Returns |
|---|---|
| `GET /conversations?mailbox=&number=` | Only conversations with email of that mailbox, or texts and calls on that number |
| `GET /conversations?direction=&outbound=&channel=&call=` | By the last thing said: `in` or `out`; the last text or email we sent, by `hand` or `auto`; `sms`, `email` or `call`; how the last call ended (`answered`, `missed`, `voicemail`, `no_answer`, `busy`, `failed`) |
| `GET /conversations?view=all` | Everybody something was said to or by, also who only got a campaign's email. They are in no other view until they answer, except `starred` and what was marked as unread by hand |
| `GET /conversations/counts?who=` | How many each view holds, and `mail`: some of it is email that came in from a connected mailbox. While it is false the inbox says whose would (`ComesIn`) |
| `GET /conversations/:id` | also `stranger`: got in touch by themselves, and nobody has said yet who it is |
| `POST /conversations/:id/keep` `{ as: 'lead' \| 'other' }` | `{ ok }`. The bar for new people goes |
| `POST /conversations/:id/not-a-contact`, `DELETE` takes it back | `{ ok }`. Out of sight at once, removed after 10 seconds. They are among what was deleted, and what they write stays out until you bring them back |
| `GET /conversations/left-out` | `{ today, list: LeftOut[] }`: the last week of what no person seems to have written, from the mailboxes at Google |
| `POST /conversations/left-out/person` `{ id }` | `{ conversationId }`. Brings in everything from that address that was left out, and whatever comes next, under the name on the list unless it clearly is a company's |
| `GET /messages?contactId=` | also what others here wrote in the same email threads, with `writer`. `listMessages` without `threads` leaves those out, which is what AI and automations read. `openedAt`: when somebody first opened an email of ours that tracks opens, and `lastOpened` of a conversation in a list says so of the last thing said |

`messages.error` on an email that is not failed says what became of it in Gmail: deleted, or marked as spam.

## Public page (`server/routes/cloud.ts`, worker in `cloud/`)
One small Cloudflare Worker on the owner's free account serves booking pages, the open pixel, counted links and unsubscribe links. The CRM puts it there, pushes what it needs and collects what happened.

| Route | Returns |
|---|---|
| `GET /cloud/status` | `CloudStatus` |
| `POST /cloud/connect` `{ token, accountId? }` | `CloudStatus`. Checks the token, puts the page online, saves the token encrypted. 409 `which_account` with `data: { id, name }[]` when the token works for several accounts |
| `POST /cloud/disconnect` `{ remove?: boolean }` | `CloudStatus`. `remove` takes the page down too |
| `POST /cloud/sync` | `CloudStatus` |
| `POST /cloud/calendar` | `{ url }` Google sign-in with calendar access only, for live times on booking pages |

`server/providers/cloud.ts` exports `cloudUrl(): string | null`, `cloudReady(): boolean`, `queuePush(): void` (something the page shows has changed).
It also exports `onPush(key, () => document)`: the page reads it with `getDoc(env, key)`, and `onPulled(kind, item => ...)`: gets what the page noted with `event(env, kind, data)`. Services that register while loading import both from `cloud-hooks.ts`.

`server/services/email-dress.ts`: `dress(message)` adds pixel, counted links, unsubscribe headers and the way out to what leaves, never to what is stored. An email you write to one person leaves as you wrote it, one to many people always gets the way out. `optOut(settings, token)` is that last line by itself, for previews. `undress(text, html?)` takes our pixel and links out of what comes in.

## Website chat and consent (`server/routes/widget.ts`, page in `cloud/widget.ts`, `cloud/widget-page.ts`, `cloud/legal.ts`)
Types in `shared/widget.ts`. The public page serves `/w.js` (the chat for any website), `/join` (the same form on a page of its own), `/privacy` and `/terms`. Nothing is there before the chat is turned on for the first time, or a booking page asks for texts. The two legal pages stay when both are turned off.

| Route | Returns |
|---|---|
| `GET /widget` | `WidgetView`: settings, the code to paste, addresses, the two sentences, what is missing, the last check. `onBooking`: whether booking pages ask too, or what is missing for that. `registered`: the sentences that were registered for texting, once those of today are others, with what to save to have them `back` |
| `PATCH /widget` `Partial<WidgetSettings>` | `WidgetView`. 400 when a text would spoil the sentences for carriers |
| `GET /widget/preview?show=closed\|open\|done\|join\|privacy\|terms&phone=true` | the page itself as html, for a sandboxed frame. Nothing in it is sent |
| `POST /widget/check` `{ url? }` | `SiteCheck`: is the chat on the website, the business name, a privacy policy that says what carriers look for, terms, other forms that ask for a phone number. Each with a fix |
| `GET /widget/consent/:contactId` | `Consent \| null` with every record behind it |
| `POST /widget/consent/:contactId` `{ how, marketing }` | `Consent`. The owner writes down a yes given another way |
| `GET /widget/ai-call-consent/:contactId` | `AiCallConsent \| null` with every AI call consent record behind it |
| `POST /widget/ai-call-consent/:contactId` `{ how, agreed? }` | `AiCallConsent`. Writes down a yes to AI calls given another way. `agreed: false` takes it back |

A message from the chat goes through `receiveMessage({ website: true, provider: 'widget' })`, so automations, agents and notifications treat it like any other. Its channel is only how the person can be answered: text when they agreed to it, else email.

`server/services/consent.ts`: every time somebody was asked is an `activities` row of type `text_consent`, never changed, by phone number. START and STOP are read from the texts themselves. `heldBack(contactId, phone?, { offer?, really? })` says why nothing automatic may text somebody, or null. A text is a reminder or an answer, or it is an `offer`: the first needs the box for information, the second the one for marketing, and writing to us only asks for an answer. `offer` is on the message (`messages.offer`), on `POST /contacts/message` and its check, in the "Send text" step (`config.about`: `info` or `offer`, left out it is `info`), and on the tools `send_sms` and `message_people`. `sells(text)` in `shared/widget.ts` knows words that only stand in offers, so an agent that does not say it is one still asks first, and the step, "Message many" and the check before turning on point it out. `sendMessage` checks all of it for everything the owner did not write or approve (409 `no_consent`), automations skip the step with the reason, agents ask first, and "Message many" leaves these people out. People who were never asked are held back as well once real texts go out (`onAgreed` and `noteConsentFor` are for the registration, which promises that). `contact.text_consent` (`all`, `info`, `marketing`, `none`) is for filters.

`textNumberOf(contactId)` says which of several numbers a text goes to: the one they last texted from, one with a yes, or the main one. `noteAsked(...)` writes down what somebody ticked on one of our forms, in the chat and on booking pages alike.

**Booking pages** have the same two boxes when `BookingDoc.consent` is set (`bookingConsent()` in `server/services/widget.ts`: a phone is connected, and the business has a name and a way to be reached) and a question is saved to `contact.phone`. The booking brings `agreed` with it, sealed like in the chat, and becomes a record with `how: 'booking'`. A number that is somebody else's here stays with them. The owner gets a line in the bell, and the appointment says whose it is.

For the registration for business texting: `optInFacts()` in `server/services/widget.ts` (legal name, addresses, sentences, and how people agree in the words the registration wants, null while there is no place to agree) and `checkSite(url)` in `server/services/site-check.ts`.

## Booking (`server/routes/crm.ts`, calendars part)
The public page serves each type at `/b/<slug>`. `/b/<slug>/embed.js?theme=light|dark|auto` is the one line for a website: it puts `/b/<slug>?embed=<theme>` in a frame where it stands, gives that its height, and takes the visitor on when the type leads to another page after booking. Left out, `theme` is `light`; `auto` is like the visitor's device. Only the address with `?embed` may stand inside another website. Everything else, `/m/<token>` too, says `frame-ancestors 'none'`.

`listPage` on `PATCH /calendars/rules`: the public page has one address, `/b`, with every type that is on. Off at first, because a type can be meant only for whoever gets its link.

| Route | Returns |
|---|---|
| `PATCH /calendars/:id` also takes `booking` (merged), `googleCalendarId`, `conflictIds`, `slug` | `Calendar` |
| `GET /calendars/google` | `GoogleCalendarView[]` of all accounts that share their calendar |
| `PATCH /calendars/google/:id` `{ on }` | `GoogleCalendar` |
| `GET /calendars/google/access` | `{ connected, all, ask? }`. `all` is false until Google was allowed to list the other calendars. `ask` is the account to sign in again for that |
| `GET /calendars/:id/link?contactId=` | `{ url: string \| null, reason?: string }`. With a contact the form is filled in already |
| `GET /calendars/:id/preview?show=pick\|form\|done` | the page itself as html, for a sandboxed frame. Nothing in it is sent |
| `GET /appointments/:id/link` | `{ url: string \| null }` where that person moves or cancels it |
| `GET/PATCH /calendars/:id/reminders` `{ on?, channel?, before? }` | `BookingReminders`. Behind it is an ordinary automation |
| `GET /appointments/:id/news?startAt=&cancelled=true` | `AppointmentNews`, the message that would tell the person, or null when there is none to send. `practice`: it would only be saved here |
| `POST /appointments/:id/tell` | sends that message. `{ ok, simulated }`, where `simulated` is a practice message that never left |

`location` of an appointment is one text, and `whereOf` in `shared/booking.ts` reads the kind from it: `Google Meet` until Google has made the link and then the link itself, `Phone call`, any other text for a location, `''` for none. Left out when booking, it is as the type says. A change to or away from Google Meet makes or removes the link at Google as well. A link that was swapped or taken off in Google is swapped or gone here too.

Merge tag: `{{booking.<slug>}}` is that calendar's link, ready to paste into any message.

## Websites (`server/routes/sites.ts`, `server/services/sites.ts`, screens in `web/src/features/sites/`)
Types in `shared/sites.ts`, zod schemas next to the services. A page is HTML with Tailwind classes, and nothing else. The visual editor, the code view and AI all change the same HTML, and it can be taken away as a ZIP at any time. Setting up needs the right `setup`, looking is for everybody.

- `sites` has the look, the header, the footer and the settings, `site_pages` a page each, `site_files` any other file by its path (text in the row, everything else through `files`), `site_versions` whole copies (`SiteContent`), the newest 30.
- What the editor and AI rely on: `site.header` is one `<header data-part="header">`, the footer the same, and a page is a list of `<section data-section="<key>" data-look="plain|soft|brand|dark">`. Any other HTML may stand there too and is left as it is. `data-slot` names what a section holds, so its content can go from one layout into another (`shared/site-kit/pour.ts`). A section that is added speaks about this business: `speak.ts` pours in what the website already says, else the `trade` and the `offers` in its settings.
- What is only a place to fill in, such as "$00" or "Add a real review", never goes online. `shared/site-kit/unfilled.ts` is the one place that knows them: the editor marks them with it, and `buildSite` leaves them out.
- Colors only through classes such as `bg-primary` and `text-muted-foreground`. `data-look` changes what they mean inside a section. `shared/site-kit/theme.ts` has palettes, fonts and `themeCss(theme)`, `css.ts` compiles Tailwind in the browser and on the server.
- Written empty and filled when the page is made: `data-homou="form|booking|menu|map|video|privacy|terms"`, `data-fact="phone|email|address|name|legal|year"`, `data-icon="<name>"`, and pictures with `data-stand-in`.
- Links: `/about`, `#section`, `#form-<id>` opens a form over the page, `#chat` the chat, `#cookies` the cookie notice.

| Route | Returns |
|---|---|
| `GET /sites` | `SiteRow[]`, last changed first |
| `POST /sites` `{ name?, template?, theme? }` | `SiteView`. `template` is a key from the library, left out it is `blank` |
| `GET /sites/library` | `{ sections, templates }` with their icons drawn |
| `GET /sites/icons?q=&limit=`, `?names=a,b` | `{ name, body }[]`, the inside of each SVG |
| `GET /sites/fonts/:key.woff2`, `GET /sites/pic/:name.svg?brand=&accent=...` | a font, an example picture in the colors of the website |
| `GET /sites/:id`, `PATCH /sites/:id` `{ name?, theme?, header?, footer?, settings? }` | `SiteView`. Settings that are left out stay |
| `DELETE /sites/:id`, `POST /sites/:id/back` | Gone, and back again for 30 days. One that is online is taken offline first |
| `POST /sites/:id/copy` | `SiteView` |
| `POST /sites/:id/pages` `{ name, path?, html?, from?, kind?, settings? }` | `SitePage`. `from` copies a page, `kind` is `privacy`, `terms` or left out |
| `PATCH /sites/:id/pages/:pageId` `{ name?, path?, html?, settings?, openedAt? }` | `SitePage`. Another path changes the links to it everywhere and leaves a forwarding behind. 409 `stale` with `data.page` when the HTML was changed since `openedAt` |
| `DELETE /sites/:id/pages/:pageId`, `POST /sites/:id/pages/order` `{ ids }` | `{ ok }` |
| `POST /sites/:id/pages/back` `{ page }` | `SitePage`: a deleted page as it was, with its id, for Undo |
| `GET/PUT/DELETE /sites/:id/file?path=`, `POST /sites/:id/file/move` `{ from, to }` | A code file: `{ path, text }`, `SiteFile` |
| `POST /sites/:id/upload?path=&name=` (raw) | `SiteFile`. Without a path it gets one below `/media/` and never takes the place of another |
| `GET /sites/:id/media/*` | The bytes of a file, for the editor |
| `POST /sites/:id/import` (raw ZIP), `GET /sites/:id/export` | `SiteView`, a ZIP of the finished website |
| `GET/POST /sites/:id/versions` `{ name? }`, `POST /sites/:id/versions/:versionId/restore` | `SiteVersion[]`, `SiteVersion`, `SiteView`. Going back keeps what is there as a version first, and addresses that are online go on leading to their page |
| `POST /sites/:id/embed` `{ kind, attrs }` | `{ html }` of a form, a menu and so on, for the editor |
| `GET /sites/:id/fillers` | `{ form, calendar }`: which ones a new section gets on this website |
| `POST /sites/:id/preview` `{ versionId?, small? }` | `{ url, versionId }`, see below. With a version, how the website was then. `small` is for the little pictures in the list, without scripts |
| `GET /sites/:id/check` | `CheckItem[]`: what is left to do. `stop` keeps it from going online, `warn` does not, and `info` says what is not shown yet because nobody filled it in |
| `POST /sites/:id/publish` `{ name? }` | `SiteView`. 409 `not_ready` with the item in `data`. `name` is the first part of the free address, 409 `name_taken` when it is in use. A form in it that was never online goes online too, one that was taken offline by hand does not |
| `POST /sites/:id/offline` | `SiteView`. With a domain it then shows "We will be back soon" and how to reach the business. Without one the address is gone |
| `GET /sites/:id/stats?from=&to=` | `SiteStats`. Left out, the last 30 days. Goes back 13 months |
| `POST /sites/write` `SiteWish` | `SiteView`: a whole website from a few answers. Without an AI a template with the details filled in. `said` tells what could not be written |
| `POST /sites/:id/write` `{ pageId, html, ask, whole? }` | `{ html, said }`. AI changes a section or a page. Nothing is saved |
| `POST /sites/scan` `{ url }`, `GET /sites/scan`, `POST /sites/:id/scan` | `TextingScan`: what phone companies would turn down before a business may text people in the US |
| `POST /sites/:id/scan/fix` `{ key }` | `SiteView`. `all` fixes everything that can be fixed here, after a version of how it was |

**The preview** is at `/site-preview/<token>/`, outside `/api`: the finished website as it was saved, with its scripts. The token is sealed, names one website and maybe a version, and works for twelve hours, because a page in a sandbox sends no sign-in along. The answer has a sandbox of its own, so nothing on it can reach the CRM. A script of the website comes as JavaScript only when the sandbox asks for it. Everybody else, the CRM's own page included, gets it as plain text.

`server/services/site-build.ts` exports `buildSite(content, opts): Map<path, SiteAsset>`, the same for the preview, the ZIP and the internet: a file for each page, `/_homou/site.css`, `/_homou/site.js`, the fonts, `/sitemap.xml`, `/robots.txt` and `/404.html`. Everything can be read without JavaScript. `tidyHtml(html)` draws the icons and changes nothing else, `compactHtml(html)` takes the drawings out for AI.

`server/services/sites.ts`: `listSites`, `getSite`, `siteOf`, `contentOf`, `hashOf`, `facts()` (the details of the business as they stand on a website), `saveVersion(id, why, name?)`, `versionOf`, `setLive`. `server/services/site-publish.ts`: `publishSite`, `takeOffline`, `refreshLive(id?)`, which sends the version that is online once more when a phone number, a form or a domain changed, and never the draft. `server/services/site-stats.ts`: `siteStats`, `formCounts`. `server/services/site-writer.ts`: `writeSite`, `startSite` (the part without AI), `rewrite`. `server/services/site-scan.ts`: `scanUrl`, `scanSite`, `fixScan`, `lastScan`. It shares its rules with `POST /widget/check` and the registration.

AI has its tools in `server/ai/tools-sites.ts`. Agents only look. Putting something online, taking it offline, and code that runs on a page always wait for a yes. No tool buys or connects a domain.

**On the internet**
| Address | What it is |
|---|---|
| any page or file | a static file of the Worker of this website (`cloud/site.ts`). No code runs |
| a path without a file | forwards of old addresses, else the 404 page |
| `/_homou/here` | a mark of what is online. Publishing waits for it |
| `/_homou/f/...`, `/_homou/v` | forms and visits, passed on to the public page with proof of which website it was |
| `/_homou/b/...`, `/join`, `/privacy` and the rest below `/_homou/` | sent on to the same address at the public page |
| `POST /v` at the public page | visits, a few together. What comes of it is counted in its database and read with `GET /sync/stats` |

## Domains (`server/routes/domains.ts`, `server/services/domains.ts`)
Types in `shared/domains.ts`. Everybody may look, admins connect one, and only the owner buys. What to watch out for at Cloudflare is in `docs/SERVICES.md`.

| Route | Returns |
|---|---|
| `GET /domains` | `DomainsView`: all of them, what the token of Cloudflare may do (`rights`), and where to add a card |
| `GET /domains/search?q=`, `POST /domains/check` `{ names }` | `DomainOffer[]` with the price of the first year and of every year after it, in cents |
| `GET /domains/person` | `DomainPerson`: whom it will belong to, filled in from the business |
| `POST /domains/buy` `DomainOrder` | `DomainRow`. 409 `price_changed` when it costs something else than what was shown. An agent or an automation is refused here as well |
| `POST /domains` `{ host }` | `DomainRow` of one that was bought elsewhere, with the nameservers to enter there |
| `PATCH /domains/:id` `{ use?, www?, autoRenew?, replace? }` | `DomainRow`. `use` is a website, a forwarding, or nothing. `replace` deletes the DNS records that are in the way (`inUse`) |
| `POST /domains/:id/look` | `DomainRow`, asked anew |
| `DELETE /domains/:id` | `{ ok }`. Takes it off and forgets it here. At Cloudflare it stays |

`hostsOf(siteId)` are the addresses of a website, the main one first. `forwards()` goes to the public page, which sends visitors on. `state` of a domain goes from `buying`, `confirm_email`, `nameservers` and `certificate` to `on`, and the CRM looks again by itself.

## Forms (`server/routes/forms.ts`, `server/services/forms.ts`, `shared/form-kit/`)
Forms, surveys and quizzes are one thing with a `kind`. Types in `shared/forms.ts`. `content` is the draft and `live.content` what is online. Building needs the right `setup`, deleting an answer `delete`, and the file `export`.

| Route | Returns |
|---|---|
| `GET /forms`, `GET /forms/templates` | `FormRow[]`, `FormTemplate[]` |
| `POST /forms` `{ kind, template?, name? }` | `FormView` |
| `GET /forms/:id`, `PATCH /forms/:id` `{ name?, content?, settings? }` | `FormView`. Settings count at once, `content` once it is put online. `saveTo: 'new'` on a question makes a field for it |
| `POST /forms/:id/publish`, `POST /forms/:id/offline` | `FormView`. 409 `not_ready` with the question in `data`, also while a quiz still has the words a result starts with |
| `DELETE /forms/:id`, `POST /forms/:id/back`, `POST /forms/:id/copy` | `{ ok }`, `FormView` |
| `GET /forms/:id/preview?theme=&show=` | The draft as a page in a sandbox. Nothing is sent |
| `GET /forms/:id/answers?search=&skip=` | `{ rows: FormAnswerRow[], total }`, 50 at a time |
| `GET /forms/:id/answers.csv` | All of them. In a team it stands in the log who took them |
| `DELETE /forms/:id/answers/:answerId` | `{ ok }` |
| `GET /forms/:id/stats?range=` | `FormStats`: seen, started, sent, how far people got, and what they chose |
| `POST /forms/write` `{ ask, kind }` | `FormView`. AI makes a form from a sentence |

At the public page, and the same below `/_homou` on a website: `/f/<id>` is the form on a page of its own, `/f/<id>/embed.js` puts it into any website, `/f/<id>/popup.js` opens it over one, `GET /f/<id>/start` gives out a ticket, `POST /f/<id>` takes the answers (JSON, or a plain form without scripts), `POST /f/<id>/file` a file in pieces, which wait there until the CRM took them.

- `shared/form-kit/rules.ts` is asked by the browser, by the Worker and by the CRM: `wayOf` (which steps somebody gets), `scoreOf`, `endFor`, `checkAnswers`, `formProblems`. A quiz finds its result by points, or with `by: 'picks'` by the result most answers belong to (`option.end`). `render.ts` has `formHtml` and `FORM_CSS`, `script.ts` one function that runs everywhere.
- `takeForm` brings an answer in: the contact, found by email or phone, with only empty fields filled in, then files, consent (`how: 'form'`), tags, an opportunity, a line in the bell, an email to the owner (`settings.email`, on by itself once a mailbox is connected) and `emit('form.submitted')`, which starts the trigger `form_submitted`. Later steps read `{{form.answers}}`, `form.name`, `form.result`, `form.score` and `form.page`.
- Without an email and a phone there is no contact, only an answer. Those are for whoever sees everything, and their files are in the folder "Form answers".
- An answer belongs to its contact. It goes along when two become one, and is gone when they are deleted for good.
- `formDoc(id)` is what goes to the public page, `draftDoc(id)` the same of the draft.

## Dashboards (`server/routes/dashboards.ts`)
The saved choice `report_mail` holds the ids of the pages somebody gets by email when their Monday begins, with the numbers of the week before (`mailReports` in `services/notices.ts`). Everybody chooses for themselves, and only what they see is counted.

Types in `shared/metrics.ts`.

| Route | Returns |
|---|---|
| `GET /dashboards` | `Dashboard[]` in order: one's own (`memberId`) and everybody's (null) |
| `POST /dashboards` `{ name, description?, widgets?, range?, shared? }`, `GET/PATCH/DELETE /dashboards/:id`, `POST /dashboards/:id/duplicate`, `POST /dashboards/order` `{ ids }` | `Dashboard` |
| `GET /dashboards/:id/data?range=&who=` | `{ [widgetId]: WidgetData }` |
| `GET /dashboards/work?member=&what=&range=` | `WorkItem[]`: what is behind a number of a teammate, the newest 200 |
| `POST /dashboards/run` `{ query, type, range }` | `WidgetData` |
| `GET /dashboards/catalog` | everything a query may use, with labels |

With a team every source has a field for the teammate it counts for (`mate`), and `who` narrows by that one. Work counts for whoever did it, what was won for whoever it is assigned to. What was done by hand without a name was the first person. The source `team` puts calls, texts, emails, answers, tasks, meetings and wins next to each other. Alone `who` narrows nothing, and `team`, the fields for who did something and `appointment.assigned_id` are not in the catalogue. `assigned_id` of contacts, companies, opportunities and tasks is.

One's own dashboard is changed by its maker, and one that is everybody's by whoever has the right `setup`. `openedAt` goes along with `widgets`: 409 `stale` when a teammate saved the page since.

Fields and numbers for automations, all in `server/services/metric-sources.ts`:
- `emails`: `email.workflow_id`, `email.kind` (to a list, from a trigger, by hand, a deleted automation), `email.counts_opens`, `email.counts_clicks`. `open_rate` and `click_rate` are out of the people who got an email that counts it.
- `automation_people`: everyone in an automation, with `person.started_at`, `person.first_replied_at`, `person.interest_at` and `person.list`.
- `automation_results`: opportunities, meetings and wins with the automation they count for, `result.channel` (email, text or call) and `result.list`.
- The ready-made numbers `automation_people.started`, `.answered` and `.interested` are the tiles of the Stats tab.

`range` is a name from the date menu (`30d`, `month`, `last_quarter`, `all`) or two days as `2026-01-01..2026-03-31`. `GET /reports/overview?range=` takes the same names. A widget that cannot be worked out comes back with `error`, in words for the owner. `POST /dashboards` with the `id` of a deleted one brings it back.

## Knowledge (`server/routes/knowledge.ts`)
| Route | Returns |
|---|---|
| `GET /knowledge?agentId=` | `KnowledgeView[]`. With an agent: its own and the company's |
| `POST /knowledge` `{ kind, title?, body?, config?, agentIds? }` | `Knowledge`. Links, files and repositories are read in the background, `status` says how far |
| `PATCH/DELETE /knowledge/:id`, `POST /knowledge/:id/sync` | `Knowledge`. Removing one empties its `agentIds`. It is gone for good a day later, and until then a `PATCH` with `agentIds` brings it back |
| `GET /knowledge/search?q=&agentId=&company=1` | `KnowledgeHit[]`: the pieces a question finds, for everything, one agent or the company. Up to four from notes, pages and files, then up to two from code |
| `GET /knowledge/:id/pages?search=` | `{ path, title, size }[]` |
| `GET /knowledge/:id/page?path=` | `{ path, title, text }` |
| `GET /knowledge/github` | `{ connected, login, macAvailable }` |
| `POST /knowledge/github/connect` `{ mode: 'mac' }` or `{ mode: 'token', token }`, `POST /knowledge/github/disconnect` | same |
| `GET /knowledge/github/repos?search=` | `{ name, private, description, updatedAt }[]` |
| `GET /knowledge/github/folders?repo=` | `string[]` folders at the top of the repository |
| `POST /knowledge/search/connect` `{ key }`, `POST /knowledge/search/disconnect` | `ConnectionCard[]`. The Perplexity key that AI research searches with, tried with one quick search and kept encrypted. Owner, with the password again |

A public repository needs no connection: `repo` is `owner/name` or any address on github.com. Of a link with the pages below it, only the newest version and the main language of a page are read. A Google Docs, Sheets or Slides link is read as text when everyone with the link may see it. `error` on a source that is `ready` is a note for the owner, not a failure.

`server/services/knowledge.ts` exports `companyKnowledge()`, `agentKnowledge(agentId)` (text for the prompt), `knowledgeFor(...questions)` (the same for a prompt without tools: `notes` and what was `found`), `taggedKnowledge(key, question)` (one source by its tag) and `searchKnowledge(query, { agentId?, companyOnly?, only?: 'text' | 'code', sourceId?, limit? })`.

**Every AI call knows what the company knows.** `askText` and `askJson` add it by themselves: the short notes, and what fits the last 1,000 characters of the prompt from the longer notes, pages and files. `knowledge: [...]` gives other questions to look for, `knowledge: false` leaves it out. That is only for work on a text that is already there, such as taking an email apart or naming a chat. Agents, Ask AI and AI research look things up themselves with `search_knowledge` and `search_code`. A step of an automation leaves it out with `includeKnowledge: false`, and missing counts as true.

**Every source has a tag**, `{{knowledge.<key>}}`, with the key from its title. `tagKeys` of a `KnowledgeView` has all of them, the newest last. A new title adds one, and the older ones go on working. A source without stored keys gets one worked out when it is read, so no record changes with an update. The tags are filled in `renderPrompt` and nowhere else: a source of up to 30,000 characters goes in whole, a longer one with the parts that fit the text around the tag. In a message to a person they stay blank, and `deletedThings` says so before the automation is turned on.

## Find leads (`server/routes/leads.ts`)
Types are in `shared/leads.ts`.

| Route | Returns |
|---|---|
| `GET /leads/sites`, `PUT /leads/sites` `{ sites: { id, name, url }[] }` | `LeadSite[]`, with whole addresses |
| `GET /leads/sites/check?url=` | `{ embeddable, reason? }`: whether the site lets itself be shown inside another page |
| `GET /leads/frame/:id` | An empty page around a site that allows it, with rules of its own, so the CRM's own rules stay strict |
| `POST /leads/files?name=&site=` raw body | `FileRow`, kept in the folder "Lead exports". 422 `code: 'not_people'` when there are no people in it. The same file twice gives the first one back |
| `GET /leads/files` | `LeadExport[]`, newest first: rows, columns, who is already here, who may not be emailed, and which `automations` they were added to |
| `PATCH /leads/files/:id` `{ seen }`, `DELETE /leads/files/:id` | `{ ok: true }` |
| `GET /leads/downloads`, `POST /leads/downloads` `{ on }` | `{ on, folder, problem }`. Watches the Downloads folder for new CSV files |
| `GET /leads/app` | `{ mac, built, inApp, unread, awake }`. The Mac app asks this for its badge, and to know if this Mac may sleep. The first workspace adds up all of them |
| `GET /leads/app/sites` | `string[]`, the ids of the lead platforms of all workspaces. The app removes the sign-ins of any other. 503 when one workspace does not answer, and then nothing is removed |
| `POST /leads/app/open` | `{ ok: true }`. Opens the `Homou.app` in this folder, or the `CRM.app` from before it had that name |

A file is handed on by address: `/workflows/new?file=<id>` and `/contacts?import=<id>`. `emailStatusOf(row)` reads what its columns say about an address, whatever the platform calls them.

## Accounts and page work (`server/routes/accounts.ts`, `server/routes/leads.ts`)
Sites the owner is signed in to, for AI research. Types are in `shared/accounts.ts`. The list is the setting `accounts`, the sign-ins stay in the desktop app. The live topic is `accounts`.

| Route | Returns |
|---|---|
| `GET /accounts` | `Account[]`, for whoever may do automations. The other `/accounts` routes are for owners |
| `POST /accounts` `{ id, name, url }` | `Account[]`. `id` is from `newAccountId()`, with the workspace in it for all but the first, and 400 for one of another workspace. `url` is a public https address. Counts as signed in |
| `POST /accounts/:id/in` | `Account[]`. Signed in again, so who waits for it goes on |
| `DELETE /accounts/:id` | `Account[]`. The app then empties its sign-in |
| `GET /accounts/waiting` | `ResearchWaiting \| null`, for the bar at the top. `why` is `signed_out`, `resume`, `away` or `going`, in that order. `going` comes once people really go on, and stays while one of them does, an hour at most. `resume` and `going` only come from the computer that does the work |
| `POST /accounts/resume` | `{ people }`: who waited with "Go on by itself" off goes on |
| `GET /leads/app/pages?in=&now` | `PageNews` `{ job, gone, some, others }`, for the desktop app, only at the computer itself, as is the next one. Waits up to 50 seconds for a job, and answers at once without any account or with `now`. `gone`: accounts removed on purpose. `in`: the id of another workspace. Without it it is about the first one, and `others` names the rest. 404 for an id nobody has, 503 `away` while the CRM moves or the online one does not answer |
| `POST /leads/app/pages/:id?in=` `PageAnswer` | `{ ok: true }` |

- A job is `{ id, run, account: { id, url }, do: 'open', url }` or `do: 'scroll'`. The answer is `{ url, title, text, links, signedOut }` or `{ problem }`.
- The computer is there while such a request is open or ended under 10 seconds ago, or a job it took has no answer yet. A job nobody took for 60 seconds is a problem, and so is one without an answer for two minutes: the app opens the pages of all workspaces one after another.
- Each workspace has accounts, a line and people who wait of its own. The app keeps one request open for each. At home the first one passes `in` on (`pages` and `page` under `/inside`).
- `askPage` (`server/services/pages.ts`) keeps private addresses (`PRIVATE_PATH`) and other sites closed: what is asked for, what comes back and the links in it.
- The app only asks the server on its own computer. While the CRM is online that one passes both on, to `GET /api/host/pages` and `POST /api/host/pages/:id`, with the workspace in `x-homou-workspace`, and learns from `others` which ones were added there.

## Workspaces (`server/services/workspaces.ts`, `server/host/front.ts`, `server/host/threads.ts`)
Each one is the whole CRM once more, with a database, files, team and connections of its own. The first one has the addresses, files and cookies it always had. Any other has an id of 8 characters (`WORKSPACE`), lives under `/w/<id>/` and keeps its data in `workspaces/<id>` of the data folder. The folders are the list.

- `front.ts` stands in front of the first one, takes `/w/<id>` off and passes the rest on. So inside a workspace `c.req.path` is the same as ever, and no route or right knows of it. What comes back from Google finds its workspace by `state` or `ticket`, which start with `<id>.` (`forHere`), so one address at Google serves all.
- `threads.ts` runs each of the others as a thread with ports and an environment of its own, and starts it again when it falls. While the CRM is online none of them runs, and `/w/<id>/` leads to the same address there.
- Online the same is done by whoever hosts them (`host/cloudflare/worker.ts`, `host/vercel/front.ts`). Services know neither threads, objects nor programs, only `keeper`, `ask` and `others` from `server/lib/inside.ts`.
- In the browser every address goes through `at()` and is read with `here()`, and every key of the browser's storage, a lock or a channel through `own()`, all from `web/src/lib/place.ts`. `tests/workspace-screens.test.ts` finds one that does not. Links of the router need nothing.
- A change carries `x-crm-in`. 409 `other_workspace` when it is for another one, such as from a page that was open for long.
- 404 when there is no such workspace, 503 `workspace_away` while it starts, 503 `workspace_shut` when its data cannot be opened.

| Route | Returns |
|---|---|
| `GET /workspaces` | `WorkspaceView[]`, the first one first, only those I am in. Topic `workspaces` |
| `POST /workspaces` `{ name }` | `{ id }`. Only the first person. The new one gets the name, the first person with their login, time zone and currency, and no connection. It works online as well. 409 `no_room` on the free plan of Cloudflare, `moving` while the CRM is about to go online |
| `GET /workspaces/leaving` | `LeavingView` for this one: whether it is the only one, what stops it, who takes its place, what outside is taken down and what stays and may cost money. Only the first person |
| `POST /workspaces/delete` `{ confirm, anyway? }` | `{ startsAgain, heir }`, both null unless it was the first one. Deletes this one. No API token can. `confirm` is its name. 409 `only_one`, `in_use` for the first one while hosting or Supabase is connected, `moving`, and `left_behind` when something outside could not be taken down: nothing was deleted then, and `anyway` goes on without it. Only the first person |

**Deleting one** (`server/services/delete-workspace.ts`). First it takes down what it has outside, with the keys it still has (`take-down.ts`): websites, domains, booking page, Twilio settings, mailboxes and the ChatGPT sign-in. Numbers, domains and a registration stay in the accounts of the owner.
- **Any but the first:** the first one empties its part in Supabase, which keeps the empty tables, writes down `workspace_gone:<id>` and takes the folder or the online place away. That setting is the point of no return. It syncs, goes online and comes home, and after going back to a backup it is as today (`TODAYS`, `keepDeletions`). `bringHere` never brings such a workspace back, and another computer takes its own down and away (`removeGone`, every minute), unless somebody there took it into use again before hearing of it (`isUsed`). Online `OnlineState.gone` tells the computer, and `sweepGone` takes the old folders away before anything opens. A downloaded copy brings one back.
- **The first one** holds the hosting, Supabase and the list of the others, so hosting and Supabase have to be disconnected before, Supabase on every computer. Then the oldest other one that answers takes its place: `heir` in `online.json`, and at the next start `moveIn` in `server/host/work.ts` deletes the files of the first one and moves those of the other there. Cut off anywhere, the next start goes on. It remembers its old id as `workspace_was`: what it has at Cloudflare keeps that name (`own()` in `cloud-setup.ts`), and `/w/<old id>/` leads to it at home. `workspace_gone:<old id>` is `'moved'`, so it is not there twice.
- **What the first one left in Supabase** stays there after disconnecting. `supabase_left` and `supabase_dead` say which data that is, by its epoch. Connecting the same project again empties it first and never offers it, unless another computer was still on it.
- **A downloaded copy** of a first one that was deleted cannot take the place of the one that is first now: 409 `other_workspace`. A new computer takes it.

**What they say to each other** goes over `ask(workspace, what, body)` (`server/lib/inside.ts`) to `POST /inside/*`, with the header `x-homou-inside`, a code made from the key of this computer. Without it: 404. It runs as the CRM itself, before the door, and is no route for a screen. `others()` is the list of the other ones. It is empty with one workspace, and then nothing is asked.

**One login.** Whoever has the same email in two workspaces has the same id, password, six digits and session in both. Each keeps a copy, and a change is passed on (`tell`, `hear`). What could not be told waits in the setting `held_logins`. The password, the digits and the email each have a time of their own in `member_logins`, and nobody takes over what is older than what they have. Role, rights and status belong to each workspace alone.

- Signing in works at the address of any workspace. The first one counts the tries and checks for all, also when a password is asked for once more (`POST /me/prove`).
- The same email alone opens nothing. Somebody with a login elsewhere is in at once only under Workspaces in their details, where the person is picked and not the address, and only when whoever adds them is the first person, or may give them a link in a workspace where they are active (`vouches`). Added by email they are invited like anybody new, nothing says that they are known, and their link asks for the password they have instead of a new one. So whoever took an address first has no link, and whoever has the link needs the password.
- The right person may not know that password, because somebody else took their address. Then the first person makes a link for a new password in the workspace where that login is active. It ends every session, and then the invitation works.
- Somebody who is brought back gets the login they have elsewhere only when its password is from before they left. Otherwise they are invited, with a link as above.
- One address, or one link, is used by one at a time: `claiming()` holds it in the first workspace meanwhile. 409 `busy` for the other.
- A link, "that was not them" and another email for somebody are only for whoever may do that in every workspace that person is in. Otherwise an admin of one could get into another. 403 `no_right` then, which names no workspace the asker is not in.
- Pausing or removing somebody ends it here and nowhere else. Signing out and a new password count everywhere.

**Shared outside.** Cloudflare, Twilio and Google accounts can be the same in two workspaces. What the CRM makes there has a name for each, and `usedElsewhere()` says what another one uses, so none takes something away from another. A registration for US texts belongs to the workspace that made it or found it first, and no other one shows it or takes a number out of it: 409 `taken`. Supabase is one project for all, see below.

## The desktop app (`desktop/`)
There are two. The one people download has everything inside: `npm run app:build` makes it, `docs/RELEASE.md` says how it gets out, and `inside.ts` holds what only it does: updates, the icon that stays, opening with the computer, taking data along. `serve.ts` runs the usual server in a process of the app with `CRM_APP=1`. `CRM_APP_DIR` says where it keeps everything.

`npm run app` makes `Homou.app` for the CRM in this folder, `npm run app:dev` runs it without that. It is only a window: `server.ts` starts the usual server with the computer's own node, `sites.ts` holds the lead platforms, each a browser view with its own storage, and `main.ts` holds the window and checks everything a page asks for. The page talks to it through `window.crmApp` (`AppCommand` and `AppNews` in `shared/leads.ts`). `{ do: 'dictate', on }` starts and stops the dictation of the Mac in the box with the cursor, and `dictates` says whether the app can. A platform lies on top of the page, so nothing of the CRM can cover it: `web/src/features/leads/platform-view.tsx` puts a picture in its place while a menu or dialog is open. `CRM_PORT`, `CRM_DATA_DIR` and `CRM_WEB_PORT` (screens from `npm run dev`) work here too.

A link with `target="_blank"` to an address under `/api` opens in a small window of the app, because the normal browser is not signed in when the CRM runs online. It has no `window.crmApp`. `/api/google/` and everything else goes to the normal browser. Electron reports `did-fail-load` with -3 when a page turned out to be a download, and that is no failure.

**Accounts.** `window.crmApp.accounts` says that the app can read signed-in sites. Signing in uses the view of the lead platforms, with an id that starts with `account-` and storage of its own (`persist:<id>`), and a CSV downloaded there is no lead export. Three commands more, also while the CRM is online: `{ do: 'close', id }`, `{ do: 'signed-in', id }`, which answers `{ in, url }`: whether the view is past the sign-in, and the origin it stands at now, and `{ do: 'forget', id }`, which empties a sign-in at once, for a new account that is not saved after all. `pages.ts` asks `/api/leads/app/pages` for work and reads each page in a hidden window, one for each run and account. It only opens and scrolls, never leaves the site of the account, leaves out the boxes with messages, chats and notifications that lie over a page (`CHATS`), and closes 2 minutes after its last job. The computer stays awake from a job until 5 minutes after the last one.

## Ask AI additions (`server/routes/ai.ts`)
| Route | Returns |
|---|---|
| `POST /ai/chat` also takes `model?` (a `ModelChoice`), `fileIds?: string[]`, `replaces?` (the last question, which this one takes the place of), `effort?` (`low`, `medium`, `high`, `xhigh`) and `rush?` (faster, for twice the price) for models that have them in `GET /ai/models` | as before, plus the event `open` `{ path }` when AI takes the owner to a screen |
| `GET /ai/threads?search=` | `{ id, title, pinned, updatedAt }[]` |
| `PATCH /ai/threads/:id` `{ title?, pinned? }`, `DELETE /ai/threads/:id` | `{ ok: true }` |
| `POST /ai/threads/:id/restore` | `{ ok: true }`. Undo for a delete, for 10 minutes |
| `GET /ai/screen?path=` | `{ label, ideas }` |
| `POST /ai/listen` `{ audio, mime, seconds }` | `{ text }`, what was said. `audio` is a recording in base64 (webm, mp4 or ogg, up to 5 minutes and 5 MB). It goes to the company in `listens` of `GET /ai/models`: OpenAI, else Groq, and only with an API key. Counts for the limit per month, by `seconds` or by its size, whichever is more. The recording is not kept, and the log only says what it cost |

What is on screen is described on the server from the address alone, in `server/ai/screen.ts`. A feature adds its own screens with `describe(pattern, fn)`. `fn` gets the parts of the address and the query, and returns `{ label, text, ideas? }`, a string, or null: `describe('/workflows/:id', ({ id }, query) => ({ label: w.name, text, ideas: ['Which email gets the most replies?'] }))`. Call it from `tools-<feature>.ts`. `GET /ai/screen?path=` returns `{ label, ideas }` for the chip and the suggestions.

## Supabase (`server/routes/sync.ts`, mounted at `/supabase`)
Types in `shared/sync.ts`. The CRM keeps working on its own SQLite file. `server/sync/` keeps a Supabase project in step with it, in both directions.

| Route | Returns |
|---|---|
| `GET /supabase/status` | `SupabaseStatus` |
| `POST /supabase/projects` `{ token }` | `ProjectList`. The token is used and never saved |
| `POST /supabase/projects/new` `{ token, name, organization, region }` | `Project`. Only from a click next to what it costs |
| `POST /supabase/look` `{ token, ref }` | `ProjectLook`. Changes nothing |
| `GET /supabase/sql` | the SQL that sets a project up, as text |
| `POST /supabase/connect` `{ token, ref, keep?, confirm? }` | `SupabaseStatus`. 409 `has_crm` with `data: FoundCrm` when there is one already and `keep` is not set. `keep: 'mine'` needs `confirm: 'replace'` |
| `POST /supabase/token` `{ token }` | `SupabaseStatus`. The same project again, for a new key or lost tables. A newer version needs none, unless the project was connected before the CRM could renew its functions by itself |
| `GET /supabase/compare`, `POST /supabase/choose` `{ keep, confirm? }` | when the two sides no longer belong together |
| `POST /supabase/sync` | `SupabaseStatus` after a round |
| `POST /supabase/work` `{ here? }` | `SupabaseStatus`. Moves the sending and the automations to this computer. `here: false` takes the wish back |
| `POST /supabase/disconnect` | `SupabaseStatus`. The data stays on both sides |

`projects`, `look`, `connect`, `token` and `disconnect` are for the first workspace. In another one they answer 409 `shared`. With several workspaces these and `choose` in the first one are only for the first person, because the data of all of them goes along. 403 `no_right` for any other owner.

What to know when you change something:
- **Tables.** `server/sync/tables.ts` works everything out from `server/db/schema.ts`. A migration needs nothing else: Supabase gets it by itself at the next start. Say there if a table or column has to stay on this computer. How to change the database is in `CONTRIBUTING.md`.
- **Settings.** A setting that only means something on one computer (how far something was read) goes on the list `LOCAL_SETTINGS`. Anything saved with `setSecret` never leaves.
- **Who does the work.** `duty.mine()` in `server/lib/duty.ts` says whether this computer does it, `duty.here()` whether anything automatic may go out from here: not while automations are on hold. `every()` asks the second and `emit()` the first. A job that sends nothing by itself takes `{ quiet: true }` and goes on during the hold, one about the computer itself `{ everywhere: true }`. What has to be picked up after a restart goes through `onDuty(fn)`, because it also runs when another computer hands over.
- **Versions.** `DATA` in `server/db/update.ts` is the number of the newest migration. Supabase keeps the same number for what is in it (`crm._meta.data`), every call says which one the CRM has, and `crm._gate` lets nothing through when they differ. `ready()` in `engine.ts` brings both sides together: `convert.ts` reads Supabase into a database of the old version, runs the migrations on a copy and lays the difference aside in `crm._staged`, and `crm.sync_upgrade` puts it in. From its first call on there is only forward, and any computer with the new version can finish it.
- **`server/sync/setup.sql`** is what runs in the project. Raise `VERSION` in `server/sync/supabase.ts` with every change in it. Connected projects get it by themselves through `crm.sync_renew`.
- **Workspaces** share one project, the one the first workspace is connected to. Another one has the schema `crm_<id>` and the bucket `crm-files-<id>` (`SCHEMA`, `BUCKET`), made from the same `setup.sql` through `crm.sync_renew`, so nobody pastes a token for it. The Data API only answers for `crm`: what another workspace asks goes through `crm.sync_in`, and `rpc()` does that by itself.
  - `share()` in `server/services/sync.ts` runs in the first one, every minute and after every change. It tells the others which project it is, the key and which data to keep (`follow`), or that there is none any more. An answer to "which data to keep" reaches each of them once. Where nobody can know, that one asks on its own card (`apart: 'unsure'`).
  - Every five minutes, and with "Sync now", it asks `crm.sync_workspaces` which ones are in the project, and makes a place for those that are not here (`bringHere`). Only schemas of the CRM are on that list, and only once everything of the first upload is there (`crm.sync_complete`). One that finds no room online is named in `problem`, with what to do.
  - Which computer does the work is written down for each workspace. "Run it on this computer" in the first one goes for all.
- **A hosted copy** can use the same steps: `bringUpToDate` lets one process update while the others wait, and refuses while an older one has the database open, and in Supabase only the holder of the work does.

## Connections and their tests (`server/routes/connections.ts`)
`TOPICS` in `shared/connections.ts` is the list of everything the CRM can be connected to, by what a person wants it for, with the name, what it gives and what it costs. The page, the first-time setup, the checklist on Home, the search and `shared/needs.ts` all read it. Types are there too. `server/services/connection-tests.ts` knows how each connection is doing and what "Test it" does. Perplexity has two connections in one card, `search` and `perplexity` (`PARTS`), each with its own key, problem and test. `cardOf` puts them together for the screens, and `#search` opens the same card.

| Route | Returns |
|---|---|
| `GET /connections` | what is connected, for every screen that needs to know. `google.connected` and `google.email` are the mailbox that email goes out from, also one that is not at Google |
| `GET /connections/cards` | `ConnectionCard[]`, in the order of `TOPICS`. Topic `connections`, which `changed()` adds to everything that can change a card. From what is known already, nobody is asked. A `problem` shows as a bar above every screen (`connection-banner.tsx`), unless it is `quiet`: it passes by itself, or was never set up. A new one only has to be returned from `NOW` in `connection-tests.ts` |
| `GET /connections/needs` | `NeedStates`: `on`, `soon` or `off` for everything in `shared/needs.ts`. Topic `needs`, which only changes when one of them does |
| `POST /connections/:key/test` `{ kind?, account?, phone? }` | the cards, at once. How it goes shows up in `test`, step by step. `kind`: `check` is free. `text` and `call` go to the owner's own phone and cost money, so only a button with the price on it may ask for them |

A test makes real requests with the saved keys, belongs to nobody, counts nowhere and takes back what it made. A step from another part of the CRM goes in with `moreChecks.set('phone', () => [{ title, run }])`.

## What something needs (`shared/needs.ts`)
The only words for what a part of the CRM needs, why, what it costs, how long it takes and what works without it. `NEEDS` are the things to connect or fill in, `USES` what people want to do with them.

- Server: `throw needs('booking_links')` from `server/lib/errors.ts`. The code is `not_connected` for a connection and `not_set_up` for a setting, and `data` is the name of the use or the need. `notConnected('phone')` is the same. `needs('email', { why, link })` when this case is known better: then `data` is `{ need, link }`.
- A need that is `soon` is only waiting for somebody else, unless it has a `next`: Twilio without a phone number and the Google app without an account are half set up, and every button says and leads to what is left. `wayTo(need, state)` has that button, and `wayFor(name)` on the server the link for AI.
- `showError` opens the window by itself for such an error, and for `not_registered`. Another message than the usual one is shown in it as the reason.
- Before the click: `const need = useNeed('booking_links')`, then `onClick={need.or(() => copy())}`. `<NeedsLine name>` is the quiet line, with `full` when it has to say what needs it, `<NeedNote name>` the one with a button. Both are gone once it works.
- A `{{tag}}` that comes out blank can wait for something of yours: `needOfTag(path)` says what, or null when it is about the person. `useWaiting(text)` is what a text waits for right now and `<WaitingNotes names>` says it. The message box keeps such a tag, fills it when the message goes out, and asks instead of sending while something is missing. `/messages/fill` takes `{{appointment...}}` from the next appointment of that person.
- `useGo()(name)` leads to the card and back. Meanwhile the screen that was left stays as it is, out of sight (`features/needs/screens.tsx`), so nothing typed is lost. It goes back by itself when the need is met. Whoever came for texts then hears that US phones still wait for the registration. A screen comes back with its queries as they were, so one that depends on what was just set up without its topic hearing of it takes `staleTime: 0`.
- There is no overview of its own: Settings > Connections is it. What works without anything stands on top of that page, what only works with the CRM online at its end, and where everything is kept on the Supabase card and under Settings > Data (`<Stored>`).
- `SLEEP` says what happens while the computer is off. `useSleepNote()` gives each sentence once.
- Ask AI reads the same words with `check_setup`, and hears them after a tool that failed because something is missing (`missingForAi`). Agents get neither, because what they know can end up in front of a customer.
- `<ByItself by="texts">` names what is on already and writes to real people once that is connected. An automation in practice is not in it.
- Automations: a `Problem` of `checkWorkflow` has the name of its `need`, and `link` when that is put right in another place, so the screen offers the button (`<WayTo>` in `features/workflows/needs.tsx`). Links of yours that would be blank are found before it is turned on, also when nobody is in it. Later on a step that lacks something waits: `untilSetUp` in `server/workflows/steps.ts` writes down in `state.waits` what for, `isSetUp` is asked every minute, and `state.label` is what the People tab says.

## Running online (`server/host/`, `server/routes/host.ts`)
Settings > Connections > Run it online. The CRM moves to the owner's own account at Cloudflare or Vercel, as it is, and comes back the same way. What a host has to bring is in `server/host/types.ts`.

| File | |
|---|---|
| `work.ts` | Who does the work, for the owner's computer: `online.json` next to the database, never in it, because the database moves, comes back as another one and is replaced by backups. One file for all workspaces: `pack` is how far the first one got, `others` how far each of the others |
| `move.ts` | This computer's side, one step after the other: `making`, `copying`, `opening`, `away`, and back `fetching`, `landing`, `here`. `updating` brings a new version up |
| `online.ts` | The online copy's side, one for each workspace. Nothing of the CRM is loaded before everything is there, counted and opened |
| `key.ts` | The key both sides know, and the header that says which workspace is meant |
| `pack.ts` | The whole database and every file in parts of about a megabyte. `shelf.ts` reads and writes the files |
| `update.ts` | An update of the data tried on a copy |
| `memory.ts` | How much memory the online copy has, what is on its way, and why that did not come. For a host that offers `memory`, which is only Vercel |
| `accounts.ts` | The connected accounts. Cloudflare's is the one of the booking page. Vercel's token stays in `online.json` and never goes along |
| `copy.ts` | Everything in one file, to download online and to go on with on a computer |

**All workspaces together.** They go, come back and are updated in one move, run by the first one. In the others these routes answer 409 `first_workspace`, except `GET /host`, `GET /host/copy`, `POST /host/use-copy` and `POST /host/go-on`. Every step goes through all of them, the first one always first, because it alone decides:
- Once it is open, the others are opened too. Once it has given up, the others follow. Called off counts only while it is not open yet.
- One of the others goes on by itself only when the first one runs, and then it does: it asks the first one every half a minute while it stands still. So one that did not answer when the others were opened follows as soon as it is back. An owner who lets the first one go on lets all of them go on.
- An update is tried on a copy of each. When it would do harm in one, none gets it. All of them are asked before the first one is stopped, for an update and for coming home. When one does not answer, nothing is stopped and the page says so.
- Whoever hosts them gives `online()` a way to the others (`reach`), says why no more fit (`noRoom`) and what is wrong with the place it keeps its data in (`storeTrouble`), and makes what a new one needs first (`prepare`), starts one for each with its own `CRM_WORKSPACE`, and lets nobody through to one that is not in `workspaces()` of the first, except with the key.
- What it sets there: `CRM_HOST`, `CRM_HOST_KEY` (`Plan.hostKey`, without it or with a short one everything is locked), `CRM_MASTER_KEY` (`Plan.masterKey`, opens the saved sign-ins instead of the .key file), `CRM_DOORS` (`team`), `CRM_CLIENT_IP` (the header with where a visitor is, one a visitor cannot write), `CRM_MAX_FILE_MB` (when it is less than 100), `CRM_DATA_DIR` (when there is a disk) and `CRM_WORKSPACE` (for every one but the first).
- The first one online keeps the list of the others, in its own note. It is part of `OnlineState` (`workspaces`), and the computer learns from it which ones were added there. One that was not made to the end is not in it, and is taken away at the next start.

**Never two, never none.** The old home writes down that it has given up before the new one hears that it may start. Every step can be done again. After a crash the next start goes on where it was.
- There: the online copy is `ready`, this computer writes `opening`, then says `open`. Called off in between, only the online copy knows whether it had heard, so it is asked.
- Back: the online copy is `paused`, everything is fetched and counted, it becomes `given` and never starts by itself again, then this computer writes `landing`. If an owner let it go on there meanwhile, it stays there.
- Given up: the file is read and counted first. Then the online copy is taken away, or, when the company does not let this computer, stopped for good with its key (`endThere`). While neither works and something still answers there, this computer does not start.
- Stopped for an update, and the computer never came back: after ten minutes the online copy goes on by itself with what it has. When it was being brought back, an owner has to sign in and say so. Both go by a time that is written down, because a host takes a program out of memory when it likes.
- Standing still because of the line or a full disk, this computer tries again every minute (`run`). Any other reason waits for a click.
- The key of the online copy was changed at the company: it gets the one of this computer once more (`withKey`). The `.key` file of this computer is gone: nothing can reach the online copy any more, and the page says how to go on (`keyLost`).
- `duty.asleep()` stops every job, the sync with Supabase and every route but `/health`, `/host`, `/in`, `GET /me`, `/me/prove` and `/leads/app`, which answer 503 `away`. `duty.closing` is the time before: nothing new begins, and what is going out gets there (`standStill` in `start.ts`).

| Route, on the owner's computer | |
|---|---|
| `GET /host` | `HostView`. Also online, for owners, with `online: true`. On the free plan of Cloudflare `usage` says how much of today is used up, `{ share, until }`. Once all of it is, every route answers 503 `used_up` with `data.until` |
| `GET /host/before?host=` | `HostBefore`: what is still to do or to know, how many workspaces there are, and whether email, password and code are set |
| `POST /host/vercel` `{ token, account? }`, `DELETE /host/vercel` | Connects Vercel, `HostView` with `accounts` when the token is good for several. 409 without Supabase, because Vercel has no database. Cloudflare is connected with `/cloud/connect` |
| `POST /host/begin` `{ host, memory? }` | `HostView`. `memory` in GB is one of `SIZES` in `shared/host.ts`, and the smallest one when it is left out. Only for Vercel. 409 `lacks-<id>` when a workspace is not in Supabase yet and it goes to Vercel, `shut-<id>` when one does not open, `busy` while one is being added. 409 `not_connected`, `sign_in`, `apart`, `elsewhere`, `large` or `leftover` with what to do first. Ends the first setup, or the online copy would open on it |
| `POST /host/domain` `{ name }`, `GET /host/domains` | An address of the owner's own, null takes it away. While it does not work yet, `GET /host` looks again each time. Once it does, `team_address` changes online, open pages hear `moved`, and the old address leads to the new one. This computer always asks the address the company gave, so a domain that breaks cuts nothing off |
| `GET /host/copy` | Everything as one file, for an owner online, who types their password first. With several workspaces only for the first person, because the logins in it open the others too |
| `POST /host/use-copy` | The body is that file. It is of one workspace and takes the place of that one, which comes back when it is not there any more. The others go on as they are, or, when the CRM was online, with the day of the move. `copyOf(file)` in `shared/host.ts` says which one it is of. Counted first, the old data is saved as a backup, automations wait like after going back to a backup. While the CRM is online also `?confirm=start here`, and `&gone=yes` as below |
| `POST /host/again` `{ token?, plan? }`, `POST /host/cancel`, `POST /host/back`, `POST /host/stay` | Try again, stay here, bring it back, leave it online. A `token` takes the place of one that ran out, also while everything runs. `plan`: the owner changed the plan at Cloudflare, which the online copy only hears of when it is put up again |
| `POST /host/memory` `{ gb }` | More or less memory at Vercel. `HostView`, where `memory` is `{ gb, region, next, problem }`: what it has, what is on its way, and why that did not come. Also online, in the first workspace. Only for the first person, with their password. From the computer it goes to the door at Vercel and not through the CRM, so it works when the CRM is too full to open. 409 `busy` while the CRM works and a machine of another size is starting. 502 with what Vercel says no to, or `supabase` when it is Supabase that does not answer, and then nothing has changed. `problem` goes away after an hour. Online `workspaces` is only there for the first person |
| `POST /host/remove` | Takes away what was made at the company, and what the online copy kept in Supabase. 502 when Supabase does not let it, and then it can be asked once more. Only while the CRM is here |
| `POST /host/way-in` | `{ link }` for a new password online |
| `POST /host/give-up` `{ confirm: 'start here', gone? }` | The online copy is gone for good. 409 `still_there` while it runs and cannot be stopped, 409 `unclear` when nobody answers there. `gone`: the owner looked, and it is deleted |
| `POST /host/go-on` | Online only, for an owner, when it is stopped and the computer that stopped it was silent for ten minutes. In another workspace only for the first person |

All of it is for owners. Moving, coming back, downloading a copy, changing the memory and connecting Vercel ask for the password again, like connecting any account. All but the memory write one line into the log that only owners see (`moved` or `exported`, `detail.owners`). The line of coming back is written into the database that comes back (`noteReturn`), because the one here is replaced.

What the two sides say to each other goes to the same addresses online, with `Authorization: Bearer <key>`: `GET state` `OnlineState`, `POST take` (`x-part`: `begin`, 1 to n, `end` or `cancel`), `POST open`, `POST pause`, `POST update`, `GET pack?at=`, `POST address`, `POST way-in`, and for page work `GET pages`, `POST pages/:id`. The header `x-homou-workspace` says which workspace is meant, and without it the first one is. Whoever gets a question for another one answers 503, so it is asked again. The first one says `POST new`, `POST drop` and `POST open` to the others the same way, and another one says `POST go-on` to the first, with `x-homou-beside`, so nobody takes it for the computer. Without the right key they answer 401, and a copy without a key of its own is locked altogether.

## Teams (`server/routes/team.ts`, `server/routes/in.ts`, parts in `server/routes/crm.ts`)
Types in `shared/team.ts`, what may be sent in `shared/inputs.ts`.

**Alone** means there is no second row in `members` (`alone()`). Then nothing of all this runs: the door lets the first person through before it looks at anything, `by` is null, and what needs somebody else to mean anything is not there (`usePeople`, `useTeam` and `me.team` are empty): followers, mentions, sharing out, rights, handing a call over, whose calendar to show. On the Team page you are the first line.

Whose something is works alone as well, with you (`FIRST_ID`) and nobody to choose from: `useAssignees`, `useTeamOrMe`, `PersonPicker`, `PersonFilter`, `POST /assign`, the field "Assigned to" and fields of the type `member`, `teamSteps(false)` and `teamTriggers(false)`. What you add by hand or have AI add is yours. What an automation or an agent adds by itself goes to whoever has the contact, and who gets in touch is nobody's. A task or an appointment without a person is still your time everywhere: Home, reminders, the calendar and Google, so an appointment that becomes yours is no news to anybody. `useWhose` keeps the choice made alone under a name of its own and starts with everything. Home and Reports have no such menu alone. When the first teammate comes, everything stays with whom it was, and open tasks and coming appointments of nobody become yours (`startTeam`).

Your picture is there alone too: under My profile, and at the bottom of the menu once you have one. A number can be yours all the same (`memberId` in the lines), which changes nothing about who rings and what callers hear until there is a second person. An invitation that was never used is really deleted when it is taken back, and then it is alone again.

**Pictures.** The logo of the business is `logo` in `GET /account`, a small data URL that everybody gets, or empty for ours. It is a setting of its own, so `getAccount()` stays small. An admin changes it with `PATCH /account`. A person's picture is a file in the folder `Profile pictures`, named by `photoId`, which everybody in the team may open whatever else they see. When `photoId` changes, `PATCH /me` deletes the one from before, if it is theirs and in that folder.

**People.** A row in `members`. Nobody who joined is ever deleted, only `left`. The first person always has the id `owner` (`FIRST_ID`), and no row before there is a team. Their name, email, phone and signature stay in the setting `account`. So names are never read with SQL: `memberOf(id)`, `team()`, `nameOf(id)`.

| Column | Means | Null |
|---|---|---|
| `assigned_id` | whose it is | nobody's |
| `member_id` | who did it, or whose it is when it is personal | the first person, or the CRM itself. Of a list, a template or a dashboard: everybody's. Of a mailbox: the team's |
| `with_ids` (appointments) | the others of the team in a meeting | |
| `mention_ids` (messages, notes) | whom it names with @ | |
| `edited_id`, `edited_at` | who saved the whole of it last | |

### The door (`server/lib/door.ts`)
In front of every route, so no service has to think of it. Two ports: `home` (4747) is for whoever sits at this computer and never asks. `team` (`CRM_TEAM_PORT`, else two more, 4749) always asks, and is only open while somebody besides the first person is `active` or `invited`. Which one it is comes from the port and never from anything that was sent. With an address on the internet (`teamAddress()`) both ask. In this order:
1. `403` for a request that somebody passed on to `home`, and for a name that is not this door's.
2. `401 signed_out` without a session, with `data.at` when the session is good in another workspace. Sessions, role, rights and status are read anew every time.
3. `409 looking` for a change while looking at it as somebody else.
4. `403 no_right` when the line of the route in `server/lib/rights.ts` or `lacks()` says so. A route without a line is refused, and `tests/rights.test.ts` fails.
5. `403` for an API token, when it may not do this at all (`no_right`) or has to ask first (`approval_required`). See "Personal API tokens".
6. `404` when any id in the address, the query or the body is one they do not see, however deep.
7. `403 prove` for a route marked `prove`, where an account is connected or disconnected, a token is made or the CRM moves, unless they typed their password in the last 15 minutes. `api` in the browser asks for it and sends the same request again, so no screen has to think of it. Closing that window is the code `cancelled`, and `showError` says nothing then.
8. Then the service. A GET, and a POST marked `look` or `asks`, reads through the filters in `server/db/eyes.ts`. A change sees everything: services that tidy up by what they find would do harm otherwise.
9. An answer to a change that holds something they do not see becomes `{ ok: true, gone: true }`, or `code: 'hidden'` when it failed. `api` in the browser turns `gone` into an error with that code, so nobody takes it for the record.

`visitorOf(c)` tells a route who it is: `{ person, as, door, sessionId, apiToken, still() }`.

**A new route** needs a line in `LINES`. A POST that only reads gets the mark `look`, one that connects or disconnects an account `prove`. A POST that shows a person and is not marked gives them away in words the door cannot see. **A new AI tool** needs a line in `TOOL_LINES`. **A new table** needs one in `RULES` and `STAYS` (`server/db/eyes.ts`). `tests/net.test.ts` walks all of them as a teammate who sees only their own.

### Who is behind it (`server/lib/bus.ts`)
`currentActor()` has `by` (the person, however far it went), `eyes` (what they may see) and `looks` (whether reading is filtered right now).
- `runAs({ actor, depth }, fn)` keeps all three. `asCrm(fn)` drops `eyes` and `looks` and keeps `by`: for a look that decides something, such as free times, a daily limit or what was spent this month.
- Event handlers, `changed()` and `onTopics` always run like that. `CrmEvent` has `by`.
- `asSeen(fn)` is the other way round, for a change that finds its records by a filter, a name or "whoever is next". The door only checks ids, and a change sees everything, so without it a limited person reaches everybody.
- `seesAll(ids)` (`server/db/index.ts`) is for a service that finds somebody by an address or a name. The door only knows ids.
- What is made says who made it: `memberId: currentActor().by`.

### Names to use
| From | Name |
|---|---|
| `services/members.ts` | `alone()`, `firstPerson()`, `memberOf(id)`, `team()`, `acting()`, `nameOf(memberId)`, `isHere(p)`, `isAdmin(p)`, `can(p, right)`, `noRight(right)`, `eyesOf(p)`, `lite(p)`, `assertOwn(row)` |
| | `who(w: Who, ids): string[]`, `sharesOf(people)`, `giveTo(g: Give, listId, ids): string \| null` (takes the turn, so call it in the transaction of the giving), `personForNew(direct?, rule?)` for everybody who comes in by themselves, `newContacts()` |
| | `isAway(p, now?)`, `inHours(p, now?)`, `wants(p, kind, way)`, `forMe(filters)`, `whoseOnly(column, who)`, `savePerson(id, patch)`, `startTeam({ mainMailbox, mainId, calendars })` |
| `services/activity.ts` | `notify(title, { to?: Who \| ids, kind?, about?: contactId, group?, who?, link?, body? })`, `markSeen(link, everybody?)`, `readNotices(id?)`, `takeBack(group, link)` |
| `services/speaker.ts` | `speakerFor({ contactId, channel, as?, picked?, threadId? }): SpeakerAnswer` |
| `services/turns.ts` | `nextPerson(listId, people, options)` |
| `services/assign.ts` | `assign(input)`, `checkAssign(input)`, `undoAssign(id)`, `followersOf(contactId)`, `follow(contactId, ids, why)`, `unfollow(contactId, id)`, `letFollowersGo(contactId)` |
| `services/leave.ts` | `HOLDS`, `has(id)`, `leave(id, how, by)`, `finishLeaving()`, `bringMemberBack(id, by)`, `inPlaceOf(settings, from, people)`: the same settings with somebody else in the place of one person |
| `services/audit.ts` | `note(what, { about?, detail? })`, `teamLog(q)`, `forgetOld()`. Whatever connects or disconnects an account says so: `note('connected', { detail: { name } })` |
| `services/phone-numbers.ts` | `numberOf(memberId)`, `ringPlan(number, now?): { groups, address }`, `keptHours(now?)`: the hours that phones go by, kept at Twilio as `HOURS_<short>` so they are right with the computer off, except on days off and while somebody is away. They are saved before a number names them and taken away after, and `ringPlan` looks at the clock itself for hours that Twilio does not have, `byHand()`, `numberFor(contactId, by, wanted?, me?)`, `usualNumber(contactId, by, me?)`, `personOf(number)`, `setWhose(number, patch)`, `textsPass(number)`. Without `me` it is the rule from before there was a team |
| `ai/whose.ts` | `asking()`, `payerOf(agent, by)`, `inTheirName(id, looks, fn)`, `toMaker(memberId)` |
| `services/mailboxes.ts`, `booking.ts`, `context.ts` | `mailboxOf(memberId): { id, email } \| null`, `bookingLinkOf(memberId)`, `personRecord(p)`, `buildContext(ids, writer?)` |
| `lib/settings.ts`, `lib/address.ts` | `getPref(name)`, `setPref(name, value)`, `teamAddress()`, `pageFor(path)`, `clientIp(c)`, `isSecure(c)` |
| `ai/use-as.ts` | `useAs(tool, args, ctx?)`: the only way a tool runs |
| `web/src/lib/queries.ts` | `useMe()`, `useTeam()`, `useTeamOrMe()`, `useWhose(screen, preset): { value, setValue, who }`, `TEAM_DOOR`, `ME` |
| `web/src/components/app/person.tsx` | `usePeople()` and `useAssignees(): { team, me, by, nameOf, callIt }`, `PersonAvatar`, `PersonName`, `PersonPicker`, `PeopleSelect`, `PeopleShare`, `sharesAddUp`, `PersonFilter` |

### Yourself, for everybody
| Route | Returns |
|---|---|
| `GET /me` | `MeNow`: who you are, what you may do, everybody else, `lookingAs`, and `hasPassword`. Topic `me` |
| `PATCH /me` `meInput` | `Me`. A new phone switches `ringPhone` off. 409 `duplicate` for an email somebody has |
| `POST /me/prove` `{ password? }` | `{ ok }`. The password typed again, for everything that answers 403 `prove`. Without one it only says whether it is needed, for what cannot ask by itself, such as the window of Google |
| `POST /me/password` `{ old?, password }` | `{ ok }`. `old` is asked for unless it was typed in the last 15 minutes |
| `DELETE /me/own-phone` | `{ ok }`. Calls do not ring my own phone any more. Only an owner switches that on (`ringPhone` under `PATCH /team/:id`) |
| `POST /me/code` `{ code? }` | without: `{ secret, link }` for the app on the phone. With: `{ codes }`, eight for a lost phone, shown once |
| `DELETE /me/code` | `{ ok }`. 400 once the CRM can be opened from other computers: then everybody needs it |
| `GET /me/devices`, `DELETE /me/devices/:id` | `{ id, device, seenAt, here }[]`, in all workspaces. `:id` may be `others` |
| `GET /me/workspaces` | `PersonWorkspace[]`: the workspaces I am in |

### The team, for admins
| Route | Returns |
|---|---|
| `GET /team` | `MemberView[]`, for members `MemberLite[]`. Topic `team` |
| `POST /team` `addPeopleInput` | `{ added: { id, link }[], known: string[] }`. The person exists at once. `link` is null while nobody else can open the CRM. With a login from another workspace they join with it, see "One login". 409 `busy` while somebody else adds the same address. `mainMailbox` is asked once, when the team begins |
| `PATCH /team/:id` `personInput` | `MemberView`. Only an owner makes or changes owners and admins, nobody their own role, nobody gives a right they do not have, only an owner switches `ringPhone` on. The first person's email and password link are nobody else's, not even another owner's |
| `POST /team/:id/link`, `DELETE /team/:id/link` | `{ link }`, once. It ends the one before, and one for a new password ends those from other workspaces too. `DELETE` answers `{ ok, removed }`: `removed` when they never joined and had nothing, 409 `has_things` otherwise |
| `POST /team/:id/link/email` `{ link }` | `{ ok }`. Emails a link that was just made, from the main mailbox. It may be one to another workspace, which checks it. Only ever on a click |
| `GET /team/:id/workspaces` | `PersonWorkspace[]`: of the workspaces I am in, which ones they are in, and `mayAdd` where I may add them |
| `POST /team/:id/workspaces` `intoWorkspaceInput` | `{ workspaces, link }`. The same person there too, who can open it at once. The other workspace checks what I may do. `link` when they still need one, also to join with the login they have |
| `POST /team/:id/not-them` | `{ link }`. Somebody else used the link: that person is out, and there is a new one |
| `POST /team/:id/pause`, `POST /team/:id/resume` | `MemberView` |
| `GET`, `POST` `{ to }`, `DELETE /team/:id/cover` | What waits for somebody who is away, giving it to others, and giving back what is not finished |
| `POST /team/take-unassigned` | All contacts of nobody are yours |
| `GET /team/:id/has` | `Has`, counted before somebody is removed |
| `POST /team/:id/leave` `leavingInput` | `{ clashes }`: how many meetings are at a time when whoever has them now has another one. Without `to` their contacts, companies, open opportunities, tasks and coming meetings belong to nobody afterwards. What they won and finished keeps their name. Settings that name them then name nobody, or keep the name where an empty list would mean anybody. The window sends whoever removes them for those (`split.named`). Only this workspace. Password typed lately. Never the first person and never oneself |
| `POST /team/:id/back` | `{ back, left, link }`. `left`: what somebody changed since and stays. `link`: they need a new one to sign in, also when the password they have in another workspace is newer than the day they left. After 30 days they come back without their things |
| `POST /team/:id/look`, `DELETE /team/look` | See it as. A cookie, only towards a smaller role, only reading, and nothing personal of theirs. `by`, `me` and `mine` are theirs meanwhile |
| `GET /team/settings`, `PATCH /team/settings` `{ newContacts?, asked? }` | `TeamSettings`. `ask` holds what is asked once: who rings on numbers that have nobody, and how many contacts belong to nobody |
| `GET /team/log?who=&what=&before=` | `TeamLogLine[]`. `what`: one or more of `AuditWhat`, with commas. The screen puts `GET /activities?hand=true&by=&before=&skip=` in between: what somebody did by hand, up to that moment, without the first `skip` of it |

### Getting in (no sign-in needed)
| Route | Returns |
|---|---|
| `POST /in/password` `{ email, password }` | `{ ok }` with a session, or `{ code: true }` with a cookie for half a sign-in. 403 `no_code` online when the six digits are not set up yet: only a new link leads there. `at` when they belong to another workspace: the address to go to |
| `POST /in/code` `{ code }` | `{ ok, at? }` |
| `POST /in/link` `{ token }` | `{ kind, name, business, email }`, without using it up. When they have a login in another workspace also `has: true`, `signedIn` (this browser is signed in as them) and `by`, whom to ask when they do not know the password. 410 `used` when it does not work any more, with `data.by`, whom to ask |
| `POST /in/accept` `{ token, password?, email? }` | `{ ok }` with a session. `email` when `/in/link` had none. After `has` without `password`, once they signed in with `/in/password` and `/in/code`: they are in here with the login they have. 401 `sign_in` before that, 403 `other` when somebody else is signed in, 409 `has_login` for a new password. Online every route but `GET /me`, `POST /me/code` and `POST /me/prove` answers 403 `no_code` until the six digits are set up |
| `POST /in/lost` | Only at the computer itself: `{ file }`, a page in the data folder that leads to a new password for the first person |
| `POST /in/email/:mailboxId` | For Resend and an Email Worker at Cloudflare. The body is the email as `message/rfc822`, JSON `{ from, to?, cc?, subject?, text?, html?, message_id?, headers? }`, or an event of Resend. Needs the signing secret of the mailbox, as `X-Homou-Webhook-Secret`, `Authorization: Bearer` or the signature of Resend. `{ ok, status }`: stored, partly (its files could not be saved), duplicate, bounced, unsubscribed, noted or ignored. The Email Worker forwards everything that is not `stored`, because Cloudflare keeps no email. 401 without the secret, 404 when the mailbox has none, 502 when the email cannot be fetched at Resend, which then sends the event again |
| `POST /in/out` | `{ ok }`, signed out of every workspace, and the browser forgets what it kept |

Wrong tries answer 429 `wait` with `data.until`. `services/sign-in.ts` says in which order.

### Whose things are
| Route | Returns |
|---|---|
| `POST /assign` `assignInput` | `{ given: Record<memberId, number>, undoId \| null, opened, gone }`. Contacts, companies, opportunities, tasks, appointments or conversations, to one person, several in turn, or nobody. `also`: their open deals and tasks that had the same person go along, and for a contact of nobody the first person's tasks. `onlyFree`: 409 `taken` when somebody has it by now. Taking what nobody has needs no right |
| `POST /assign/check` | `{ given, automations }`. Changes nothing. Giving something away by hand starts no automation unless `automations` is true |
| `POST /assign/:id/undo` | `{ back, left }`: what nobody changed since goes back |
| `GET /contacts/:id/followers` | `{ id, why, endsAt }[]`, for everybody who sees the contact |
| `POST /contacts/:id/followers` `{ ids }`, `DELETE /contacts/:id/followers/:memberId` | `{ ok }` |
| `GET /calendars/:id/slots?who=<ids with commas>` | Only times when all of these teammates are free. `GET /calendars/rules` has `people`: when each of the team works. `GET /appointments/google` says `memberId`, whose calendar it is in |
| `GET /calendars/:id/why?at=` | `{ memberId, why }[]`: why a time is not offered, person by person. Somebody's own event is only "Busy" |
| `GET /speaker?contactId=&channel=sms\|email\|voice&threadId=&picked=` | `Speaker`, or `{ nothing }` when there is nothing to send from |

**Only looking.** The right `write` is on for everybody. Without it `changes()` in `rights.ts` refuses every request that changes something, apart from what is about nobody but themselves: `/me`, `/tokens`, `/prefs` apart from what the team has together, `/notifications`, their chats with AI, what they have read and put aside, their picture. `can()` says no to every other right but `LOOKING_RIGHTS`, and only the AI tools marked `look` in `TOOL_LINES` are there. Calls do not ring for them, and "everybody" in what is shared out leaves them out.

**Pipelines for some.** `people` on `POST` and `PATCH /pipelines/:id`, only from an admin: who sees it, null is everybody. It is kept in the setting `pipeline_people`, which `db/eyes.ts` reads. For the others the pipeline, its stages and deals, and notes, files and lines of the timeline about those deals are not there, whoever has the contact or the deal. A task about one is only there for whoever has it or wrote it.

**Comments.** `PATCH /messages/:id` `{ body, mentionIds?, again? }` by whoever wrote it, `DELETE /messages/:id` also by an admin, both only for a comment. It says "Edited" in `error`, which is the remark next to the time. Whoever is named for the first time hears of it.

**Other hours on one day.** A line of `daysOff` with `hours` is a day with other hours instead of a day off. They count for booking also when the type is closed that day, and for calls and what is shared out. `hoursOn(p, at)` says when somebody works.

**New fields.** `assignedId` on contacts, companies, opportunities, tasks and appointments. `withIds` on appointments. `team`, `googleCalendarId` and `conflictIds` on calendars, only for calendars of one's own accounts unless one is an admin. `mentionIds` on notes and comments. An `assignedId` of somebody who is not in the team is a 404. `POST /lists` takes the `id` of one that was just deleted, for Undo. `seenId` and `again` on `POST /messages`: 409 `answered` when a teammate wrote since. `shared` on lists and templates: true makes it everybody's, and a new one is its maker's. `openedAt` on whatever is saved as a whole: 409 `stale` with `data: Stale`. `memberId` and `othersSend` on `PATCH /mailboxes/:id`, `memberId` and `ring` (`ringInput`) on `PATCH /phone/lines/:sid`, `first` in `GET /phone/caller`, `sendAs` in `WorkflowSettings.email`, in the text step and in `AgentScope`. For other parts of the server: `as` in `SendInput` of `sendMessage`, which hands it on to `speakerFor`, and `askedId` in `ApprovalInput` of `requestApproval`.

**Everybody may, without a right:** make a booking page that is only with themselves (`POST /calendars` with `team.mode` `one`), change it and its reminders, and delete it with the right `delete`. Say who rings on their own number and what callers hear (`PATCH /phone/lines/<the number itself>` with `ring`, `greeting` or `toVoicemail`). **Nobody may, not even an owner:** change somebody else's own mailbox, one by one or several at once. "Always" with a yes needs `automations`, and what AI deletes needs the same right as the button for it.

**What else a team changes.** `POST /messages` answers 409 `answered` `{ by, at }`, 409 `not_seen` `{ ids }` for a name in a comment, 409 `skipped`, and 409 `not_connected` with "You have no mailbox yet.". The `why` of a sign-in at Google can also be `taken`, also when somebody wants an inbox of the team for their own, or `elsewhere`. `GET /google/status` has `teamUri`, the second address Google has to know, and whether it does (`works`). In `conversation_marks` a `read_at` of 0 is marked as unread by hand. `POST /contacts/import` takes `to` and answers `taken`, 409 `taken` when an address belongs to somebody they do not see. `POST /notes` can answer `unseen`. `GET /activities` takes `by`. The rows of `GET /trash` have `memberId` and `assignedId`, those of `GET /contacts/message/going` `memberId`. Without the right `export` a list has 200 rows at most, and `/contacts/pick` only ids after those. `newContacts` on `PATCH /widget` is whose somebody new from the website is, null like all new contacts. `team` on a calendar is its maker's when it was not the first person.

**Somebody leaves** (`services/leave.ts`). In one transaction they are signed out, and contacts, companies, open deals, open tasks and coming meetings go to somebody else, with everything that names them: followers, numbers and who rings, appointment types, automations (draft and live), agents, lists, own fields, questions that wait for a yes, planned messages. `to` is one person, several or nobody, and `split` gives one kind to somebody else. A deal, a task and a meeting go along with their contact. What somebody wrote, won and finished stays in their name, and what only they saw (chats with AI, own lists, templates and dashboards) waits for them in case they come back. No automation starts because of it.
- `HOLDS` has every place that can name a person. A new column or setting that does goes in there, or on the list of what stays in `tests/net.test.ts`.
- What was changed stands in the line of `assign_log` with `why: 'leaving'`, each row as it was and as it is now. `bringMemberBack` puts back what is still as it is now.
- `finishLeaving()` does the rest every minute: 15 seconds later it tells Google and the guests about the meetings, and only once those are out of the old calendar the mailbox passes on (without the old name, signature and calendar) or is disconnected. Until then the status is `leaving`. The password is kept for 10 minutes, for Undo.
- Whoever gets a contact has as read what the one before had read, so only what still waits is new in their inbox.
- `assign_log` stays on the computer where it happened. Brought back on another one, somebody comes back without their things.

**Somebody is away.** While whoever would hear of a message is away, `standIns` adds whoever looks after their things, or else the admins. Somebody new who writes to or calls their own number goes where new contacts go, and not to them. What is shared out goes to whoever is there, then to whoever is only outside their hours, and to somebody who is away only when nobody else is left. When the time away is over, whoever gave things to others is told once that they can go back.

**In the inbox.** `GET /conversations` takes `tag=<id>`, and `follower=me|<id>` and `mention=me|<id>`: whom somebody follows, or where they are named with @, whosever contacts they are. With `view=needs_reply` whoever has waited longest comes first, and `waitingSince` says since when. In filters of contacts there is `contact.follower_ids`.

**Whose a list shows.** `who=me|none|both|<id>` on `POST /contacts/query`, `POST /companies/query`, `/opportunities` with its query and counts, `/tasks`, `/conversations` with its counts, `/appointments` and `GET /reports/today`. Left out is everybody's. In a filter, `contact.assigned_id`, `company.assigned_id`, `opportunity.assigned_id` and `appointment.assigned_id` take ids and `me`.

**Read and put aside.** `conversations.unread` and `snoozed_until` are the first person's, as always. The others have rows in `conversation_marks`: it is new for them when `last_inbound_at` is later than `read_at`, or than the day they joined when there is no row. Closed and starred are for everybody.

**Following.** A row in `contact_followers` with the reason. When a task, a deal or a meeting is over or somebody else's, `ends_at` is 7 days later, and then the row goes. By hand it stays.

**Shared out.** `people: 'everyone'` in `Give`, `CalendarTeam` and `Ring` is whoever is in the team at that moment.

### Who a message goes out from
| Who sends | Order |
|---|---|
| A person, text or call | picked, **their own number**, the one the customer knows if it is everybody's, the default if it is everybody's, another one of everybody's |
| A person, email | picked, the mailbox of this thread if they may use it, the one the customer knows if it is theirs or the team's, their own, the main one if they may use it |
| Ask AI, a suggested reply, a yes to either | the person who asked, by the two lines above |
| Automation, `usual` | as before there was a team |
| Automation, `assigned` or `member` | that person's, then `otherwise`. The same for texts and emails when they are paused, because they could not read the answer |
| Agent, a yes to its question | its own choice, not the person who said yes |

Alone whose number it is counts for nothing, so all of it is the rule from before. What somebody wrote in the chat on a website is no email, so it says nothing about which mailbox they know (`REAL_EMAIL` in `email-compose.ts`).

### Whose AI pays
Anthropic does not allow other people's requests to go through somebody's Claude plan ([legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)). So a plan (`mode: 'signin'`, of any company) only ever does what the first person asks at the computer itself, and what their own agents and automations do. Whatever a teammate asks or starts by hand, and every agent or automation a teammate made (`member_id`), needs a key. Without one it is off for them, with one plain line why. Nothing of the first person's stops on the day somebody joins.

It goes by the person and not by the door, so the owner's questions use the plan at both doors. A model on this computer works for everybody. An agent runs on the AI of whoever started it by hand, else of whoever made it, and when a teammate's automation starts it, on theirs. `AiStatus` has `why` and `people`, `AgentView` `waits` and `why`, `ApprovalView` `askedId`, `decidedId`, `from` and `may`. `PATCH /ai/agents/:id` takes `handTo` and `scope.sendAs`.

## Personal API tokens (`server/routes/tokens.ts`)
For outside scripts and tools. `Authorization: Bearer hm_live_<secret>` takes the place of the sign-in, the six digits and `X-CRM`. A token has the rights of whoever made it and sees what they see. `currentActor().token` says which one is behind something.

- **Every token:** nothing that takes the password (marked `prove`), buys or gives back something, makes calls, connects an account, or is about signing in, the team, tokens, hosting, backups or workspaces. `ONLY_BY_HAND` in `server/lib/rights.ts`, 403 `no_right`.
- **`outboundMode: 'always_ask'`** ("Ask me first" on screen): looking is fine. Of what changes something only `WITHOUT_ASKING` in `rights.ts` is open: making and editing contacts, companies, opportunities, tasks, notes, projects and segments, tags on contacts, locks, adding to the never-email list, a comment to the team, and an automation that is off with nobody in it. Everything else, also a route nobody thought of, answers 403 `approval_required`: send it to `POST /ai/approvals`, and a person decides. Do not disturb and what somebody agreed to cannot be loosened either, and `POST /contacts/import-csv` has to ask because nobody can look into a file: send the rows to `POST /contacts/import`. What such a token changes starts no automation and no agent.
- **`outboundMode: 'follow_user'`** (the default, "Work without asking" on screen): the rest of what the person may do, texts and emails included. What it sends keeps to the same rules as an agent: only people who agreed to texts, and nobody on the never-email list. That also holds when it says yes to a draft itself, which then stays under For review with a 409, and for what it planned or changed once that is due (`tokenId` on a message). A text that reads like an offer counts as one, and an automation with such a text has to say so before a token can turn it on.
- **`scopes`**: `*`, `read`, or the first part of an address, such as `contacts`, `contacts:read` or `contacts:write`. Asking AI counts as writing.

A token ends with `DELETE /tokens/:id`, a new password, "Sign out everywhere else", and when its person is paused, thrown out or leaves. Going back to a backup never brings one back. The log of the team has `token_made` and `token_ended`.

| Route | Returns |
|---|---|
| `GET /tokens` | `ApiTokenView[]` for the signed-in person (hashes are never returned) |
| `POST /tokens` `{ name, scopes?, outboundMode?: 'always_ask' \| 'follow_user' }` | `CreatedApiToken` (201), with the full `token` shown once. Asks for the password, where there is one |
| `DELETE /tokens/:id` | `{ ok: true }`. Revokes the token immediately |

## Contact locks (`server/routes/locks.ts`)
For 24 hours at most, one person or one tool keeps everybody else away from a contact. By hand it is a switch in the contact profile and in the "..." menu of a conversation, where a line says who did it and until when.

- **Whose it is** the server works out from who is asking: the person, or the person and the API token. Nothing in the request can name somebody else. `ownerId` in the view is the person, `ownerName` is "you", a name, or "an app of Kim's" for a token, and `canUnlock` says whether whoever asks may take it away.
- **By hand** (`POST /messages`, `POST /messages/:id/retry`, "Send now" of a planned one): whoever set the lock, also through a tool of theirs, still gets through. Everybody else gets 409 `lease_held`, which says who locked it and until when, and a failed message keeps its Retry button.
- **With a token** only what that very token locked lets it through. A lock of its own person stops it too, and it can neither shorten nor remove that.
- **Planned messages**, one's own and those to many people as well, fail with `"Failed due to contact lock"` when they come due, and keep Retry. An email by hand waits a few seconds for Undo and is none of these.
- **Automations** wait at the step and go on within a minute once the lock is over, in practice too. People on a list keep their place in line. A message about an appointment that begins before that is skipped.
- **AI** does not write, and its run says why. `POST /ai/approvals/:id/approve` for a text or an email answers 409 `lease_held` and leaves the draft pending.
- **Gets through in any case:** the confirmation of a booking, and STOP and START.

Locks travel to the other computers on the same Supabase, in Supabase's time. Computers only sync at the same version, so one with an older CRM hears of a lock once it is updated. Releasing keeps the row, so `fencingToken` never starts over.

| Route | Returns |
|---|---|
| `GET /locks?targetKey=&ownerId=` | Active `ContactLockView[]` visible to the caller |
| `POST /locks/acquire` `{ targetKey, ttlMs?, ttlSeconds? }` | `ContactLockView`. 409 `lease_held` while somebody else holds it, 403 for whoever may only look, 404 for a contact the caller does not see. Asking again never makes it shorter |
| `POST /locks/renew` `{ targetKey, fencingToken?, ttlMs?, ttlSeconds? }` | `ContactLockView` with extended expiry |
| `POST /locks/release` `{ targetKey, fencingToken? }` | `{ ok: true, released }`. For whoever set it and, by hand, for admins |

## CSV and live events (`server/routes/crm.ts`, `server/app.ts`)
| Route | Returns |
|---|---|
| `POST /contacts/import-csv` | Raw `text/csv` with `?tags=&updateExisting=true&source=`, or JSON `{ csv, tags?, updateExisting?, source? }`. The answer of `POST /contacts/import`, with `columns` and `lost` |
| `POST /companies/import-csv` | Raw `text/csv` with `?updateExisting=true`, or JSON `{ csv, updateExisting? }`. `{ added, updated, skipped, taken, left, problems, columns, lost }` |
| `GET /contacts/export.csv?search=&companyId=&projectId=&segmentId=&who=`, `GET /companies/export.csv?search=&projectId=&segmentId=` | `text/csv` download (needs the `export` right) |
| `GET /events/stream` | Server-sent events emitting JSON `{ topic, ts }` payloads. Unlike `GET /events` of a browser, whoever listens here does not count as having the CRM open |

**CSV.** `shared/csv.ts` reads files and guesses where each column goes, for the import on screen and for these routes. `columns` is `{ column, field }[]`, with `field` null for a column that was left out, and `lost` is `{ field, count, examples }[]` for values that do not fit their field. `row` in `problems` and `left` is the line in the spreadsheet. A file has at most 50,000 rows.

- **Contacts:** every column about not being contacted counts ("Unsubscribed", "Email opt out", "Do not call"), and anything in it that is not a plain no turns do not disturb on. So does "Unsubscribed" or "Opted out" in any other column. No import turns it off. Who is here already is only changed with `updateExisting`.
- **Companies:** one in the file is one that is here when the name is the same, or when the website is their own, so not a page on facebook.com, and one name contains the other. `left` names everyone who stayed as they were: `skipped` of them are here already, `taken` of them this person does not see. Blank cells, "N/A" and "-" change nothing.
- **Exports** have everybody who fits and whom this person sees, cold leads last ("Type" says cold), with "Do not contact" and every field of your own. Only who was deleted is missing. A cell that a spreadsheet would run as a formula gets a ' in front.

## Projects and segments (`server/routes/projects.ts`, `server/routes/segments.ts`)
Both are optional. A project is one product or line of business, a segment one kind of customer, in a project or in none. Companies, contacts and opportunities have a `projectId` and a `segmentId`, as fields and as filters. The `projectId` of an opportunity is the one of its contact: changing it changes the contact, and only one without a contact keeps its own. A company is in every project that somebody of it is in, besides its own. The `projectId` of a pipeline is from before and does nothing. Everybody reads them, changing them takes the right `setup`.

- `GET /me` has `groups: { projects: { id, name, archived? }[], segments }` once there is one of them, so the screens ask nothing while there is none. Topic `me`.
- The project somebody looks at is the preference `active_project`, or `none` for everybody without one. `useActiveProject` and `selectedProject` leave out one that was archived or deleted. What they add by hand, or import, goes into it unless the request names a `projectId`, also null. So does what Ask AI adds. Nothing does that comes in by itself, from an API token or from an agent.
- `inGroups` in `server/services/segments.ts` keeps the two together for every record: a segment brings its project along, another project takes the segment off, and naming two that do not fit is a 400. Moving a segment to another project moves what is in it, and is a 400 while something in it belongs to a third one.
- `status` of a segment is only a label. Nothing starts or stops by it. On screen: Active, Testing, On hold (`paused`), Not now (`ignored`).
- Deleting only sets `deletedAt`. What was in it keeps its ids, so `/back` brings all of it back. `demandScore` and `aeoScore` are for tools and on no screen.
- `contact.project_id` and `contact.segment_id` work in the filters of contacts and saved lists, and with `company.` and `opportunity.` in front in `/many`.

| Route | Returns |
|---|---|
| `GET` of anything with people in it, and the `query` routes | Only the people of the project in the pref `active_project` (an id, or `none` for people without one), as the screens show it. Not with an API token, not for a record asked for by its id, and not with `?project=all` |
| `GET /projects?status=&search=` | `ProjectView[]` with pipeline, segment, company, contact and opportunity counts, and `listCount` and `workflowCount`: how many smart lists and automations use it |
| `POST /projects` `{ name, slug?, domain?, description?, status? }` | `ProjectView` (201) |
| `GET /projects/:id`, `PATCH /projects/:id`, `DELETE /projects/:id` | Single project view, updated project, or `{ ok: true, usedBy }`, the names of what still uses it, such as a smart list |
| `POST /projects/:id/back`, `POST /segments/:id/back` | The one that was deleted, with everything that was in it |
| `GET /segments?projectId=&pipelineId=&status=&includeIgnored=&search=` | `SegmentView[]`, with the same counts (excludes `ignored` unless `includeIgnored=true` or `status=ignored`) |
| `POST /segments` `{ name, projectId?, pipelineId?, slug?, status?, icpSummary?, disqualifiers?, demandScore?, aeoScore?, notes? }` | `SegmentView` (201) |
| `GET /segments/:id`, `PATCH /segments/:id`, `DELETE /segments/:id` | Single segment view, updated segment, or `{ ok: true, usedBy }` |
| `POST /segments/:id/status` `{ status, ignoredReason? }` | Updated `SegmentView` |

## Native MCP (`server/routes/mcp.ts`, `server/mcp/`)
Other AI apps work in the CRM over MCP, as JSON-RPC 2.0 at `POST /api/mcp` (Streamable HTTP, answered as JSON). It always takes a token, also at the computer itself: without one it answers 401 and says where to make it. Every tool call is a request to `/api/*` with that token, so the same door decides, and the outer request is not looked into. `GET /api/mcp` says what there is, and 405 to an app that wants a stream.

Settings, API & MCP shows the text to paste for Claude Code, Codex, Cursor and VS Code. For an app that only starts programs there is stdio from a folder with the source: `node server/mcp/cli.ts mcp --token hm_live_...`, with `--url` or `CRM_URL` for another address and `CRM_TOKEN` instead of `--token`. It asks the running CRM and never opens the data itself. While the CRM is closed, every call says so.

- **15 tools:** `homou_companies`, `homou_contacts`, `homou_deals`, `homou_projects_segments`, `homou_inbox`, `homou_automations`, `homou_mailboxes`, `homou_tasks_notes`, `homou_lists_fields`, `homou_calendars`, `homou_knowledge_files`, `homou_approvals`, `homou_locks_blocklist`, `homou_admin`, and `homou_request` (typed escape hatch to any `/api/*` route).
- **2 resources:** `homou://schema/routes` and `homou://account/summary`.

## Who tells whom
- `sendMessage({ channel: 'email', mailboxId, origin, practice })` sends from a mailbox and remembers what the email belongs to.
- `server/services/email-log.ts` is the only writer of `email_sends` and `email_events`. `noteEvent` is called for every open, click, reply, bounce and unsubscribe and emits `email.opened`, `email.clicked`, `email.replied`, `email.bounced`, `email.unsubscribed` with `data: { sendId, first, automatic, workflowId, runId, stepId, variantId, url }`.
- Every email number anywhere (automations, dashboards, AI) comes from `email_sends` with `sent_at > 0 and practice = 0`, or `practice = 1` for an automation in practice.
