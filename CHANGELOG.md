# What changed

## Next

**Notifications**
- **A screen of their own:** Settings, Notifications. For each kind you choose whether it comes in the app, as a push notification, by email or by SMS. Missed calls, filled-in forms and meetings that are about to start are kinds of their own now, and go by what you chose for messages and meetings until you choose something else.
- **Push notifications on your phone,** also while the CRM is closed. With the CRM online, open it on your phone, add it to your home screen, and turn them on there. They stop when you sign out on that phone.
- **Email and SMS when you work alone.** Before, only teams got them. Both are off until you choose them. Email goes out from your main mailbox, SMS from your Twilio number.
- **A daily summary** of your tasks and meetings when you work alone too, once you choose it.
- **The step "Notify me" is called "Internal notification" now** and works like the one in GoHighLevel: choose Notification, Email or SMS, whom it goes to, and write it yourself. An email has a subject, Cc, Bcc and attachments, an SMS can have pictures, and both take your templates. It can go to an address or a number outside your team too. For a notification you choose what opens with a click: the contact, the conversation or the opportunity. In a team, followers of the contact can hear of it as well. "Send me a test" sends you one. What you have already goes on as it is.
- When more than three people wrote within a few minutes, the notification about all of them comes by email as well. Before, it only stood under the bell.

**Ask AI**
- **Projects and segments:** Ask AI makes, renames, archives and deletes them, and puts contacts, companies and opportunities into one when you say its name. Before, it could not look them up, so it said that it cannot set a project.
- **Many at once:** "set the project to Marketing for all of them" works, and so does any other field of many contacts, companies or opportunities. Past 25 it asks you first. Automations do not start because of it.
- It can do more of what you do by hand: bring back what you deleted, find duplicates, add a second email or phone number, change a note, rename or move a file, move or rewrite a planned message, change the never-email list, write into Company knowledge, change your website chat, turn booking pages and reminders on, read the answers to a form and take it offline, set when an agent starts, and delete a dashboard, form or website. Whatever goes out to people, shows in public or cannot be undone still waits for your yes.
- It can open every screen of the settings.

