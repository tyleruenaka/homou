# Things to know about the outside services

What we found out while building, in short. It explains code that looks odd. Prices and rules were checked in December 2026 and do change, so look them up before you rely on one.

## Claude
- **Two ways in.** An API key, or the Claude Code sign-in already on the computer, through the Agent SDK. The sign-in is meant for one person using their own plan on their own computer. Never collect, store or pass on somebody's Claude sign-in, and never run other people's requests through it. See [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance).
- **Signing in runs Claude Code's own `claude auth login`** (`server/ai/claude-login.ts`). It needs no terminal: it opens the page itself, waits for the browser to come back to it, and ends with 0 once somebody said yes. The address it prints is another one. That page shows a code to type into the program, so it is not offered as a link. Anthropic's page says that other programs may not offer the Claude sign-in as their own without asking.
- **A customer's text can open files.** With every tool switched off, Claude Code still read a file because a message contained `@/path/to/file`, and a line starting with `/` ran as a command. `verbatimPrompts: true` and `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` stop both. A test repeats this, so an update cannot quietly bring it back.
- **Refused with a 400:** `temperature`, `top_p` and `top_k`, starting the reply for the model, forcing a tool on Opus and Sonnet, and changing anything earlier in a chat that holds thinking blocks. So the date and live data go into the newest question, not into the system prompt.
- The app has to work without any of it. Every AI feature has a plain version or says what to connect.

