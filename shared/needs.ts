import { CARDS, cardLink, MY_ACCOUNT, type ConnectionKey } from './connections.ts'

/**
 * What the parts of the CRM need before they work, and the only words for it. Screens, buttons, errors, checks and AI all
 * take them from here, so the same thing is never explained in two ways.
 */
export type Need = {
  /** What comes after "needs". */
  name: string
  /** Why it cannot work without. */
  why: string
  /** Null: nothing to pay or wait for, or it does not exist yet. */
  costs: string | null
  takes: string | null
  /** What still works. */
  without: string
  /** What you get with it, for lists. */
  adds: string
  /** Where it is set up. Null: the CRM cannot do this yet. */
  to: string | null
  /** On the button that leads there. */
  action: string
  /** In a sentence, when there is more to do than the button says. */
  first?: string
  /** Set up, and only waiting for somebody else now. */
  soon?: string
  /** What is still up to you then. Without it there is only waiting. */
  next?: { action: string; to: string }
}
/** What a connection costs and gives is said on its card, and here the same. */
const card = (key: ConnectionKey) => { const { costs, gives } = CARDS.find(c => c.key === key)!; return { costs, adds: gives, to: cardLink(key) } }

/** A detail about you that messages and pages fill in by themselves. */
const detail = (name: string, action: string, field: string, page = 'profile') => ({ name, why: 'It is filled in from what you saved about yourself and your business, and this is still empty there.', costs: null, takes: 'A few seconds', without: 'Everything that does not use it works.', adds: 'Filled in wherever a message or a page uses it.', to: `/settings/${page}#${field}`, action })

