<p align="center"><img src="web/public/favicon.svg" width="56" alt=""></p>
<h1 align="center">Homou</h1>
<p align="center">A CRM with contacts, inbox, pipelines, booking links, cold email and AI agents in one place.<br>Runs on your own computer, for you alone or for a whole team. Free and open source.<br><a href="https://homou.io">homou.io</a>. The name is Greek for "together".</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.webp">
  <img alt="Home: who is waiting for a reply, what is on today and what sits still" src="docs/images/home-light.webp">
</picture>

## Download

| | | Then |
|---|---|---|
| **Mac**, M1 or newer | [Homou-mac-arm64.dmg](../../releases/latest/download/Homou-mac-arm64.dmg) | Open it and drag Homou to Applications |
| **Mac**, Intel | [Homou-mac-x64.dmg](../../releases/latest/download/Homou-mac-x64.dmg) | The same |
| **Windows** | [Homou-win-x64.exe](../../releases/latest/download/Homou-win-x64.exe) | Open it. Windows warns you, see below: **More info > Run anyway** |
| **Linux** | [Homou-linux-x86_64.AppImage](../../releases/latest/download/Homou-linux-x86_64.AppImage) | Allow it to run: right-click, **Properties > Executable as Program**. Then open it |

It needs macOS 13 or newer, or Windows 10 or 11.

**The warning on Windows** says "Windows protected your PC". It comes with every program that is not signed, and this one is not, because the certificate costs money every year. Your browser may ask before that whether to keep the file: keep it. A Windows 11 with Smart App Control switched on does not open programs like this one at all. The Mac app is signed and was checked by Apple.

Everything is inside, and there is nothing else to install. It keeps itself up to date: when there is a new version it says so, and one click puts it in.

Closing the window leaves the CRM running, so what you planned still goes out. Its icon at the top of the screen (Mac) or next to the clock opens it again, and **Quit** there stops it.

Used it from a folder before? The first screen of the setup takes your data along.

## Or run it from this folder