## Other AI companies
Read on 2026-12-24. One driver for each way of talking, in `server/ai/providers/`: Responses (OpenAI, xAI), Interactions (Gemini), Chat Completions (OpenRouter, Mistral, DeepSeek, Groq, Perplexity) and Ollama's own. `tests/fake-models.ts` stands in for all of them and is as strict as their pages. `CRM_TEST_MODEL=gemini npx vitest run tests/ai.test.ts` runs a test for Claude through another company, and it has to come out the same.
- **What a model thought has to go back unchanged** while it uses tools, and everybody puts it somewhere else. DeepSeek and Gemini refuse the next question without it, the others just get worse and say nothing.
- **Nothing is stored over there.** OpenAI, xAI and Gemini keep every question for weeks unless `store: false` is sent. OpenRouter picks providers that learn from what they get unless `data_collection: 'deny'` is sent.
- **Gemini without billing learns from what is sent**, and Google says not to send personal details. No field says which kind a key is, so connecting also asks Gemini 4 Neon, which only answers a paid key.
- **They refuse fields they do not know.** What each one takes is decided in `schema.ts` and in the driver. A new model that refuses the finer points is asked once more without them, and remembered as simple until the CRM starts again.
- **OpenAI turns optional fields of a tool into required ones** unless `strict: false` is sent.
- **Ollama forgets the start of a long question without a word** when `num_ctx` is too small, and its address that looks like OpenAI's cannot set it. Its list can also hold cloud models, which are left out, because with those what you ask leaves the computer.
- **"No credit" looks different everywhere:** 429 at OpenAI, 402 at most, 401 at Perplexity, and at xAI only the words say it. A 402 from OpenRouter with a `Retry-After` is something else: the money is set aside for questions that are still running. All of it is in `problems.ts`.
- **A 403 can be about one model only**, because an account may switch models on and off. That says nothing about the key, so the company does not count as broken.
- **Thinking can end up in the answer.** Groq writes it there between `<think>` tags unless `reasoning_format: 'parsed'` is sent, which its GPT-OSS models refuse. Some models in Ollama do it too. `withoutThinking` in `talk.ts` takes it out everywhere, because an answer may become a message to somebody.
- **A broken use of a tool** arrives as it is at most of them. Groq, Gemini and Ollama say no instead, sometimes only after the answer began. Nothing has run by then, so it is asked for again.
- **Some do not say how many tokens were used.** Then it is counted from the letters, because nothing used would mean that the limit per month never stops it. The same goes for a price that is missing in a list.
- **A ChatGPT plan** can be used by open source tools that run on people's own computers ([OpenAI's page](https://developers.openai.com/siwc/token-sharing-open-source)). A copy that is hosted for others has to ask OpenAI first. OpenAI's own sign-in kit may not be used by a business, so `server/ai/signin.ts` is written from the documentation. A Gemini or SuperGrok plan cannot be used like this.
- **Dictation** (`server/ai/listen.ts`) needs an API key of OpenAI or Groq. Claude takes no sound at all, and a ChatGPT plan is not documented for it. OpenAI switches `whisper-1` and `gpt-4o(-mini)-transcribe` off on February 26, 2027, so it is `gpt-transcribe`. Groq bills at least 10 seconds for each recording. The prices in it are dollars a minute, from their own pages on December 26, 2026.
- **The browser's own dictation** is in Chrome, Edge and Safari, and Chrome sends the sound to Google. Electron has it by name only, and many report that it ends with the error `network`, so the app never uses it. There the Mac's own takes its place: `startDictation:` sent to whatever has the cursor, tried with Electron 44 on macOS 26. Nothing comes back when it is switched off in System Settings, so the box says where to look. Windows has no way to start its own from a program. A result grows while a sentence is said, so `use-dictation.ts` counts words and not results.
- **Prices** in `server/ai/catalog.ts` are from the companies' own pages, with the day. OpenRouter, xAI and Perplexity say theirs in the list. A model nobody knows the price of counts as much as the dearest one there, so the limit per month stops too early rather than never.

## Google
- **Which accounts can sign in depends on the type of app** made in the Google Cloud console:

| Type | Who can sign in | The catch |
|---|---|---|
| Personal | Only the account that made it | Can never be opened up to others |
| External, in testing | Up to 100 people you list | Everyone is signed out after 7 days |
| External, published, not verified | 100 people, ever | Shows an "unverified app" warning first |
| Internal | Everyone in one Workspace | Only that Workspace |

- **The Google Cloud console only opens with 2-Step Verification**, for Gmail addresses since May 2025 and for most Workspaces since October 2026 ([their page](https://docs.cloud.google.com/docs/authentication/mfa-requirement)).
- **The console opens the account that signed in first, and the project it had open last.** One click on Next then changes the wrong project. `authuser=0`, `1`, `2` in a link picks the account by its number, which is different in every browser. The links of the setup carry the address instead (`authuser=name%40example.com`). Whether Google takes that is not tried yet, so the steps let people check the account and the project themselves.
- Changing the account at the top right opens a new tab.
- **"Publish app" on Audience is grey until Branding has a home page, a privacy policy link and their domain** (seen in December 2026). The domain has to be added by hand, without https and www, after the page says "Missing domain". Everybody can use `https://homou.io`, `https://homou.io/privacy` and `homou.io`. Google's page only talks about proving that a domain is yours for apps that go through verification. Tried so far with a domain that did belong to the account.
- A logo on Branding means that Google wants to verify the app. So it stays empty.
- "Get started" has four parts, each with its own Next: App Information, Audience, Contact Information, Finish.
- An AI agent has to work in the person's own browser, such as Claude or ChatGPT with their extension for Chrome. One with a browser in the cloud would get the file with the secret, and the person would not. ChatGPT's own agent mode [no longer exists](https://help.openai.com/en/articles/11752874-chatgpt-agent).
- On the page for a new client there are two buttons "Add URI". The lower one, under "Authorized redirect URIs", is ours.
- The window after Create, "OAuth client created", is the only time Google shows the secret or gives out the file ([their page](https://support.google.com/cloud/answer/15549257)). Afterwards only "Add secret" helps. A changed address can take from 5 minutes to a few hours to count.
- All of this is written once, in `web/src/features/settings/google-steps.ts`. The screen and the instructions for an AI agent are both made from it. When Google changes a page, change it there, in Google's exact words.
- The link that turns on both services at once is `apis/enableflow?apiid=one,two`, the way [Google's own guides](https://docs.cloud.google.com/build/docs/build-push-docker-image) write it. The page for a personal app is `auth/overview/personal` ([how it works](https://support.google.com/cloud/answer/15544987)).
- A Workspace admin can block all of these, or allow one app by its client ID.
- The redirect address must match to the letter. `http://localhost` is allowed without https.
- People can untick permissions, so the answer is checked for what was really granted.
- Signing in ends when the password changes, when access is taken back, or after 6 months without use.
- Changes are asked for (`history.list`, `syncToken`) instead of pushed, because push needs a public address and a billing account. A 404 or 410 means the list is too old: read everything again.
- A Meet link is made with `conferenceData.createRequest` and taken off with `conferenceData: null`, both only with `conferenceDataVersion=1`. Without it Google says yes and changes nothing. Its reference only describes the first of the two. The link can come later than the answer, or never, and then the answer says `failure`.
- `calendar.events` alone does not allow asking when somebody is busy. That is `calendar.freebusy`.
- **Projects made since May 2026 get less** ([Gmail's quota page](https://developers.google.com/workspace/gmail/api/reference/quota)): 6,000 units a minute for each mailbox. Reading a whole email costs 60, so 100 of them use it all up. Sending costs 100, a look at what is new 3. That is why `turnToRead` in `google-mail.ts` reads 70 a minute at most. 1,000 older emails take about 15 minutes.
- Gmail sends 500 emails a day from a personal account and 2,000 from Workspace ([limits](https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace)). A Workspace on trial also gets 500, and keeps that until it has paid $100 in total. For cold email, stay far below that.
- A send that timed out is looked up in Sent before it is tried again.
- `messages.rfcMessageId` of an email that failed means it may have left all the same. A clear no from Google takes it away again, so only then is an email written anew or handed to another mailbox.
- An email that bounced is in Sent all the same. Its old ID is taken off before it is sent again, or the copy in Sent would count as the new one and nothing would go out.
- An email that waited for Google asks again before it goes out by itself: a reply since, the never-email list, a pause, the hours, and whether the automation is over for them.
- After waking up nothing goes on until every mailbox was read, or 10 minutes have passed.

## Twilio
- **No public address needed.** Incoming texts can be listed even when no webhook is set. Calls connect from the browser outwards. What happens while the CRM is closed (ringing, voicemail) is a small script in the owner's own Twilio account.
- **A trial account does not work.** It blocks recording, calling a browser and texts in your own words.
- **A new account cannot call US and Canadian phones until Twilio has approved its primary compliance profile** (the ID check in Trust Hub, free, [up to 48 hours](https://www.twilio.com/docs/trust-hub/profiles), sometimes a few days). A call from the browser then simply ends. Only Twilio's own log says why: [13225](https://www.twilio.com/docs/api/errors/13225), or [21216](https://www.twilio.com/docs/api/errors/21216) for a call made by API. Texts to anybody else fail with [21608](https://www.twilio.com/docs/api/errors/21608). Incoming calls and texts work. `whyBlocked` in `twilio-calls.ts` asks for the profile when a call ended at once.
- Buying a number and registering for US texts are the requests that spend money. They only ever follow a click that shows the price.
- Before a number is changed, its settings are saved, so disconnecting can put them back. The setup is saved after every step and carries on where it stopped.
- Every call has two halves. A missed call that went to voicemail says "completed" on the first one. The truth is on the second.
- **A phone that was picked up is not a phone where somebody pressed 1.** Its half says "completed" either way, and `DialCallStatus` too. Only [`DialBridged`](https://www.twilio.com/docs/voice/twiml/changelog) tells the two apart, and the list of calls does not have it. There the first half began to talk either before the phone was hung up or after it (`talkedTo` in `twilio-sync.ts`).
- **When several ring and a phone's voicemail picks up, the others may stop ringing.** Twilio [says](https://www.twilio.com/docs/voice/twiml/number) that the first to pick up wins, and not whether that is before or after the 1. So the script then rings once more, with the phones in two halves because nothing says whose voicemail it was, and at last only the browsers. It is not known what the real one does.
- **Handing over** redirects the customer's half to another address (`POST /Calls/:sid`). Twilio also asks the old `<Dial>` for what comes next and [ignores the answer](https://www.twilio.com/en-us/changelog/changes-to-dial-behavior-for-enhanced-programmable-sip-feature-accounts). The half that is left ends by itself. Hanging it up right away could end both when it was the one that called, so the browser waits up to 5 seconds. What happens to a half whose other one was redirected stands on no page of Twilio's and is only tried with a stand-in (`tests/fake-calls.ts`).
- **A call is known a moment late.** Twilio calls [what it says about a call](https://www.twilio.com/docs/voice/api/call-resource) "eventually consistent", so a call that has just begun can be missing, and `talkIs` asks a few times. The answer to a redirect can come late too, when everything has already happened. So nobody is brought back who does not stand in the queue any more.
- **+1 is not only the US and Canada.** Jamaica costs 41 cents a minute, St. Lucia 48, American Samoa 41 ([prices](https://www.twilio.com/en-us/voice/pricing/us), December 2026). `US_AND_CANADA` in `twilio-function.ts` leaves these area codes out, for the script and for the CRM. Puerto Rico, Guam and the like stay in. Alaska costs 9 cents and Yukon 15.
- A browser says nothing about a second call while it is on one, unless it is told to (`allowIncomingWhileBusy`).
- The recording of somebody who was taken out of a queue belongs to [the half that waited](https://www.twilio.com/docs/voice/twiml/queue). Queues are not deleted by themselves, so the CRM does it after the call.
- **Writing calls down** is called [Conversation Intelligence (classic)](https://www.twilio.com/docs/conversational-intelligence/onboarding) at Twilio. A service of ours there does it (`writerSid`), made when the first number wants it, and only for the recordings the CRM hands over: its own "auto transcribe" would write down, and charge for, every recording on the account. There is one transcript per recording, so a second try deletes the first. Nothing shorter than two seconds is taken, and a service knows one language, here English (US).
- Twilio wants its AI terms accepted once, on a page of its own (error [95250](https://www.twilio.com/docs/api/errors/95250)). The switch leads there. Whether it says so when the service is made or only with the first call is not written anywhere, so both are covered.
- In a recording with two tracks [the half that called is always the first](https://www.twilio.com/docs/voice/twiml/dial#record). For a caller that is them, for a call from the browser it is us.
- The sentence about recording is said with `<Say>` before it rings here, and on calls we make with [the address on `<Number>`](https://www.twilio.com/docs/voice/twiml/number), which only the other side hears. An incoming call counts from the sentence on, so Twilio charges for the seconds it rings.
- The script has a number (`SCRIPT` in `twilio-function.ts`). An older one goes on working. It is replaced when somebody joins who takes calls, or when something is switched on that only the newer one knows.
- `localhost` and `127.0.0.1` are different sites to a browser, each with its own microphone permission.
- **US numbers cannot text before registration (A2P 10DLC).** Without it carriers block the text, error 30034. It costs $19.50 once and $1.50 a month for a business with a tax ID that sends mixed texts, $2 a month without a tax ID, and takes days. The CRM registers it under Settings, Phone numbers (`server/services/registration.ts`). Someone with a company tax number (EIN) may not register as a sole proprietor.
- **The order counts when registering.** What describes the business (the trust product, and without a tax ID the small profile) is handed in before a business is registered with it, also before a practice one. A refusal can come minutes later, as a business with the status `FAILED`.
- A campaign may only go out when the business is `APPROVED` and its identity is verified. Otherwise its $15 review ends with code 30991.
- A business can be sent again three times, and only while it is `FAILED`. When a campaign is turned down because of the business (30894, 30903, 30915, 30972), a new campaign alone does not help.
- Twilio's site has no fields for the links to the privacy policy and the terms, so they are also written into how people agree.
- 911 and 1-900 numbers are refused on purpose.
- T-Mobile takes only so many texts a day from one registered business. What is over that fails with 30023, and the count starts again at midnight Pacific time. How many it is depends on the registration.

## Supabase
- The token is made on [their page](https://supabase.com/dashboard/account/tokens), and what each request needs is in [their list](https://supabase.com/docs/guides/platform/personal-access-tokens#permission-scopes). The names on the screen are the ones from there. Seeing the projects is "Projects (account-wide)", which is not "Project settings". Reading the Data API settings takes "Data API JWT secret" next to "Data API config". A token is made for projects that exist, so the project comes first. The list the CRM shows is `TOKEN_RIGHTS` in `shared/sync.ts`.
- Running SQL through the Management API is marked as beta there and can change.
- New secret keys (`sb_secret_`) go on `apikey` only. The old `service_role` key ends in early 2027, so a project that only has that one needs a new key by then.
- A free project is paused after a week with too little going on, and can be brought back for a year. Files over 50 MB are refused there.

## Cloudflare
- The preset link fills in the token by [their template rules](https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/). A name it does not know is dropped without a word.
- The public page is one Worker with one D1 database, on the free plan. Both carry a tag, and nothing without it is ever touched.
- A new `workers.dev` address takes a few minutes until it works everywhere.
- The Worker's logs stay off. They would keep the addresses of people who open an email.
- It never reaches into the CRM. The CRM pushes what the page shows and collects what happened there.

### The whole CRM there (`host/cloudflare/`, `server/host/cloudflare.ts`)
Read on 25 December 2026: [limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [prices](https://developers.cloudflare.com/durable-objects/platform/pricing/), [updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/).
- It is one Durable Object with its database inside, and there is only ever one of it. That is why nothing is sent twice. An object that was replaced can go on for a moment, so everything that is not only a question saves a line first and leaves when that is safe (`outside.ts`).
- `scripts/build-cloudflare.mjs` puts the server into a few files and swaps what a computer has for what stands in for it: `sqlite.ts`, `disk.ts`, `shelf.ts`, `update.ts`, `backup.ts`, `date.ts` and so on. The server itself does not know. The downloaded app contains the result.
- **The check of foreign keys** can only be switched while nothing waits to be saved. Later it does nothing, without a word, and a table made anew then deletes everything that belongs to it. So it is off before the first write of a start, and on again before the CRM opens its data (`worker.ts`).
- Its SQLite knows no functions of ours, no `median`, no temporary tables, no `begin` or `savepoint`, at most 100 values, 100 KB, 5 selects joined with `union` and 50 characters in a `like`. `sqlite.ts` takes care of most of it. A pattern that somebody typed goes through `instr`.
- **Every row that is read is counted**: 5 million a day on the free plan, 100,000 written, and one more for each index a row is in. What is asked every few seconds needs an index. Sorting without one counts twice. `sqlite.ts` keeps small answers until something is written to their tables. A delete makes it forget all of them, because other rows may go along, except in `settings`. So ask the same question with the same values: a time in it that changes with every call is always a new question.
- Measured in the runtime on 25 December 2026, 3 people with a page open each, 3 inboxes, 2,000 contacts, 8,000 messages: about 290,000 rows a day with nobody there, a message sent about 11,000, ten letters in the search 97,000. The call log reads about 200 of 4,800 calls. The reports are the most expensive page: 519,000 each time, 410,000 of it for the table of teammates, which goes through all messages of the last months four times. Moving in takes about 80,000 written rows with 3,000 messages and 149,000 with 8,000, which is why the free plan ends there. Importing somebody takes 13.
- Over a daily limit nothing starts until midnight UTC. An open tab must not ask for things by itself. The limits are for the whole account, so another Worker in it takes from the same day.
- Each try to open the live updates counts as a request, also on a day that is used up. An open tab then tries once a minute.
- `usage.ts` counts rows, requests and alarms towards them (an alarm is a request, and one written row when it is set). At 80% the card of Cloudflare says so, and one line goes under the bell. Exact numbers for the account would need another right on the token. The 13,000 GB-s of running time are left out: one object that is always awake takes about 11,000 of them every day.
- The CRM hears of the paid plan only with an update. An account that went on far above a daily limit cannot be on the free one, so `usage.ts` stops counting for it.
- Used up, the Worker shows a page of ours (`server/host/page.ts`) with the time in the visitor's own time zone. That works for rows and running time. Above 100,000 requests a day Cloudflare answers with its own page, error 1027, and nothing of ours runs. How it words a used-up day is not written anywhere, so `limits.ts` goes by what it looks like. The warning does not depend on that.
- An object that ran for too long or took too much memory was only cut off, and is back in a moment. Cloudflare says "exceeded" there too, so `limits.ts` leaves those out. A limit the owner set on what the paid plan may cost does not end at midnight either.
- The new day may begin a moment late there. For five minutes after midnight UTC `backAt` still names that midnight, and not the next one.
- Its clock is UTC, whatever `TZ` says. `date.ts` takes the place of `Date` in the whole program and goes by the time zone of the business. Libraries that build on `Date` go through it as well, so try a change with `tests/host-cloudflare-standins.test.ts`: once every day began "now", and no daily limit held.
- 128 MB of memory for everything. Files go in and out in pieces of a megabyte, never as a whole.
- On the free plan 50 requests may go out for each thing that comes in, and an alarm is such a thing.
- **One Worker does not get to another one at the same `workers.dev` address** ([error 1042](https://developers.cloudflare.com/workers/observability/errors/)), and the booking page is one. The flag `global_fetch_strictly_public` in `scripts/build-cloudflare.mjs` lets the CRM ask the way everybody does.
- Its `fetch` refuses `redirect: 'error'`. A request that carries a key says `redirect: 'manual'` instead, and a redirect counts as a no (`wire.ts`), because a key must not travel on to another address.
- There is no room for a second database, and without one the records in a connected Supabase cannot be brought to a new version. The computer that brings the update does it (`bringAlong` in `server/sync/engine.ts`).
- An empty Worker is there as soon as the screens were sent, also when the program is refused after that. It has no tags yet, and the first program in it still has to bring its migration.
- A new version waits five minutes for an object that never sleeps, unless the upload says `immediate`.
- The program of a new version answers a few seconds before all of its screens are there. A file that is still missing has to be a 404 that nobody keeps. Answered with the page, browsers saved that in its place for a year, and the screen stayed broken after every reload.
- Under an own domain Cloudflare lets plain http through as well, unless somebody turned on "Always Use HTTPS" there. The Worker sends everybody on to https itself. Vercel does that for everybody.
- Labels of a Worker can get lost there, its id never changes ([API](https://developers.cloudflare.com/api/resources/workers/subresources/beta/subresources/workers/methods/get/)). So both tell which one is ours, and one with neither is never written over.
- An object with nothing going on leaves the memory after 70 to 140 seconds, a waiting timer holds it for 15 minutes at the most ([lifecycle](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)). What has to last longer is written down.
- Cloudflare says that a `workers.dev` address is not meant for what a business depends on. An own domain is.

## Vercel
Read on 2026-12-25. The CRM runs there in one [Sandbox](https://vercel.com/docs/sandbox), a small Linux machine, with a door in front of it (`host/vercel/`). Its data is in the owner's Supabase. Why it is like this:
1. **Functions come and go, and there are several at once.** The CRM is one program with one database, so it needs one machine that stays.
2. **A [Daemon](https://vercel.com/docs/daemons) stays, but nobody can reach it.** Every click would have to go through a database and back, which is slower, keeps every request there, and used up the 5 GB of the free Supabase within days. Daemons are in beta too.
3. **A Sandbox has an address.** Answers, uploads and live updates go straight through. It is out of beta.
4. **It lives for 24 hours at most.** So the next one takes over every night: it brings everything along while the old one still works, asks it to stop, and the old one sends late visitors on. Nobody notices.
5. **Its disk is gone with it, and a [Drive](https://vercel.com/docs/drives/files) is not safe for a database.** Changes there wait to be saved, and are lost when the drive stops. So what SQLite writes goes to Supabase, and nothing leaves the CRM before it is there (`keep.ts`).
6. **Two at once cannot both save.** One note in Supabase (`crm._online`) names the pieces of the database. It is only replaced by whoever read the last one, in one step. Tried with 24 connections at once on a real Postgres.
7. **A machine that was frozen may not know that it was replaced.** So it asks once more right before anything leaves, and an answer older than five seconds does not count.
8. **The door has no token of the owner.** Vercel gives each call a pass for this one project. The token stays on the owner's computer.
9. **The free plan does not do.** It is for personal use only, a machine stops after 45 minutes, and the clock that looks after it runs once a day.
10. **Vercel recommends Functions for apps, and Sandboxes for code nobody trusts,** because a session ends. That is answered by 4. No rule against it was found in the terms or the fair use page.

- **The sum:** 2 GB for the 730 hours of a month and 1 to 5% of a processor, at the prices of the place next to the Supabase project (`NEAR` in `server/host/vercel.ts`). Virginia, Ohio and Oregon $32 to $36, Montreal and Mumbai $35 to $41, Europe $40 to $51, San Francisco $44 to $49, Singapore, Seoul and Sydney $40 to $50, Tokyo $50 to $56, São Paulo $55 to $62. The door costs cents. The Pro plan is $20 with $20 of usage in it, so this is the whole bill. If other projects use up the $20, it is $20 more. ([prices](https://vercel.com/docs/sandbox/pricing), page of 16 December 2026)
- **A Pro trial does not carry it.** It has the 420 GB hours of the free plan, which are 210 hours of 2 GB. After that Vercel answers 402 to every new machine. `/v2/teams` calls a trial `pro` as well, so nobody can tell before. The words on the card say it, and `status()` once it happens. ([trials](https://vercel.com/docs/plans/pro-plan/trials))
- After everything went home the machine would go on for ever, because the door starts a new one every night. So the computer tells the door (`do=home`), which writes it into the note, and nothing runs until the program is put up again.
- Nobody there, the CRM uses 0.2% of a processor and asks Supabase 360 times an hour. With a tab open 1,440 times, less than 1 GB a month of the 5 GB in the free plan. A company with 8,000 people and 24,000 emails (125 MB) takes 590 MB of the 2 GB memory, and is back 7 seconds after a new machine was asked for. Measured on a Mac with stand-ins.
- A request that is passed on may take two minutes. What AI writes can take longer, so that goes through a function, which may take 13. Live updates that are cut go on where they stopped (`missedSince` in `lib/bus.ts`).
- A function takes 4.5 MB, a request that is only passed on has no limit in the documentation. The free plan of Supabase takes 50 MB at a time, so larger files go there in parts.
- Vercel's own sign-in stands in front of new projects. It is switched off for this one, or only people of the Vercel team would get in.
- `affinity: strict` in vercel.json sends the same visitor to the same function. It would make all of this simpler and cheaper. It is marked as unstable and is in no page of the documentation, so it is not used.

## Email opens
- An open is a tiny picture being loaded. Gmail loads it from its own servers, Apple Mail loads it for everyone, and some mail filters click every link. What looks like a machine is not counted, so opens are an estimate. Replies and bounces are exact.
- **Gmail keeps in Sent exactly what went out, with the picture and the counted links.** It loads the picture through the same servers for the sender as for the reader, so nobody can tell the two apart afterwards. So right after a tracked email is out, the same email without them is put in Sent (`messages.insert`, which sends nothing) and the first one goes to the trash (`untrackSentCopy` in `server/providers/google.ts`). `gmail.modify` is enough for both, but not for deleting for good. An email to yourself is left alone, because Gmail keeps only one of it for Sent and the inbox. The new copy gets the label SENT by itself and stays in the same thread, also for a first email without References. Tried with a real Google Workspace account in December 2026. ([labels](https://developers.google.com/workspace/gmail/api/guides/labels), [threads](https://developers.google.com/workspace/gmail/api/guides/threads))
- The copy in the CRM has no picture and no counted links in it, so your own look there never counts. A look at the sent copy in Gmail does.

## Browsers
- `crypto.randomUUID` is missing in a page that stands inside a website without https, even when the page itself has it. The booking page makes its ids by hand.
- A frame in other colors than the website around it gets a white or black sheet behind it. `color-scheme` on the frame prevents that.
- Safari stops scrolling when the page around a frame gets shorter meanwhile. The booking page sends its height together with the place to scroll to.
- A box with `type="email"` or `type="url"` does not say where the cursor is. The opening needs to know, so its boxes are plain text with an `inputMode`.
- `EventSource` does not say why it was refused. `queries.ts` asks `/api/health` after that, and the answer says when it is only the free day at Cloudflare.
- Chrome on Android allows notifications and then throws when one is made (`alerts.ts`).
- A browser holds on to something on the page while the rest grows. The empty part at the end of a long list has `overflow-anchor: none`, or a jump into it runs on to the very end.

## SQLite
- Drizzle transactions with better-sqlite3 cannot be `async`. Talk to other services before or after, never inside one.
- Never copy `crm.db` without its `-wal` file while the CRM runs. `backupNow()` does it right.
- Timers longer than about 24 days fire at once in Node. Everything planned lives in a table that is checked every few seconds.
- A `+` in front of a column in a question, as in `activity.ts`, is no typo. It keeps SQLite off the index of that column, which holds everybody else's changes of the same minutes and takes longer with each of them.
- With `--watch`, as in `npm run dev`, Node sends messages of its own to a worker. `takeApart` in `web.ts` only listens to the ones with an answer or an error.
- When the computer sleeps nothing runs, and all of it is late at once on waking. Sends have a "too late" limit, so nobody gets a text at 3 in the morning.

## A local app is still on the internet
A website open in the same browser can send requests to `127.0.0.1`. The checks at the top of `server/app.ts` stop that: the `Host` header (against DNS tricks), `Origin`, `Sec-Fetch-Site` and a header of our own. Only the way back from Google is let through, and it checks its own one-time code.