/** The ones that are a connection are called like its card, because errors carry that name. */
export const NEEDS = {
  ai: {
    name: 'AI', why: 'The CRM has no AI of its own. It works with the one you already have, or with one you pay per use.', costs: 'Your own AI plan, or pay per use', takes: 'About a minute',
    without: 'Everything else works. You write and decide yourself.', adds: 'Writes replies, runs your agents and answers questions about your data.', to: '/settings/connections#ai', action: 'Connect an AI',
  },
  google: {
    name: 'Google', why: 'Your email goes out and comes in through your own Google account, and your calendar is kept there too. So you sign in once and let the CRM in.', takes: 'About 15 minutes the first time',
    without: 'You can write everything here already. With practice mode on you see how it would go, and nothing is really sent.', ...card('google'), action: 'Connect Google',
    soon: 'Google lets your CRM in already. Only your own account is missing, and then this works.', next: { action: 'Connect your account', to: MY_ACCOUNT },
  },
  google_calendar: {
    ...card('google'), name: 'Google Calendar', why: 'Appointments go into your Google Calendar too. From there Google adds the Meet link, sends the invitation and knows when you are busy.', takes: 'About 15 minutes at most',
    without: 'The calendar in here works on its own.', adds: 'Meet links and invitations, and nobody can book over what is in your calendar.', action: 'Connect Google',
    soon: 'Google lets your CRM in already. Only the calendar of your own account is missing, and then this works.', next: { action: 'Connect your calendar', to: MY_ACCOUNT },
  },
  resend: {
    name: 'Resend', why: 'Your email goes out from your own domain, through your account at Resend.', takes: 'About 10 minutes, once',
    without: 'Google or any other mailbox does the same.', ...card('resend'), action: 'Connect Resend',
  },
  smtp: {
    name: 'a mailbox', why: 'Your email goes out and comes in through the mail server of your provider, with the login you have there.', takes: 'A few minutes, once',
    without: 'Google does the same, and keeps your calendar too.', ...card('smtp'), action: 'Add a mailbox',
  },
  cloud: {
    name: 'Cloudflare', why: 'The CRM runs on this computer, and other people cannot open anything from here. Cloudflare puts a small page of yours on the internet for them. The CRM itself and your data stay here.', takes: 'About 5 minutes, once',
    without: 'You can set everything up already. It goes online by itself once Cloudflare is connected.', ...card('cloud'), action: 'Connect Cloudflare',
    soon: 'Almost there. Your new address at Cloudflare answers in a few minutes, and this works by itself from then on.',
  },
  vercel: {
    name: 'Vercel', why: 'The CRM runs on this computer, so it stops while this computer is off or asleep. Vercel is one of the two places where it can run instead.', takes: 'About 10 minutes, once',
    without: 'The CRM runs on this computer, or at Cloudflare.', ...card('vercel'), action: 'Connect Vercel',
  },
  phone: {
    name: 'Twilio', why: 'Texts and calls need a phone number that belongs to the CRM. Twilio rents you one and carries them.', takes: 'About 10 minutes, once',
    without: 'You can still call through your own phone. With practice mode on you see how texts would go, and nothing is really sent.', ...card('phone'), action: 'Connect Twilio', first: 'Connect Twilio and get a phone number',
    soon: 'Twilio is connected. It only needs a phone number of yours now, and then this works.', next: { action: 'Get a number', to: '/settings/phone' },
  },
  bluebox: {
    name: 'Bluebox', why: 'Bluebox is an app on this computer. Its AI voice makes the call through your iPhone, and it writes down what was said.', takes: 'A few minutes, once Bluebox runs here',
    without: 'Calls go out through Twilio, or through your own phone.', ...card('bluebox'), action: 'Connect Bluebox',
  },
  us_texts: {
    name: 'your registration', why: 'US phone companies stop texts from businesses they do not know. Registering tells them who you are and what you send.', costs: '$19.50 once, then $1.50 a month for most', takes: 'About 10 minutes, then a few days until they say yes',
    without: 'Email, texts to other countries, and calls and texts to you work.', adds: 'Lets your texts through to US phones.', to: '/settings/phone/registration', action: 'Register',
    soon: 'Your registration is being looked at, which takes a few days. Texts to US phones start by themselves after that.',
  },
  supabase: {
    name: 'Supabase', why: 'Everything is saved on this computer, where no other computer can get at it. Supabase keeps a second copy online that all of yours use.', takes: 'About 5 minutes, once',
    without: 'Everything works on this computer.', ...card('supabase'), action: 'Connect Supabase',
  },
  github: {
    name: 'GitHub', why: 'Your code is kept at GitHub, so GitHub has to let the CRM read it. It can only read, never change anything.', takes: 'A few minutes, once',
    without: 'Agents answer from your notes, pages and files.', ...card('github'), action: 'Connect GitHub',
  },
  search: {
    name: 'Perplexity', why: 'Your AI cannot search the web by itself. Perplexity does that for it.', takes: 'A few minutes, once',
    without: 'AI works with what is in your CRM and your company knowledge.', costs: 'About half a cent per search', adds: 'Lets AI research people and companies on the web.', to: cardLink('search'), action: 'Connect Perplexity',
  },
  online: {
    name: 'the CRM online', why: 'The CRM runs on this computer, so it stops while this computer is off or asleep.', costs: 'What your own account at Cloudflare or Vercel costs', takes: 'About 15 minutes, once',
    without: 'It works while this computer is on, and when it wakes up it carries on where it was.', adds: 'Everything going on while this computer is off, and your team signs in from anywhere.', to: '/settings/connections#online', action: 'Run it online',
  },
  way_in: {
    name: 'a way in from other computers', why: 'The CRM runs on this computer, and nobody else reaches it until you let them in.', costs: null, takes: null,
    without: 'You can add teammates and give them things already.', adds: 'Teammates sign in from their own computer.', to: '/settings/connections#online', action: 'Run it online',
  },
  calendar: {
    name: 'an appointment type', why: 'It says what people can book: how long it takes, where it is and which hours are open.', costs: null, takes: 'About a minute',
    without: 'Your calendar works.', adds: 'What people can book, and when.', to: '/settings/calendars', action: 'Add a type',
  },
  business_name: {
    name: 'the name of your business', why: 'People and phone companies have to see who they are dealing with.', costs: null, takes: 'A few seconds',
    without: 'Everything else works.', adds: 'Shown in messages, on your booking page and in invitations.', to: '/settings/business#businessName', action: 'Add the name',
  },
  address: {
    name: 'the address of your business', why: 'Many countries want a postal address in marketing emails, and phone companies ask for one too.', costs: null, takes: 'A few seconds',
    without: 'Everything else works.', adds: 'Shown where the law asks for it.', to: '/settings/business#address', action: 'Add the address',
  },
  your_name: detail('your name', 'Add your name', 'ownerName'), your_phone: detail('your phone number', 'Add your number', 'ownerPhone'), website: detail('your website', 'Add your website', 'website', 'business'),
  your_email: {
    name: 'your email address', why: 'People have to know how to reach you.', costs: null, takes: 'A few seconds',
    without: 'Everything else works.', adds: 'Shown where people look for a way to reach you.', to: '/settings/profile#ownerEmail', action: 'Add your email',
  },
} satisfies Record<string, Need>
export type NeedKey = keyof typeof NEEDS
/** soon: set up, and it works by itself in a while. */
export type NeedState = 'on' | 'soon' | 'off'
export type NeedStates = Record<NeedKey, NeedState>