**Calls**
- **An AI voice calls for you, through your iPhone, with [Bluebox](https://blueboxphone.com):** connect it under Settings, Connections, next to Twilio. It begins with practice. Click Call and then "Call through Bluebox", or add the step "AI call" to an automation. It knows the task, the deal, the notes and your latest messages, and afterwards the call is in the conversation with what was said. It works at your own computer while that is on, and Bluebox's own service has to be open for you before it makes real calls.
- **Agreed to AI calls:** a contact shows when and how they said yes, and you can take it back there. A form can ask for it with a box of its own, once you switch that on. Automations and your list of calls only make AI calls to people who agreed, one at a time, and never at night where they are.

**Projects**
- **The project you pick at the top left counts on every screen now:** conversations, calls, calendar, tasks, automations, reports, files, Home, the search and Ask AI show only its people. Before, only contacts, companies and opportunities did. Calendars, automations, pipelines and everything else you set up stay in view, with only the people of that project in them.
- **No project** is a choice there too, for everybody who is not in one. All projects shows everybody.
- Turning on an automation, deleting a pipeline and the warning about two appointments at once still count everybody, and so do notifications and everything that runs by itself.
- An opportunity is always in the project of its contact. Move one of them and the other goes along. A pipeline has no project of its own any more.
- Segments and Projects moved from the sidebar into Settings, under Contacts. Old links still lead there.

## 1.6.1

**Hosting**
- Moving to Vercel, updating there and coming home now and then started one machine more than needed, which was deleted again after a few minutes at most. Two of the reasons are gone.
- What you save at the very moment your CRM at Vercel moves to its next machine, about once a night, arrives. Before, it could fail and the page loaded anew.
- At Vercel, your CRM stays open when Supabase does not answer for a while. Before, it could say that it cannot start although it was running.

**Contacts**
- Segments and Projects are always in the sidebar, each with a page of its own. Before, they only came once you had made one.

**Domains**
- Connecting Cloudflare gives Homou the permission to buy domains right away. Before, Cloudflare left that one out without saying so. If you connected earlier, the steps for adding it now match Cloudflare's page, click by click.

## 1.6.0

**Conversations**
- "Please stop", "wrong number, stop" and other clear ways to say it turn texts off like STOP does, and end emails too. "Remove my number" turns off texts only. When something else is said with it, such as "Stop! That sounds amazing", it is left for you to read. What stands below a reply is not taken for their own words, also when their email program speaks German, French, Spanish, Italian, Dutch or Portuguese.
- When somebody writes that they are a minor, or that the phone belongs to one, automations end for them and you get a notice. When they also ask to stop, do not disturb goes on.

**Email**
- **Email without Google:** connect Proton, Fastmail, Zoho or any other mail server with your password, or Resend with a key. Both are under Settings, Connections, below Google. Replies, bounces, automations and the daily limits work the same as with a Google mailbox, and only people in your contacts come in until you say otherwise.

**Ask AI**
- Say how hard AI should think in Ask AI: Low, Medium, High or Highest, in the list of models. With an OpenAI API key you can also get faster answers there, for twice the price.
- GPT-5.3 Codex can be chosen for as long as OpenAI offers it.
- Have an answer of Ask AI read aloud: the speaker below it.

**Home**
- While sample data is loaded, Home says so and removes all of it with one button. Notifications about the made-up people go too. Your own contacts and what belongs to them stay. What you added to a made-up contact goes with it.

**Other AI apps**
- **Connect Claude Code, Codex, Cursor, VS Code or a script of your own:** create a token under Settings, API & MCP, pick your app and paste the text it shows. It can do what you can do, texts and emails included, and keeps to who agreed to texts and to your never-email list. Choose "Ask me first" and whatever sends, deletes or starts something waits under For review until you say yes. No token can buy anything, change a password or change your team.

**Contacts**
- **Projects and segments:** for more than one product, or for several kinds of customers. Put contacts, companies, opportunities and pipelines into a project or a segment, one by one or many at once, and look at one project or at all of them. Every list says which one it shows. You find them in the menu of Contacts, under "Segments and projects". Until you make one, nothing looks different.
- **Lock a contact for 24 hours** when only you should write to them, from their page or the "..." menu of a conversation. Everybody sees who did it and until when. Teammates, AI and tools are stopped, automations wait and then go on where they were, and a planned message that comes due is not sent and keeps the Retry button. It holds on every computer that shares the CRM.
- When an out-of-office answer clearly says when somebody is back, automations wait until then, also without AI.

**For developers**
- An MCP server at `POST /api/mcp` with 15 tools, one of them `homou_request` for every other route, and the whole API at `/api` with the same token. What a token may do is in docs/api.md, "Personal API tokens".
- Contacts and companies go in and out as CSV files through the server, with your own fields and further emails and phone numbers. Nobody who opted out comes in as reachable, and the answer names everyone who was left as they were.
- `GET /api/events/stream` tells what changed as it happens. `POST /api/opportunities/counts` counts a pipeline, `POST /api/opportunities/query` takes `limit` and `offset`, and `GET /api/companies/existing` also finds a company by its `domain`.
- Never-email entries can be permanent (`sticky`) and can be stored as a SHA-256 digest, so the address itself is not kept.

## 1.5.0

**AI and what your company knows**
- **AI uses your Company knowledge everywhere:** AI research, AI write and AI decide in automations, suggested replies, emails, forms and websites. Before, mostly Ask AI and your agents did. Name a file in a prompt and AI finds it.
- **Every note, link, file and repository has a tag.** Pick it in the { } menu of an AI step, and AI goes by exactly that. They are made by themselves, and all of them stand under Settings, Custom values. A new title does not break an automation.
- Code is only looked at by Ask AI, your agents and AI research, or where you put its tag. A message to a person cannot hold such a tag, and an automation says so before you turn it on.
- An AI step of an automation can go without all this: More options, "Give it your business knowledge".

**Automations**
- **Make the panel beside the steps wider:** drag its edge. It keeps its width, one for emails and one for everything else.

## 1.4.0

**Websites**
- **Build a website without code.** Say what your business does, pick a look, and you have a finished one with your name, number and services in it. With an AI connected the texts are yours too.
- **Click what you see and change it.** 80 ready-made sections, layouts for 9 kinds of business, colors and fonts for everything at once. It is saved by itself, on a phone it fits by itself, and every step can be undone.
- **A code view** for everybody who wants to write it themselves, with every page and file. Bring in a website you have as a folder or a ZIP, and take yours away the same way.
- **AI can do all of it.** Click a section and say what should change, or ask Ask AI for a page. How it was before is kept.
- **Online with one click,** in your own Cloudflare account. It is free, however many people come. Before that it says what is missing, and takes you there. A price, a review or opening hours you did not fill in yet are never shown to visitors.
- **Visitors:** how many, from where, on which page, and who called, wrote or booked. Without cookies, so there is no notice to click away.
- Older versions, one for each day you work on it, copies, 301 redirects, header and footer tracking code, Google Analytics, Tag Manager and the Meta Pixel.
- Code from another service, such as reviews, payments or reservations, has a place of its own.
- **Offline is not an error.** On your own domain visitors then read "We will be back soon", with how to reach you.
- Your website chat and your booking calendar work on it.

**Forms**
- **Forms, surveys and quizzes,** with 16 ready-made ones, or described in a sentence. Several steps, questions that only show when they matter, files, and quizzes that find a result by points or by what people picked most.
- Put one on your website, open it with a button, send its link, or paste one line of code into any other website.
- **Whoever sends one becomes a contact.** The answers stand on their page, their own fields are filled in, and you can add tags or an opportunity.
- **A new start for automations:** "Form filled in", for one form, one result or a score.
- **An email for each answer,** next to the notification, once your mailbox is connected.
- See how many people opened it, where they stopped and what they chose. All answers as a file.

**Domains**
- **Buy a domain without leaving Homou.** It belongs to your own Cloudflare account, and you see the price of every year before you click. Only an owner can buy.
- Use a domain you have. Your DNS records are copied first, so your email goes on.
- Send a whole domain on to another address.
- If you connected Cloudflare before this update, domains need a few more permissions. Homou shows which ones.

**Texting approval**
- **Check any website the way phone companies do** before they let you text people in the US: the privacy policy, the terms, the boxes on your forms and more. On a website you built here most of it is put right with one click. For any other you get the words to copy.
- The check is also where you register for texting.

**Conversations**
- **See which emails were opened:** the envelope turns blue and open, in the list and in the conversation. Point at it in the conversation to see when. It needs open tracking to be on for that email.

## 1.3.0

**AI research**
- **A new step in automations.** Write what to find out and what you want back, and AI searches the web and reads what it finds. Later steps can use it, for example in an email.
- It needs an AI, and a Perplexity key to search the web. The Perplexity card under AI models has two parts now, AI search and AI chat, each with its own key. A search costs about half a cent, and free sign-up credit works for it.
- AI chat with Perplexity needs paid API credit. The card says so now when Perplexity refuses a key.
- **It can also read sites you are signed in to,** such as LinkedIn or Instagram. You sign in yourself, once, in the Homou app. AI only opens pages and scrolls there. It never clicks, types or sends.
- While your computer is off, people wait at the step. When it is back they go on by themselves, and a bar at the top says so.
- A step that uses your accounts can only be turned on by an owner.

**Conversations**
- **Conversations has three tabs:** Unread, which is where it opens, All and Starred. What you star stays in Starred, read or not.
- **Emails of a campaign show in All as soon as they go out**, also the ones from before this update. Until now you only saw them once somebody replied.
- **More filters in Conversations:** assigned to, follower, mention, direction of the last message, sent by hand or automated, channel, how the last call ended, tag, mailbox and number.
- Searching from Unread looks through all conversations.
- A star button at the top of every conversation.

**Automations**
- Turn off a step, and the people waiting at it go on to the next one.

**Hosting**
- Coming home from Vercel no longer leaves a machine running there for some minutes when a request came in at the same moment.

## 1.2.0

**Workspaces**
- **Several companies in one Homou:** click your company name at the top left to switch, or to add a workspace. Each has its own contacts, team, phone numbers, Google accounts, AI and settings.
- They share where Homou runs, your Supabase and your address. That works on your computer, at Cloudflare and at Vercel. At Cloudflare several workspaces need the $5 plan.
- Everybody sees only the workspaces they were added to, with one login for all of them. Add somebody by email, or under Workspaces on their page in Team. Whoever has a login already joins with a link and their usual password.
- When somebody leaves or is removed, their open work there belongs to nobody again, so somebody else can take it.
- At Vercel you choose how much memory Homou has, with the number of workspaces each size is good for and about what it costs. Vercel sets the prices.

## 1.1.3

- Looking at an email you sent in Gmail no longer counts as them opening it. Right after a tracked email goes out, Homou replaces your copy in Sent with the same email without the tracking, and Gmail deletes the first one after 30 days in the trash. Emails sent before this update still count.

## 1.1.2

- Screens open again after an update when your CRM runs online. Some stayed on "This screen could not be opened", also after a reload. If you see that, update and press Reload once.

## 1.1.1

- The faces of agents no longer disappear in the dark glass look.

## 1.1.0

**Setup**
- **The setup asks where your CRM should run:** on this computer, at Cloudflare or at Vercel, with what each one costs. The move starts right after the setup.
- It asks for your email and does not go on without a real one. You need it to sign in once your CRM runs online.
- It asks for your website, and AI writes "What do you do?" from it. You can change the text before you go on. No website? Say so and write it yourself.
- The sound button no longer lies on top of Settings.
- Home does not ask for Supabase any more when your CRM runs at Cloudflare, which brings its own database.

**You and your business**
- "Write with AI" is also in Settings, under Your business. Your old text is one click away.
- Your own logo: add it under Settings, Your business, and it takes the place of ours at the top left.
- Your own picture under My profile, also when you work alone. It stands with your name at the bottom left of the menu.

**Connections**
- When your CRM runs at Cloudflare for free, its card shows how much of the day's limit is used and warns you from 80%. Once it is used up, a proper page says at what time it is back, in your own time.
- OpenAI, Gemini, Grok and the others work when your CRM runs at Cloudflare. Only Claude did.
- When a connection stops working, a bar at the top of every screen says what is wrong, with one button to the fix. You can hide it until tomorrow, and it comes back if it is still not solved.

**Contacts, companies and opportunities**
- Change one field on many at once: tick them, press Edit field and give the new value. Undo gives every one its own old value back. Automations only start if you tick it. Without the tick, whoever reaches the goal of one by it, or was waiting there for exactly this, is done there and gets nothing more.
- Contacts, companies, the table of opportunities and the people of an automation show 50 to a page. The box at the top selects the page and offers all of them. Every stage on the opportunities board shows 50 and adds 50 more as you scroll.
- Your own fields can be in folders. Settings, Fields has one tab for the fields and one for the folders, every record has a section for each folder that you can close, and menus with fields are grouped the same way.
- Several conversations can be marked as read or closed at once, also without a team.
- You can assign contacts, companies, opportunities, tasks, appointments and conversations to yourself, also while you work alone. Lists have an "Assigned to" column and can show everyone's, yours or what nobody has, and several can be assigned at once.
- What you add is assigned to you by itself: contacts, companies, opportunities, tasks and appointments.
- An import asks whom to assign the people to, or leaves them unassigned. So does a list of leads for an automation.
- Every opportunity card shows whose it is at the top right. When only its contact is assigned, it shows that person paler, and a click on an empty face assigns it.
- Automations, filters, smart lists and dashboards know "Assigned to" while you work alone too, and fields of the type Teammate no longer need a team.
- "Agreed to texts" only changes when an answer is written down. Saving a contact, also through Ask AI, could set it for somebody who never agreed, and "Message many" then sent them offers.

**Automations and email**
- Automations can be in folders. They stand at the top of the list: open one, drag an automation onto it, or use "Move to" in its menu.
- An email that could not be delivered is called "Bounced" everywhere, opens and clicks are "tracked", and people who write back have "replied".
- Everything else goes on while thousands of people are added to an automation, also when they are shared out to your team or start a few at a time.

**Calendar and booking**
- Change the color of each calendar right on the Calendar page: open the menu under the month and click the dot next to its name.
- **The booking calendar on your own website:** "Add to your website" next to the booking link gives you one line to paste.

**Calls, AI and the rest**
- Calls can ring on your mobile or any other phone: here and there at once, there when nobody answers here, or only there. If you like, only in your hours, also with your computer off.
- You can say whose a number is, on the page of the number and on the page of a person under Team, also while you work alone.
- Dictate in Ask AI: click the microphone, talk, and read it before you send it. The app for Windows and Linux needs an API key of OpenAI or Groq for it. In Chrome without one, Google hears what you say and writes it down.
- Notifications on your computer come only while you are not looking at the CRM, open the right record with a click, and can be chosen under My profile, also when you work alone.
- Find leads, AI Agents and Automations start in the middle of the page while there is nothing in them yet.
- Files in messages, the previews of your booking page and website chat, and the Supabase SQL open in a small window of the app. When your CRM ran online they used to end with "Sign in to go on".
- Newer versions of the packages Homou is built from, and three security warnings in them are closed.

## 1.0.1

- Connecting a Google account from the app works again when your CRM runs online. It used to end with "Sign in to go on" in the browser.

## 1.0.0

The first version for everybody.

- Contacts, companies, opportunities, tasks, a calendar, files and reports, right on your computer.
- One inbox for texts, emails, calls and voicemail, with your own Google and Twilio accounts.
- Automations with texts, emails, calls, waits and questions, for one person or a list. Cold email from many inboxes with slow starts, limits and stopping at bounces.
- Booking links and a website chat on a small page in your own Cloudflare account.
- AI agents and Ask AI, with Claude, ChatGPT, Gemini, Grok and others, or a model on your own computer. They ask before they send.
- Your data in your own Supabase and on several computers, if you want that.
- An app for Mac, Windows and Linux that keeps itself up to date.
- Deleted contacts, companies and opportunities can be brought back for 30 days, with everything that belonged to them: by Undo, or under Settings, Data. Whoever writes, calls or books in that time comes back by themselves.
- The dialer is a call log now: play each recording, open its transcript, search in names, numbers and what was said, and filter by number, person and missed calls. The conversation shows the same on the call.
- Every phone number has a page of its own, with its name, whose it is, who rings, recording, transcripts, the voicemail greeting and its texts.
- Recording is a choice for each number, with a sentence that tells the other side. Numbers that were recorded before still are. Transcripts say who said what, 2.4 cents a minute at Twilio, off until you switch them on.
- An incoming call leaves the conversation unread, answered or not.
- A call can be handed over to a teammate or another number while it goes on, after asking them first or right away. If nobody takes it, it comes back.
- A voicemail greeting in your own voice, for all numbers, for one number or for the numbers of one person.
- Calls can ring your own phone too, also while the CRM is closed. Off until you switch it on, because Twilio charges for the second call.
- **Where an appointment happens** is a choice for each one: Google Meet, a phone call, a location or nowhere. Google makes the link by itself, and takes it off again when the place changes.
- **Teams:** as many people as you like. Each has their own contacts, number, mailbox, calendar and rights, and sees all of it or only what is theirs. Leads are shared out in turn, calls ring for several, and somebody who is away or leaves hands everything over with one click.
- **Run it online:** with one button the whole CRM moves to your own account at Cloudflare or Vercel, runs with your computer off, and comes back the same way. Your team signs in there from anywhere.
- **Connecting Google** is written down click by click, also for somebody who has never been there. Or one button copies the instructions for an AI agent that does it in your browser. When your CRM gets another address, it says that Google has to know it and shows how.
- **Your own email and calendar** stand under Settings, My profile, for everybody. Right after connecting one question says whose emails come in: only people in your contacts, or everybody who writes to you.