For when you want to look inside or change something. You need [Node](https://nodejs.org) 24 or newer.

**On a Mac**
1. Click **Code** at the top of this page, then **Download ZIP**, and unzip it. Or use `git clone` with the address it shows.
2. Double-click **Start Homou**.
3. Answer a few short questions, and look around with made-up people if you like.

**On Windows or Linux**, open a terminal in the folder and run this. On Windows take the Command Prompt, because PowerShell often refuses `npm`:
```
npm start
```
Then open http://localhost:4747.

The first start installs what it needs and takes a minute or two. Keep the window open while you use the CRM. Closing it stops the CRM.

> Your Mac says it cannot check **Start Homou**? That happens with downloaded files. Open **System Settings > Privacy & Security**, scroll down and choose **Open Anyway**. It asks once.

## What it does

| | |
|---|---|
| **Inbox** | Texts, emails, calls and voicemail with one person, in one conversation |
| **Contacts and companies** | Your own fields, tags, lists that fill themselves, import, find and merge doubles |
| **Pipelines** | Drag deals from stage to stage. See what sits still and what it adds up to |
| **Websites** | Build one without code: say what you do, pick a look, change what you see. Or write the code yourself, or let AI do it. Online in your own Cloudflare account, with any number of visitors for free, and with numbers about who comes |
| **Domains** | Buy one in the CRM, or use one you have. Send a domain on to another address |
| **Forms, surveys and quizzes** | On your website or any other. Answers become contacts and start automations |
| **Website chat** | A button on your website, or a page of its own. Messages land in your inbox, and people can agree to get texts |
| **Phone numbers** | Buy them in the CRM, as many as you like. Texts, calls and voicemail from the number each person knows |
| **Calendar and booking links** | Send a link, people pick a time that is really free, Google Calendar stays in step |
| **Automations** | Emails, texts, calls, waits and questions in one flow. It starts when something happens, or with a list of people. Draw it, or describe it and let AI draw it |
| **AI research** | A step in an automation that looks a person or company up on the web, also on sites you are signed in to, such as LinkedIn. There it only reads |
| **Cold email** | An automation for a list: from many inboxes, with follow-ups, tests of two wordings, limits per inbox and replies in your inbox |
| **Teams** | As many people as you like, for free. Each with their own contacts, number, mailbox, calendar and rights. Leads shared out in turn, calls that ring for several, and reports for each person |
| **AI agents** | Answer leads, qualify, book, follow up. Each with its own knowledge, and they ask before they send until you allow more |
| **Ask AI** | Ask about anything in your CRM, or have it done. A chat of its own in the menu, and one click away at the top right of every screen, where it sees what you see |
| **Reports** | Build dashboards from everything above |
| **Find leads** | Your lead platform next to the CRM, and its exports straight into an automation |

<p>
  <img width="49%" alt="A conversation with texts, emails and everything known about the person" src="docs/images/inbox-light.webp">
  <img width="49%" alt="A pipeline as a board" src="docs/images/pipeline-dark.webp">
</p>
<p>
  <img width="49%" alt="How an email campaign went: opened, replied, interested, won" src="docs/images/campaign-light.webp">
  <img width="49%" alt="Reports" src="docs/images/reports-dark.webp">
</p>

**What it can stand in for:** GoHighLevel, HubSpot or Pipedrive when you work alone, Instantly or Smartlead for cold email, Calendly for booking links, Wix or Squarespace for a business website, Typeform for forms. Not everything they do is here, see [What it does not do](#what-it-does-not-do).

## What works where

| | |
|---|---|
| **Right here**, with nothing connected | Contacts, companies, opportunities, tasks, your calendar, files, reports, import and export. Building websites and forms. Texts, emails and automations as practice, and calls through your own phone |
| **Needs a connection** | Email and Google Calendar: Google. Texts, calls and voicemail: Twilio, and for US phones a registration. Putting websites and forms online, domains, booking links, website chat, unsubscribe links and who opened an email: Cloudflare. Everything AI does: an AI. Several computers of yours: Supabase |
| **Needs all of it online**, on your own account at Cloudflare or Vercel | Teammates who sign in from their own computer, and everything going on while your computer is off or asleep |

You do not have to remember any of this. Use something that needs a connection, and the CRM says why, what it costs and how long it takes, leads you there and brings you back.

## Connections

Nothing has to be connected to start. Each one adds something, and the CRM shows you the steps.

| | What you get | What you need | What it costs |
|---|---|---|---|
| **Claude** | AI everywhere | Claude Code signed in on this computer, or an API key | Part of your Claude plan, or pay per use |
| **Any other AI** | The same, instead of Claude or next to it: ChatGPT, Gemini, Grok, OpenRouter, Mistral, DeepSeek, Groq, Perplexity | An API key, or your ChatGPT plan | Part of your ChatGPT plan, or pay per use |
| **Ollama** | AI models that run on your own computer | A strong computer | Free |
| **Google** | Email and calendar, any number of inboxes | A Google account and 15 minutes for the setup, or an AI agent that does the clicking | Free |
| **Other mailboxes** | Email with Proton, Fastmail, Zoho or any mail server. Not while the CRM runs at Cloudflare | The password, or an app password | Free |
| **Resend** | Sends email from your own domain. Replies come in once the CRM runs online | A Resend account and a domain | Free to start |
| **Twilio** | Texts, calls, voicemail | A Twilio account that is not on trial | About $1.15 a month for a number, 1 cent a text, 1 to 2 cents a minute. US texting needs a registration: $19.50 once and $1.50 a month for most businesses, $2 a month without a tax ID |
| **Bluebox** | An AI voice that makes calls through your iPhone and writes down what was said | [Bluebox](https://blueboxphone.com) running on this computer, with a key from them. A Mac and an iPhone for real calls | Planned by Bluebox: first call free, then $9.99 a month. Your phone plan counts too |
| **Cloudflare** | Puts your websites, forms, booking links, website chat and email open tracking online, with one-click unsubscribe. Sells domains. Can run your whole CRM | A Cloudflare account. To buy a domain, a card on it | Free to start. A domain costs what Cloudflare pays for it, for each year |
| **Vercel** | Can run your whole CRM, with your data in your Supabase | A Vercel account on the Pro plan, and Supabase | From about $34 a month. An estimate, Vercel sets the prices |
| **Supabase** | Your data in your own database, on every computer you use | A Supabase account | The free plan is enough to start |
| **GitHub** | AI can look things up in your code | A GitHub account | Free |
| **Perplexity** | AI can research people and companies on the web | A Perplexity account. Free sign-up credit is enough to start | About half a cent a search |

Each one has a **Test it** button. It tries the real thing, step by step, says how to fix what does not work, and takes back what it made.

Step by step: [docs/SETUP.md](docs/SETUP.md).

## Your data

- It lives on your computer, and nowhere else unless you connect Supabase. **Settings > Data** shows the folder. Deleting or updating the app leaves it alone.
- Nothing is sent to anyone unless you connect them: no account, no tracking, no analytics. By itself the downloaded app only asks GitHub every four hours whether there is a new version. On Windows and Linux it also gets the dictionary for its spell check from Google. With an AI connected, what it needs for an answer goes to the company behind it, and nowhere at all with Ollama. If you dictate in a browser without an API key of OpenAI or Groq, the browser writes it down, and Chrome sends the sound to Google for that. With Google, Twilio, Cloudflare or Perplexity connected, they get what they need to do their part.
- Keys and sign-ins are stored encrypted on your computer and never go to Supabase. A site you add for AI research is signed in to inside the app. That sign-in stays on this computer too, but it is not encrypted.
- **Backups:** one a day while it runs, the last 14 are kept in `data/backups`. For a full copy, close the CRM and copy the whole `data` folder. It holds your sign-ins, so treat it like a password.
- **Practice mode** is on at the start. Texts and emails are saved but not sent, until you connect an account that can.

## Update

Your data stays where it is.

- **The app:** says when there is a new version. Click **Update now**. It also looks when you ask it to, under **Settings > Data**.
- **With git:** close the CRM, run `git pull`, then start it as always.
- **With a download:** close the CRM, download it again, and move your `data` folder into the new one.

The database is brought up to date at the next start, after a copy of it was saved. A connected Supabase follows by itself. With several computers, update all of them.

## What it does not do

**Not there yet**
- **An app for your phone.** Once your CRM runs online, it opens in the browser there.

**Good to know**
- **It lives where you want it.** On your computer, or with one button under Settings > Connections on your own account at Cloudflare or Vercel. There is no hosted version of ours, and nobody but you has your data. Do not put the folder on a server by hand: without that button nobody would have to sign in.
- **It works while it is open.** With the computer asleep or the CRM closed, nothing comes in and nothing planned goes out. New messages are picked up afterwards. A text that is hours late is held back and marked, so nobody gets it at 3 at night. Booking links keep working.
- New email and texts show up within seconds, not instantly.
- No AI on the phone, no payments and invoices, no online shop, no social media posts.
- No email warm-up. Limits grow slowly instead. [Why](docs/DECISIONS.md#sending)
- Opens are an estimate, as they are everywhere. Replies and bounces are exact.
- The phone line is a US number and calls the US and Canada. A number without a country code is read as American.
- It runs on Windows and Linux too, but is used and tested most on a Mac.

You are responsible for what you send. Know the rules for cold email and texts where the people you write to live.

## Help build it

[CONTRIBUTING.md](CONTRIBUTING.md) gets you going in two commands. Found a security problem? [SECURITY.md](SECURITY.md). What changed from version to version: [CHANGELOG.md](CHANGELOG.md).

[MIT](LICENSE). What is inside and was made by others: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). Not connected to any of the companies named here. Their names and [logos](web/src/assets/logos/README.md) belong to them.