/** Where it goes on: to what is still up to you once the first half is done. */
export const wayTo = (need: Need, state: NeedState | undefined): { action: string; to: string | null } => (state === 'soon' && need.next) || { action: need.action, to: need.to }

type Use = { /** How a sentence about it starts. */ what: string; many?: true; need: NeedKey; why?: string; costs?: string; takes?: string; without?: string }
/** What people want to do, and what that needs. The rest only where it can be said better than in general. */
export const USES = {
  booking_links: { what: 'Booking links', many: true, need: 'cloud', without: 'You can set up the page already, and book people in yourself.' },
  booking: { what: 'Booking', need: 'calendar' },
  website_chat: { what: 'Your website chat', need: 'cloud', without: 'You can choose how it looks and what it asks already.' },
  websites: { what: 'Putting a website online', need: 'cloud', why: 'A website has to be reachable at any time, also while this computer is off. Cloudflare keeps it online in your own account, for free.', without: 'You can build all of it already, and look at it here.' },
  form_links: { what: 'Forms that people can open', many: true, need: 'cloud', without: 'You can build them already and try them out here.' },
  own_domain: { what: 'A domain of your own', need: 'cloud', why: 'Domains are bought and connected through your own Cloudflare account, so they belong to you.', without: 'You can build your website already.' },
  unsubscribe_links: { what: 'Unsubscribe links', many: true, need: 'cloud', without: 'Your emails ask people to reply "stop" instead, and that works.' },
  opens_clicks: { what: 'Tracking opens and clicks', need: 'cloud', why: 'Their mail app has to tell somebody that an email was opened, and it cannot reach this computer. A small page of yours at Cloudflare takes the message.', without: 'Replies and bounces are counted anyway.' },
  email: { what: 'Email', need: 'google' },
  meet_links: { what: 'Google Meet links', many: true, need: 'google_calendar', why: 'Google makes the link when an appointment goes into your Google Calendar.', without: 'Appointments are saved without a link. A phone call, an address or a link of your own works right away.' },
  invitations: { what: 'Invitations', many: true, need: 'google_calendar', why: 'Google sends them, from the calendar an appointment goes into.', without: 'Appointments are saved here, and you tell people yourself.' },
  move_links: { what: 'Links to move or cancel', many: true, need: 'cloud', without: 'You move and cancel appointments here yourself.' },
  texts: { what: 'Texts', many: true, need: 'phone', why: `${NEEDS.phone.why} For texts to US phones you also register your business there, because phone companies stop texts from strangers.`, costs: `${NEEDS.phone.costs}. For US phones also ${NEEDS.us_texts.costs}`, takes: 'About 10 minutes. Texts to US phones start a few days later' },
  calls: { what: 'Calls', many: true, need: 'phone', without: 'You can still call through your own phone, and write down how it went.' },
  ai_calls: { what: 'AI calls', many: true, need: 'bluebox', without: 'You can still call contacts yourself through Twilio or your own phone.' },
  voicemail: { what: 'Voicemail', need: 'phone' },
  agents: { what: 'Your agents', many: true, need: 'ai', without: 'You can set them up already. They start by themselves once an AI is connected.' },
  knowledge: { what: 'Answering from this', need: 'ai', without: 'You can add everything already. It is used as soon as an AI is connected.' },
  texts_to_us: { what: 'Texts to US phones', many: true, need: 'us_texts' },
  computers: { what: 'Using the CRM on several computers', need: 'supabase' },
  code: { what: 'Looking into your code', need: 'github' },
  teammates: { what: 'Signing in from another computer', need: 'way_in' },
  always: { what: 'Working while this computer is off', need: 'online' },
  vercel_store: { what: 'Hosting on Vercel', need: 'supabase', why: 'Vercel has no database, so Homou keeps your data in your own Supabase.', without: 'Your CRM goes on on this computer. Cloudflare brings a database of its own.' },
} satisfies Record<string, Use>
export type UseKey = keyof typeof USES

