# Setting it up

You can use the CRM right away. Everything below is optional, in any order. The screens in the CRM walk you through the same steps, so this page is for reading ahead and for when something does not work.

- [What needs what](#what-needs-what)
- [Start it](#start-it)
- [Claude](#claude)
- [Supabase](#supabase)
- [Google, with one or many inboxes](#google-with-one-or-many-inboxes)
- [Other mailboxes](#other-mailboxes)
- [Resend](#resend)
- [Cloudflare](#cloudflare)
- [Vercel](#vercel)
- [Booking links](#booking-links)
- [Website chat](#website-chat)
- [Websites](#websites)
- [Domains](#domains)
- [Forms](#forms)
- [Automations and cold email](#automations-and-cold-email)
- [Twilio](#twilio)
- [Phone numbers](#phone-numbers)
- [Bluebox](#bluebox)
- [Who gets texts](#who-gets-texts)
- [GitHub](#github)
- [Perplexity](#perplexity)
- [AI research](#ai-research)
- [Find leads](#find-leads)
- [Run it online](#run-it-online)
- [Test it](#test-it)
- [Practice mode](#practice-mode)
- [Backups](#backups)
- [If something looks wrong](#if-something-looks-wrong)

## What needs what

| | Works |
|---|---|
| Contacts, companies, opportunities, tasks, your calendar, files, reports, templates, import, export, backups | right here, with nothing connected |
| Automations and planned messages | right here as [practice](#practice-mode). For real once what they send with is connected, and while this computer is on |
| Email, Google Calendar, Meet links, invitations | with [Google](#google-with-one-or-many-inboxes). Email alone also with [any other mailbox](#other-mailboxes) or [Resend](#resend) |
| Texts, calls in the CRM, voicemail | with [Twilio](#twilio) and a phone number. Texts to US phones also need a registration, which takes a few days |
| Calls that an AI voice makes for you, through your iPhone | with [Bluebox](#bluebox), only at this computer |
| Building websites and forms, and looking at them | right here, with nothing connected |
| Putting them online, booking links, website chat, unsubscribe links, who opened or clicked | with [Cloudflare](#cloudflare). It puts small pages online, and the CRM stays on your computer |
| A domain of your own | with [Cloudflare](#cloudflare), and a card on your account there if you buy it, see [Domains](#domains) |
| Suggested replies, Ask AI, agents, everything AI writes | with an [AI](#claude) |
| AI that searches the web | with an [AI](#claude) and [Perplexity](#perplexity) |
| AI that reads a site you are signed in to, such as LinkedIn | with an [AI](#claude) and the Homou app, see [AI research](#ai-research) |
| Dictating in Ask AI | in Chrome, Edge, Safari and the Mac app by itself, everywhere with an API key of [OpenAI or Groq](#claude) |
| The same data on several computers of yours | with [Supabase](#supabase) |
| Teammates on their own computers, and everything going on while this one is off | by [running it online](#run-it-online), on your own account at Cloudflare or Vercel |

Whatever is missing says so when you use it, with why, the price and a button that leads there. **Settings > Connections** shows what each one adds and what you have already.

## Start it

**The app:** open Homou like any other program. Closing the window leaves it running, and its icon at the top of the screen (Mac) or next to the clock brings it back. **Quit** there stops it. Some Linux desktops show no such icon: open Homou again and the window is back, and Quit is in its menu under **File** (press Alt). **Settings > Data > This app** makes it open with your computer, and looks for new versions.

**From the folder, on a Mac:** double-click **Start Homou** in the folder. A window opens, then the CRM opens in your browser.
**From the folder, on Windows and Linux:** open a terminal in it, on Windows the Command Prompt, run `npm start`, then open http://localhost:4747.

Leave that window open while you use the CRM. Closing it stops the CRM. The address only works on this computer.

**From the folder to the app:** close the CRM in the folder and open the app. On the first screen of the setup, click **Take your data along** and choose the folder. Everything is copied, also your connections, and the folder stays as it is. Use only one of the two from then on, or people get things twice.

The first time, it asks for your name, email and website, what you want to keep track of and where it should run, and offers to fill itself with made-up people. You can skip everything except your email. What is left is listed on **Home**, under **Get set up**. Hidden that list? **Settings > Data > Show it on Home**.

Your computer can show new messages, calls and reminders while you are in another window: click the bell at the top left, then **Turn on**. Which ones, you choose under **Settings > Notifications**, also what comes by email and by SMS. In a browser the CRM has to stay open in a tab. The app does it by itself, also with its window closed. The app and a browser tab open at the same time both show them.

**On your phone** they come like those of any other app, also while the CRM is closed. The CRM has to run online for that.

1. Open the address of your CRM on your phone and sign in.
2. Add it to your home screen: in Safari tap **Share**, then **Add to Home Screen**. In Chrome it is in the menu.
3. Open it from there, go to **Settings > Notifications** and tap **Turn on** next to your phone.

An iPhone needs iOS 16.4 or newer. After 14 days without opening the CRM, or 30 days at most, a phone has to sign in again, and gets no notifications until then.

## Claude

Writes replies, runs your agents, answers questions about your data. Go to **Settings > Connections > Claude**.

- **Your Claude sign-in:** click **Use my Claude sign-in**. It shares the limits of the plan you already pay for. It says **Sign in to Claude**? Click that, and say yes on the page that opens. It says that it needs Claude Code? Install [it](https://code.claude.com), because the Claude app alone is not enough, then click **Check again**.
- **An API key:** paid by use, better when agents work all day.

Then say what your business does under **Settings > Your business**, and add what AI should know under **Company knowledge**: notes, links, files. Every agent can also have knowledge of its own.

Agents ask before they text or email anyone, until you change that.

## Other AI models

Claude is not required. Any one of these does the same, and you can connect as many as you like. They are all under **Settings > Connections**, and each card leads you to the page where the key is made.

| AI | From | Good to know |
|---|---|---|
| **ChatGPT** | OpenAI | Works with the ChatGPT plan you already pay for, or with a key that is paid by use |
| **Gemini** | Google | Set up billing for the key first. Without it Google may read what is sent and learn from it |
| **Grok** | xAI | Paid by use, apart from SuperGrok |
| **OpenRouter** | OpenRouter | One sign-in or key for hundreds of models from every company |
| **Mistral** | Mistral AI | Models from Europe |
| **DeepSeek** | DeepSeek | Very cheap. What you send is kept in China |
| **Groq** | Groq | Open models, very fast. The free plan is too small for agents |
| **Perplexity** | Perplexity | Needs paid API credit. The same card has the [web search](#perplexity) |
| **Ollama** | Your own computer | Free, and nothing you ask leaves it. Needs a strong computer |

**Which one does what:** choose the default, and one for quick jobs, under **Settings > AI**. Any chat, agent or AI step can use another one. A model that cannot see pictures or cannot work with your CRM says so before you choose it. Your limit per month counts all of them together.

**When one does not answer**, because the credit is used up or the company has a problem, the CRM says so and offers another one you have connected. It never changes by itself, because agents write to people.

## Supabase

Keeps all your data in a database of your own, and the same on every computer you use. The CRM works from a copy on the computer, so it stays fast and works offline. Every change goes to Supabase within seconds.

Go to **Settings > Connections > Supabase**.

1. **Make a project.** The free plan is enough, and an account takes only your email, no GitHub. Let Supabase generate the database password, you will not need it.
2. **Get a token** for that project: choose **Generate new token**, pick only that project, and allow the six things the CRM lists.
3. Paste the token and click **Show my projects**. It is used to set things up and never saved.
4. Pick the project.
5. Click **Create tables**. They go into a part of their own called `crm`. Nothing else in the project is read or changed. To see them in Supabase's Table Editor, choose `crm` instead of `public` there, or click **Open the tables** in the CRM.

**On a second computer:** start a new copy of the CRM, connect it to the same project and choose **Use it here**. Everything comes over. Your sign-ins do not, because they never leave the computer they were made on, so connect Claude, Google and Twilio there again if you want to work from it.

**One computer does the work.** Only one of them sends, checks for mail and runs automations, or people would get everything twice. The others can look and edit, and what you send there goes out from the one that works. To switch, click **Run it on this computer**.

**What it costs:** the free plan holds 500 MB, about a hundred thousand emails. Supabase pauses a free project that is not used for a week. The CRM tells you, and nothing is lost on the computer.

Changed the same thing on two computers at once? The later change stays, and the other one is kept for 30 days.

**After an update** of the CRM, your Supabase follows by itself. Update your other computers too: an older one stops syncing and sending and says so, and what you changed on it goes up once it is updated.

## Google, with one or many inboxes

Email and calendar, free. Google wants everyone who connects a program like this to make a small app of their own there. You do it once, in about 15 minutes, and every inbox signs in with it.

Go to **Settings > Connections > Google**. Every click is written down there, in Google's own words, with a button to copy everything you have to type.

**Let your AI agent do it:** choose **Copy the instructions** and paste them into an AI that can use your own browser, such as Claude or ChatGPT with their extension for Chrome. It does the clicking. You sign in, say yes to Google's rules and download the file, so the AI never sees the secret in it.

**Or do it yourself:**

1. **Open the right project.** Check the account at the top right and the project at the top left. Google likes to open another one. Make a project called Homou if there is none. Google wants 2-Step Verification switched on for the account first.
2. **Turn on Gmail and Calendar.**
3. **Give it a name.** Under Audience pick **External**, so that every account can use it.
4. **Add a home page and a privacy policy.** Google publishes nothing without them. You can use the ones of Homou, `https://homou.io` and `https://homou.io/privacy`, or your own.
5. **Publish it.** Otherwise everyone is signed out after 7 days. What Google says there about verification does not matter for an app of your own.
6. **Get the file for Homou.** Add the address the CRM shows you, under **Authorized redirect URIs**. Google gives out the file only this once.
7. **Bring the file here.** Drop it into the CRM.
8. **Connect your own account.** The button leads to **Settings > My profile**, where your own email and calendar stand. Google says the app is not verified. That is your own app: choose **Advanced**, then go on. Tick every box and choose **Allow**.
9. **Say whose emails come in:** only people in your contacts, or everybody. Then whoever you email with from now on becomes a contact, and newsletters are always skipped. You can change it at the account at any time.

**When the address of your CRM changes,** because you put it online or give it a domain, Google has to know the new one too, next to the old one. Accounts that are connected go on, but no other one can be connected before that. A yellow note under **Settings > Connections > Google** has each click and the address to copy, until you say that you added it.

Every inbox signs in the same way, also from other Google Workspaces, and each one asks step 9 once:

- **Your own**, one or several: **Settings > My profile**. With a team everybody connects theirs there, and nobody else can open it.
- **Shared ones** such as info@: **Settings > Connections > Google**. The whole team can write from them.
- **Many for automations:** **Automations > Mailboxes**, where **Paste a list** takes all of them at once.

Only your own Gmail? Choose the shorter way at the top.

**A Workspace says no?** Its admin has to allow your app once, for all its inboxes: in Google Admin under **Manage app access**, choose **Configure new app**, paste your client ID and pick **Trusted**. The CRM shows the link and the ID when it happens.

An app that Google has not checked itself takes 100 accounts in total. Need more? Make a second app.

It brings in the last 90 days of email with people who are already in your contacts. Whoever else writes comes in from then on, if you chose everybody. A teammate's own account brings in nothing from before.

## Other mailboxes

Email without Google: Proton, Fastmail, Zoho and every mail server that knows SMTP and IMAP. Go to **Settings > Connections > Other mailboxes**, choose where your mailbox is and type the password.

- **Proton Mail:** install Proton Mail Bridge on the same computer and sign in there. Bridge comes with the paid plans. It shows a password of its own for your mailbox, and that one goes into Homou.
- **Fastmail:** make an app password in the settings, under Privacy & Security.
- **Zoho Mail:** switch IMAP on in the settings of Zoho Mail first. With your own domain its servers can have other names. Zoho shows them, and you change them under **More options**.
- **Another mail server:** type the SMTP server and the IMAP server with their ports, as the help pages of your provider name them. Ports 465 and 993 use SSL/TLS, any other one STARTTLS, and you can change that under **More options**. Without an IMAP server it only sends.

To change the password or a server later, open the mailbox and choose **Change the login**.

New mail is looked for every two minutes, and right before a follow-up of an automation goes out. What came in before you connected it stays where it is, and nothing is marked, moved or deleted there. What you send from another mail app does not show up in Homou.

Your password stays on this computer, locked up, and is only ever sent to the server it was saved for, over an encrypted line. These mailboxes do not work while your CRM runs at Cloudflare, which opens no connection to a mail server. Microsoft takes no passwords any more, so Outlook does not work this way.

## Resend

Sends email from your own domain, for people who have an account there. Go to **Settings > Connections > Resend**.

1. Add your domain at Resend, put its records where you bought the domain, and wait until it says "Verified".
2. Make an API key with **Full access** and paste it here, with the address you write from.
3. **Replies and bounces** come in once your CRM [runs online](#run-it-online), because Resend has to reach it. The card shows the address and the events for a webhook at Resend. Paste the signing secret that Resend shows for it. Until then, choose another mailbox of yours under **Replies go to**.

Does the email of your domain come in at Cloudflare? Under **More options** the card has the code for an Email Worker that passes it on. What does not come in at Homou, it forwards to an inbox of yours, such as an email from somebody who is not in your contacts.

## Cloudflare

Puts your websites, forms, booking links, website chat and email open tracking online. Customers cannot reach your computer, so these, and unsubscribe links, need a small place on the internet. It runs in your own Cloudflare account, on the free plan, and the CRM sets it up.

1. Go to **Settings > Connections > Cloudflare** and click **Open Cloudflare**. Everything on that page is filled in. No account yet? Make one there first and confirm your email address.
2. Choose **Continue to summary**, then **Create token**, and copy it.
3. Paste it into the CRM and click **Connect**. It takes about a minute. A new address needs a few minutes more until it works everywhere.

What runs there cannot reach into your CRM. It knows your booking times and random codes for links. What people book or write there waits until the CRM collects it.

**Connected it a while ago?** Everything goes on, and you can put websites online with the token you have. Only domains need more than an older token allows. The CRM says so when you get there, with a list of what to add:

1. Open [your tokens at Cloudflare](https://dash.cloudflare.com/profile/api-tokens), find the one for the CRM, click the three dots at the end of its line and choose **Edit**.
2. To use a domain, click the pencil next to **Zone policy**, open **DNS & Zones** and tick **Edit** for **DNS**, **Zone** and **Zone Settings**.
3. To buy one as well, click the pencil next to **Account policy**, search for "registrar" and tick **Admin** for **Registrar: Domains**, not for the one called Sandbox. Cloudflare also wants a card and a default contact in your account.
4. Choose **Continue to summary**, then **Update token**. The token stays the same, so there is nothing to paste.

**Right times while the computer is off:** click **Allow** on the same card, and your booking page looks at Google Calendar by itself.

**Your whole CRM** can run there too: **Host it on Cloudflare** on the same card, see [Run it online](#run-it-online).

## Vercel

The other place your whole CRM can run, see [Run it online](#run-it-online). Vercel has no database, so your data is kept in your own Supabase. Connect [Supabase](#supabase) first, then Vercel.

1. Go to **Settings > Connections > Vercel** and click **Open Vercel**. The card says what to choose there.
2. Create the token, copy it, paste it into the CRM and click **Connect**. That alone costs nothing and moves nothing.
3. Click **Host it on Vercel** and pick how much memory it should have. All your workspaces share it, so each size says for how many it is recommended and about what it costs a month.

It costs more than Cloudflare. What the CRM says about the price is an estimate. Vercel sets the prices and bills you.

## Booking links

Needs Cloudflare. Google is optional, but without it only appointments in the CRM count as busy.

1. Go to **Settings > Calendars** and open a calendar, or add one.
2. Set how long, when, how much time in between and how far ahead.
3. Switch on its booking page and copy the link.

In a message, the `{}` menu puts the link in for you, with the person's name and email already filled in. People can move or cancel by themselves. New bookings show up in the CRM and in Google Calendar.

Once Twilio is connected, a page that asks for a phone number also has two empty boxes to agree to texts. Nobody has to tick one. Reminders by text only go to people who did.

## Website chat

A button on your website where people write to you. Their messages land in **Conversations** like any other. Needs Cloudflare.

1. Go to **Settings > Website chat** and switch it on.
2. Copy the one line of code and paste it into your website, just before `</body>`. It works with any website builder, and with Google Tag Manager. No website? You also get a page of your own with the same form. Send people its link.
3. Pick the color, the greeting and what it asks.
4. Click **Check my website**. It looks for what phone companies want to see before you may text, and says what to add.

The privacy policy and the terms are written for you from your business details. If your website has its own, enter their addresses instead.

## Websites

You build one without knowing anything about it, and it only needs Cloudflare once it goes online.

1. Go to **Websites > New website** and choose **Help me make one**. Four short steps: your business, what visitors should do, what you offer, and a look. With an [AI](#claude) connected the texts are written for you. Without one you get a finished layout with your details in it.
2. Click any text or picture to change it. **Add** has ready-made sections, **Look** changes colors and fonts everywhere at once. Everything is saved by itself, and nobody sees it yet.
3. Click **Publish**. It says first what is missing, such as a link that leads nowhere, and takes you there. Prices, reviews and hours you did not fill in yet are not shown to anybody until you do. The first time takes about a minute.

It then has a free address that ends in `workers.dev`, and you choose how it begins. Views cost nothing, however many there are. What you change later shows up after **Publish changes**. **Take offline** is in the same window. On a domain of your own, visitors then read "We will be back soon" with your phone number and email.

**History**, in the menu of a website, has how it was: each time you published, before AI changed something, and before the first change of each day. You can go back to any of them.

**You have a website already?** Bring in its files as a folder, a ZIP or one HTML file. **Code** shows every page as code, and Ask AI can change it when you say what you want.

**Visitors** counts who comes, from where, and who called, wrote or booked. It sets no cookies, so it needs no notice. If you add Google Analytics or a Meta pixel, a notice shows up by itself.

**Texting approval:** phone companies look at your website before you may text people in the US. **Texting approval check**, in the menu of a website, says what they would turn down and puts most of it right. It works for a website you have somewhere else too, and there you get the words to copy.

## Domains

A name like example.com for your website. Go to **Websites > Domains**.

**Buy one.** Cloudflare sells it at the price it pays itself, and it belongs to your account there.

1. Add a card to your Cloudflare account. The CRM has the link. Cloudflare may also want you to agree to its terms for domains once, on its own page.
2. The token needs the permission **Registrar: Domains**, see [Cloudflare](#cloudflare).
3. Search for a name, look at the price for the first year and the years after, and click **Buy**. Only an owner can, and it cannot be given back.
4. Cloudflare may send an email to confirm your address. Click the link in it, or the domain stops working after some days.

**Use one you have.** Type it in, and the CRM shows two nameservers. Enter them where you bought it, in place of the ones that are there. Your DNS records are copied first, so your email goes on. Look through them before you change over. It can take a day. If there is a website at that domain now, yours takes its place.

**Forward it.** A domain can also just lead to another address.

The certificate for https comes by itself, mostly within minutes.

## Forms

Go to **Forms** and click **New form**: a form, a survey or a quiz, from a ready-made one or from nothing. With an AI you can describe it instead.

1. Click a question to change it. Under it you choose where the answer goes in your CRM, and when the question shows.
2. Try it out next to it, then click **Publish**. On one of your websites it goes online together with the page.
3. **Share** has the link, a QR code, and the line of code for any other website.

Whoever sends it becomes a contact when they leave an email or a phone number. Answers stand on their page and under **Answers**, and a file of all of them is one click away. An automation can start with it, also only for a certain result.

A form that asks for a phone number also has two empty boxes to agree to texts, once Twilio is connected.

## Automations and cold email

An automation does a list of steps for a person: texts, emails, waits, questions, tasks, AI. Go to **Automations > New automation**. Describe it in a sentence, start from a ready-made one, or choose what starts it:

- **Something happens**, such as a new contact or a booking. It runs right away for that one person.
- **A list of people**, from a file or your contacts. Emails go out a little each day, from one or many inboxes. This is how you do cold email.

You can also add people by hand to any automation, at any time.

**Cold email, step by step**

1. Connect the inboxes under **Automations > Mailboxes**. Use domains you bought for this, never the one your business runs on. The switch in front of each one is only about automations: off, you still write from it by hand, and its email still comes in.
2. Look at the check next to each one: SPF, DKIM and DMARC. Without them most emails land in spam.
3. Make an automation for a list of people: write the emails, add the people, set the days and hours.
4. Choose **Try it in practice** first. A day takes a minute and nothing leaves the computer.
5. **Turn on**.

Each inbox starts slowly and sends a little more every day, up to its limit. Whoever replies, bounces or unsubscribes gets no more. A later email replies in the same thread or starts a new one, you choose. Replies land in **Conversations** with a label, such as "Interested".

Changed the steps while it is on? People get them after **Make changes live**. **Pause** holds everyone where they are, and **Carry on** goes on from there. **Stats** shows how every email, text and call did.

The computer has to be awake and the CRM open during your sending hours.

## Twilio

Texts, calls and voicemail. Paid. $1.15 a month for the number, about 1 cent a text, 1 to 2 cents a minute, 5 cents a minute to write out voicemails, and $19.50 once plus $1.50 a month for most businesses to be allowed to text US numbers. 200 texts and 200 minutes come to about $9 a month.

1. Go to **Settings > Connections > Twilio** and click **Create a Twilio account**.
2. In Twilio, upgrade from the trial. It asks who you are, for your address, a card and a first amount to load. A trial account does not work here.
3. On Twilio's first page click **Workbench** at the bottom. Under **Overview** copy the **Account SID** and the **Auth Token**. You do not need an API key. Paste both into the CRM and click **Connect**.
4. **Settings > Phone numbers** opens. Use a number you have at Twilio, or search for a new one and click **Buy**. Nothing is bought before that click, and you can get as many as you like.

People can call and text you right away. **You can call US and Canadian phones once Twilio has verified who you are.** That is free, happens on Twilio's own site and takes one to three days. **Texts to US numbers need registration first**, or phone companies block them. Click **Start registration** on the same page: the CRM asks for everything, checks it the way a reviewer does, sends it to Twilio and follows it until it is approved. The check of your ID happens on Twilio's own site. If Twilio does not take registrations from the CRM on your account, you send yours there too, with every line ready to copy. Buying a number needs no approval, only texting the US does. Plan one to three days for Twilio to verify your business, then up to a week for the review.

Calls ring in the browser while the CRM is open. When nobody answers, or it is closed, callers get voicemail. They can ring your mobile or any other phone as well, see below.

## Phone numbers

**Settings > Phone numbers** has every number and what it may do.

- **Get another one:** click **Get a number** and search by area code, city or a word. The button says what it costs.
- **Default:** people who do not know any of your numbers yet hear from this one. Everyone else hears from the number they know. You can pick another one next to the message box, in a step of an automation or for an agent.
- **For each number:** click it for a name, whose it is, who rings, and its own greeting. When somebody else gets the number, that greeting does not go along.
- **Recording and transcripts**, for each number: off at first. Recording is a quarter of a cent a minute, a transcript 2.4 cents. Twilio also keeps every recording and voicemail, for a twentieth of a cent a minute each month: 1,000 minutes are 50 cents a month. The CRM has a copy of its own, so you can delete them at Twilio. A computer voice tells the other side, because in many places everybody on the call has to agree. For transcripts Twilio wants you to accept its AI terms once, and the switch leads there. You find both in the dialer and in the conversation.
- **A greeting in your own voice:** click **Record your own** or **Add a file**, listen, then **Use it**. Callers hear it with the CRM closed too.
- **Ring your mobile:** open the number and choose under **Calls**: here and on another phone, here and then another phone, or only another phone. In a team that phone can also be the last one, when nobody answers. Switch on **Only in my hours** and it rings there only then. Twilio keeps your hours, so the mobile is quiet at night with your computer off too. It is off at first, because Twilio charges for the second call. Whoever answers presses 1 to take the call, so the voicemail of that phone never gets a customer. It works once Twilio has verified who you are, like every call to a US or Canadian phone.
- **Hand a call over** in the call window: ask a teammate first while the customer hears music, or hand it over right away. If nobody takes it, it comes back to you, and then to voicemail.
- **No longer needed?** Open it and click the three dots. **Stop using it here** keeps it at Twilio, which still charges for it. **Give it back to Twilio** ends that, and you may not get the same number again.

## Bluebox

[Bluebox](https://blueboxphone.com) is an app on your own computer. **Its AI voice makes the call, not you:** it says for whom it calls, and that it is an AI when they ask. It calls through your iPhone. It is optional. If you have Twilio, your calls go on through it until you choose real calls here. Texts, calls to you and calls you talk in yourself still need Twilio.

**What you need:** an iPhone, a Mac with an Apple chip and macOS 14.4 or newer, and a key from Bluebox. The first call is free, then they plan to ask $9.99 a month. On January 2, 2027 they were not giving out keys yet. Without one you can connect it, but nobody is called.

**What goes to Bluebox:** its voice runs on their servers, not on this computer. For each call they get what your CRM knows about that person, up to 2,000 characters: name, company, fields, notes, the deal, task or appointment, and your latest messages.

1. Get Bluebox and start it on this computer.
2. Go to **Settings > Connections > Bluebox**. It stands under **1 more**, next to Twilio. Click **Connect**.
3. It begins with practice, where nobody is really called. For real calls choose **Your iPhone** under **How it calls**.

**One click calls.** Click **Call** on a contact and then **Call through Bluebox**. If you switched on in Bluebox that it asks before each call, your Mac asks once more.

**In an automation** the step **AI call** does the same while this computer is on. It only calls people who agreed to AI calls, one after another, in your hours for messages and from 8 in the morning to 9 in the evening where they are. Whoever is left out has the reason next to them.

**Who agreed** stands on each contact under **AI calls**. Write it down there when somebody told you, and take it back there with **They want no more AI calls**. A text with STOP takes it back too. To ask for it on a form, open the form, click the phone number and switch on **Ask about AI calls**. Your list of calls also leaves out whoever did not agree, as long as Bluebox makes its calls.

- **Afterwards** the call is in the dialer and in the conversation, with what was said when Bluebox heard it. It counts as answered only when the CRM heard them say something. Calls that never began are not kept.
- **Practice** with a sample person is kept too, marked as practice, so you can try out everything that comes after a call. Practice with somebody real leaves nothing here, and starts no automation.
- **Nobody is called twice by mistake.** When Bluebox takes long to answer, the CRM waits and looks there what became of the call. It does not start it again, and you get a notice when Bluebox refused it after all.
- **Does it say it is locked?** Run `~/.local/bin/bluebox console` once in a terminal, or `pnpm bluebox console` in its folder if you run it from the source. It opens Bluebox in your browser, and from then on the links here work too.
- **Does the CRM say it cannot read the key, or that Bluebox is too old?** Get the newest Bluebox. If yours keeps its data in a folder of your own, start the CRM with `BLUEBOX_DATA_DIR` set to that folder.
- **Twilio as well?** While Bluebox is set to practice, every call goes through Twilio as before, and **Use Bluebox** in the dialer practices. Once you choose your iPhone under **How it calls**, your list of calls goes through Bluebox, and everywhere else you pick one of the two with each call. A list that is going stops when you change this, until you click **Go on by itself**.
- **Only here:** it works at the computer it runs on, not for teammates who sign in from their own and not while your CRM runs online. Its settings stay on this computer, also when you move your CRM or connect Supabase.

## Who gets texts

Phone companies want a yes from everybody who gets automated texts. So automations and AI agents only text people who

- ticked a box in your website chat or on a booking page,
- texted you START, or texted you themselves within the last day,
- or agreed another way that you wrote down, on their page under **Texts** or for a whole list.

Everybody else is left out, and the CRM says why. What you write yourself always goes out, except to people who asked for no texts. Whoever replies STOP, or "please stop texting me", gets no more.

An export of your contacts says who agreed to which texts, when and where, and who is not to be contacted. An import reads it back. A yes in a file only counts for a number nobody was asked about yet, so it never takes the place of a no.

What people agreed to is kept with them, word for word, with the time and the page. Once your registration is approved, everybody who ticks a box gets one text that confirms it. Whoever ticked one while you were still waiting gets it right before your first automatic text to them.

## GitHub

Lets agents check answers against the code of what you sell. Go to **Settings > Company knowledge**, or the **Knowledge** of one agent, and add **Code from GitHub**. Use the GitHub tool you are signed in to, or paste a token that can only read. A public repository needs neither: paste its address. Files that hold secrets are left out, and anything that looks like a key is blanked out.

## Perplexity

Go to **Settings > Connections > Perplexity**, under AI models. It is folded away there until it is connected. The card has two parts, and each has a key of its own:

- **AI search** looks up people and companies on the web for the [AI research](#ai-research) step. The AI that reads what comes back is [connected on its own](#claude). About half a cent per search, and free sign-up credit works.
- **AI chat** uses Perplexity as your AI throughout Homou, instead of Claude or ChatGPT. It needs paid API credit. With free sign-up credit alone Perplexity refuses the key, and AI search is not affected.

1. Click **Open API keys**, make a key and copy it. The same key can go into both parts.
2. Paste it and click **Connect**. For AI chat, click **Set up** first. It is tried once, for far less than a cent, and then kept encrypted.

API credit is separate from a Perplexity Pro or Max plan. You buy it on [Perplexity's billing page](https://console.perplexity.ai/project/billing).

What AI searches for goes to Perplexity, such as a name and a company. When the credit is used up or the key stops working, the CRM says so on every screen, with a button to where it is solved.

## AI research

A step in an automation. Write what to find out and what you want back, and later steps can use the answer, for example in an email. It needs an [AI](#claude), and [Perplexity](#perplexity) to search the web.

**How deep?** sets how much it may look. Quick is one search, Normal up to 3 searches and 3 pages, Thorough up to 6 searches and 8 pages. At Perplexity a look-up costs at most 0.1, 1.5 or 3 cents, plus what your AI costs.

**Sites you are signed in to,** such as LinkedIn or Instagram, need the Homou app: the download, or on a Mac the one from `npm run app`. Run that again after an update.

1. Open the step in the app and click **Add an account**.
2. Pick the site or type its address.
3. Sign in on its own page, then click **Done**.

It also looks in your **Company knowledge**, so a prompt can name a file you added there. To point it at exactly one note, link, file or repository, pick it under **Company knowledge** in the { } menu of the prompt.

What to know:
- AI only opens pages there and scrolls, up to 5, 10 or 20 times by how deep. It never clicks, types, posts or sends, and the pages for messages, notifications and settings stay closed.
- The sign-in stays in the app on that computer. What AI reads there goes to the company behind your AI.
- That computer has to be on with Homou open. While it is not, people wait at the step, and go on by themselves when it is back. Turn **Go on by itself** off to press **Resume** yourself.
- With several computers, sign in on the one that runs your automations. With your CRM online, that is the one you put it online from.
- With a team, only an owner can turn on or try a step that uses accounts.
- To the site these are your own visits. LinkedIn, for one, shows people who looked at their profile. Some sites forbid reading them this way in their terms and may limit your account.

## Find leads

**Find leads** holds the platforms you find people on, such as Apollo or A-Leads, each on a tab. Pick one from the list or type its address, then sign in on its own page.

Most of them forbid being shown inside a web page, so in a normal browser they open in a window next to the CRM. In the app they fill the page, and you stay signed in.

**A Mac app for the CRM in this folder:** open Terminal in the folder of the CRM and run `npm run app`. After a minute there is a **Homou** app in that folder. Drag it to your Dock. It starts the CRM by itself, and stops it when you quit. Closing the window only puts it away, so what is planned still goes out. The first time, your Mac may ask if Homou may use the folder it is in. Allow it.

**Exports:** when you export a list as a CSV file, the app catches it and offers to add the people to an automation or to your contacts. In a browser, drop the file on the page, or turn on **Watch my Downloads folder**. It only opens new CSV files, and only keeps the ones with people in them.

After an update of the CRM, run `npm run app` again.

## Run it online

Then your CRM goes on with this computer off, and your team signs in from anywhere. It runs on **your own account** at Cloudflare or Vercel, and you can bring it back whenever you like.

1. Connect your account under **Settings > Connections**, at [Cloudflare](#cloudflare) (recommended) or [Vercel](#vercel).
2. Click **Host it on Cloudflare**. What it costs stands there before anything happens.
3. Choose a password and turn on six digits from your phone, in the same window. At this computer nobody asked you for that, online everybody signs in like that. Teammates set up both when they open their link.

That is all. You can go on working while it is prepared. Then it closes on this computer, everything is copied and counted on both sides, and it opens online under an address of its own. That takes a few minutes, longer with many files.

**Your own domain,** such as `crm.example.com`: open Homou on the computer you put it online from and click **Use your own domain**. At Cloudflare you pick one of the domains in your account, at Vercel you type it and enter the record the page shows. The page looks by itself until it works. Then everything leads there: links, invitations and booking links. The address from before still leads to it.

**Afterwards**
- The app opens your CRM online. In a browser it is at its own address, for you and for your team.
- This computer does nothing by itself any more, so nothing goes out twice. It may be off. Keep it all the same: only from there you can update your online CRM, change its domain, bring it back, or get in again without your password.
- Mailboxes, your phone number and Supabase go on without a new sign-in. **First thing to do there:** tell Google the new address, or no other Google account can be connected. Each click is under **Settings > Connections > Google**. The same goes for a domain of your own that you add later.
- Your booking page stays where it is.
- At Vercel you can change the memory at any time, on the card under **Settings > Connections > Vercel** or on the page of this computer. Your CRM pauses for a few seconds.
- Not online: AI through the sign-in on your computer (it takes an API key there), and lists that come in by themselves from your Downloads folder. Lead platforms still open inside the app on the computer you put it online from.

**An update of the app** brings your online CRM along. It stops for a minute or two for that, and when the update changes how the data is kept, it is tried on a copy first.

**To bring it back,** open Homou on the computer you put it online from. In the app, Settings > Connections leads to the page of this computer. In a browser it is `http://localhost:4747`. There, click **Bring it back to this computer**. Everything that happened online comes along. A locked copy stays at the company until you remove it.

**A copy to keep:** once it runs online, there is **Download a copy** under Data and backup in Settings > Connections, with everything in one file. Homou on a computer can go on with it under Settings > Data.

**Lost your password or your phone online?** The same page has **Choose a new password** at its end. In the app, the sign-in page leads there. After the new password it asks for the six digits anew.

Something interrupted it? It goes on by itself, every minute while Homou is open and when it starts again. Only one of the two ever does the work. If this computer goes away in the middle of an update, your online CRM goes on by itself after about ten minutes with what it has.

**The token ran out?** Your CRM goes on. The page asks for a new one when there is an update to bring.

## Test it

Every card under **Settings > Connections** has a **Test it** button. It does what the connection is for, shows each step, and says how to fix what does not work. Afterwards it takes away what it made.

| | What it tries | Cost |
|---|---|---|
| Claude | One short question | Far less than a cent, or part of your plan |
| Supabase | Writes a record and a file, reads them and deletes them | Free |
| Google | Sends yourself an email and adds an event, then removes both | Free |
| Other mailboxes, Resend | Signs in and sends you one email | Free |
| Twilio | Your numbers, what answers your calls, your balance and your registration. Nothing rings | Free |
| Bluebox | Whether it runs. Nothing rings | Free |
| Cloudflare | Opens your page, tracks an open, books a time and cancels it | Free |
| GitHub | Reads one file | Free |
| Perplexity | One quick search for AI search, two short questions for AI chat | Far less than a cent |

The Twilio card can also text or call your own phone. That costs a cent or two, and the button says so.

## Practice mode

It starts switched on. Texts and emails are saved and marked "Practice, not sent".

- Once Google or Twilio is connected, what you send there **goes out for real**, even with practice mode on. That includes automations you have already turned on.
- To turn it off, go to **Settings > Data**. Anything not connected then cannot send at all.
- Sample people never get real messages.

## Backups

The CRM saves a copy every day it runs and keeps the last 14. To make one now: **Settings > Data > Back up now**.

Before an update changes the database, a copy goes to `data/backups/updates`. The last three are kept there, also of what was in Supabase.

Those copies stay on this computer and leave out uploaded files. **Settings > Data** shows where the `data` folder is. For a full copy, close the CRM and copy the whole folder to another drive, including the hidden file `.key`. Without that file, the sign-ins cannot be read and everything has to be connected again. Whoever has the folder can read all of it.

**Go back to a backup:** click **Go back** next to it under **Settings > Data**. How things are now is saved first, so you can change your mind. The CRM starts anew, which takes a few seconds.

What you added after that backup is gone. Automations, agents and planned messages from back then stay on hold, because much of it has gone out since, first emails to a list too. Home and the menu say what is waiting, and one click turns them on again. **Undo**, or going back to the backup of how things were before, lifts the hold by itself.

**When the CRM does not start any more:**
1. Close the CRM.
2. In the `data` folder, move every file whose name starts with `crm.db` somewhere else.
3. Copy the backup you want from `data/backups` into `data` and rename it to `crm.db`.
4. Start the CRM. If you change your mind, put the old files back.

## If something looks wrong

- **"The CRM has stopped", or the page does not open:** start it again.
- **The app says the CRM is already running:** it also runs from a folder. Click **Close it and go on**, and it asks whether to take that data along. No such button? Close that one yourself, then click **Try again**.
- **The Mac app does not update itself:** it has to be in your Applications folder.
- **A screen looks odd:** reload it.
- **It says the port is already in use:** the CRM is probably open already, at http://localhost:4747. If nothing is there, restart the computer.
- **It says the data was last used with a newer version:** an older CRM opened it. Update this one, or start the newer one. Nothing was changed.
- **It says it could not update your data:** everything is as it was. Start it again, and make room on the disk if it asks for that. The version you had before still works with your data.
- **It asks for a newer Node:** get it from https://nodejs.org, then start again.
- **AI does something you do not want:** Settings > Connections > Claude > **Pause all AI**.
- **A connection stops working:** its card under Settings > Connections says why and what to click. **Test it** finds out more.
- **Emails do not come in:** the inbox says whose do as long as there are none. **Change** next to it leads to the account. **Left-out emails** in the menu at the top of the inbox has the newsletters.
- **Texts do not arrive:** look at the number under Settings > Phone numbers. It is probably not registered yet.
- **Somebody got no reminder by text:** look at **Texts** on their page. They probably did not agree to texts.
- **Emails of an automation do not go out:** open it. The top says what it is waiting for.
- **Start over:** close the CRM and move the `data` folder somewhere else. The next start is a new one.