/** Everything there is to say about a use, or about a need when nothing closer is known. Null for a name that is neither. */
export function lookUp(name: unknown) {
  // Errors say 'claude' for any AI at all, from when there was only that one.
  const key = name === 'claude' ? 'ai' : String(name), use: Use | undefined = Object.hasOwn(USES, key) ? USES[key as UseKey] : undefined
  if (!use && !Object.hasOwn(NEEDS, key)) return null
  const needKey = use?.need ?? key as NeedKey, need: Need = NEEDS[needKey]
  return { ...need, key: needKey, title: `${use?.what ?? 'This'} ${use?.many ? 'need' : 'needs'} ${need.name}`, /** Once it is there. */ works: use ? `${use.what} ${use.many ? 'work' : 'works'} now` : /^Connect /.test(need.action) ? `${need.name} is connected` : 'Done', why: use?.why ?? need.why, costs: use?.costs ?? need.costs, takes: use?.takes ?? need.takes, without: use?.without ?? need.without }
}
const TAGS: Record<string, UseKey | NeedKey> = { 'appointment.manage_link': 'move_links', 'user.name': 'your_name', 'user.first_name': 'your_name', 'user.email': 'your_email', 'user.phone': 'your_phone', 'location.name': 'business_name', 'location.website': 'website', 'location.address': 'address' }
/** What a {{tag}} waits for that comes out blank. Null when it is about the person it is written to. */
export const needOfTag = (path: string) => (path.startsWith('booking.') ? 'booking_links' : Object.hasOwn(TAGS, path) ? TAGS[path] : null)
/** A link of yours, which is the same for everyone and blank until it can be opened. */
export const isLink = (path: string) => ['booking_links', 'move_links'].includes(needOfTag(path) ?? '')
/** The tags in a text that have nothing to fall back on. */
export const tagsIn = (text: string) => [...new Set([...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map(m => m[1]))]

/** One line, for errors, lists of problems and what AI answers. */
export function needText(name: UseKey | NeedKey | 'claude') {
  const { title, to, action, first = action } = lookUp(name)!
  // "This needs Google" says nothing that "Connect Google" does not.
  return !to ? `${title}, which is not there yet` : /^(Connect|Run) /.test(first) ? `${Object.hasOwn(USES, name) ? `${title}. ` : ''}${first} in Settings first` : `${title}. Add it in Settings first`
}

/** Where everything is kept. `copied`: a Supabase is connected. */
export const STORED = 'Everything is saved on this computer. Supabase is optional: it keeps a second copy online and lets you use the CRM on several computers.'
export const STORED_TWICE = 'Everything is saved on this computer, and a second copy is in your Supabase.'
/** Once the CRM itself runs online. */
export const STORED_ONLINE = 'Everything is saved in your CRM online, on your own account there.'
export const BACKUPS = 'A backup is made every day, and it is on this same computer. It helps when something was deleted, not when the computer is lost.'

export const DICTATION = 'Nothing here can listen yet. Claude only reads, so dictation needs OpenAI or Groq connected with an API key.'

/** What happens while this computer is off, said once when it starts to matter. */
export const SLEEP = {
  general: 'The CRM works while this computer is on. If it sleeps, it carries on when it wakes up.',
  automation: 'This runs while this computer is on. If it sleeps, it carries on when it wakes up, so a step can happen later than planned.',
  message: 'It goes out if this computer is on then. If it is asleep, the message goes out when it wakes up, but never more than 3 hours late, and a text not at night. After that it waits in the conversation for you.',
  phone: 'Calls ring here while this computer is on and the CRM is open. Otherwise callers get your voicemail, and it shows up here with their texts when the computer wakes up.',
  /** Instead of `message`, once the CRM runs online. */
  online: 'It goes out at that time by itself, whether anybody has the CRM open or not.',
}
export type SleepKey = Exclude<keyof typeof SLEEP, 'online'>
/** Instead of SLEEP.message, for one that is planned in practice mode or for a sample person. */
export const PRACTICE_LATER = 'This is practice, so it never really goes out. At that time it only shows up in the conversation.'
