import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { privacyHtml, termsHtml } from '../../cloud/legal.ts'
import { chatPreviewHtml, joinHtml, type FormData as ChatData } from '../../cloud/widget-page.ts'
import { bookingFields, phoneQuestion, type BookingDoc } from '../../shared/booking.ts'
import { giveInput } from '../../shared/inputs.ts'
import type { ContactView } from '../../shared/types.ts'
import { consentTexts, DEFAULT_WIDGET, inkOn, refusedBecause, type OptInFacts, type SiteCheck, type WidgetDoc, type WidgetEvent, type WidgetPicture, type WidgetSettings, type WidgetView } from '../../shared/widget.ts'
import { activities, db, messages, turns, withDeleted } from '../db/index.ts'
import { onEvent, onTopics, runAs } from '../lib/bus.ts'
import { duty } from '../lib/duty.ts'
import { AppError, needs } from '../lib/errors.ts'
import { formatPhone, normalizeEmail, normalizePhone } from '../lib/phone.ts'
import { getAccount, getSetting, setSetting } from '../lib/settings.ts'
import { onPulled, onPush } from '../providers/cloud-hooks.ts'
import { cloudUrl, queuePush } from '../providers/cloud.ts'
import { getState } from '../providers/twilio-api.ts'
import { logActivity, notify } from './activity.ts'
import { bookingOf, listCalendars } from './calendars.ts'
import { countAgreed, noteAsked, refreshAiCallConsent, refreshConsent } from './consent.ts'
import { createContact, findByAddress, updateContact, type ContactInput } from './contacts.ts'
import { alone, giveTo, personForNew } from './members.ts'
import { anybody, comeBack, isDeleted } from './trash.ts'
import { receiveMessage } from './messages.ts'

// ---- Settings ----

/** `since`: when somebody could agree to texts for the first time, in the chat or on a booking page. Nothing about the business is public before that. */
type Saved = Partial<WidgetSettings> & { since?: number }
const saved = () => getSetting<Saved>('widget') ?? {}
export const widgetSettings = (): WidgetSettings => { const { since: _, ...s } = saved(); return { ...DEFAULT_WIDGET, ...s } }

const line = (max: number) => z.string().trim().max(max).transform(v => v.replace(/\s+/g, ' '))
/** Goes into the sentence people agree to, so it may add to it but not spoil it. */
const said = (max: number) => line(max).superRefine((v, ctx) => { const why = v && refusedBecause(v); if (why) ctx.addIssue({ code: 'custom', message: why }) })
const link = z.string().trim().max(500).transform(v => (v && !/^https?:\/\//i.test(v) ? `https://${v}` : v)).refine(v => !v || (URL.canParse(v) && new URL(v).hostname.includes('.')), 'This is not a web address')
const rule = z.enum(['required', 'optional', 'off'])
export const widgetInput = z.object({
  on: z.boolean(), color: z.string().regex(/^#[0-9a-f]{6}$/i), side: z.enum(['left', 'right']), theme: z.enum(['auto', 'light', 'dark']), greeting: line(120), intro: line(300), thanks: line(300),
  picture: z.string().max(200_000, 'This picture is too big').regex(/^(data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*)?$/, 'Use a JPG, PNG, WebP or GIF picture'),
  phone: rule, email: rule, legalName: line(200), topics: said(200), offers: said(200), extra: said(200), showPhone: z.boolean(), showAddress: z.boolean(), privacyUrl: link, termsUrl: link, newContacts: z.union([giveInput, z.object({ kind: z.literal('first') })]).nullable(),
}).partial()

export function saveWidget(input: Partial<WidgetSettings>) {
  const before = saved(), next = { ...before, ...input }, all = { ...DEFAULT_WIDGET, ...next }
  if (all.phone === 'off' && all.email === 'off') throw new AppError('Ask for a phone number or an email, or nobody could be answered')
  if (all.on && !legalName(all)) throw needs('business_name', { why: 'Add the name of your business first, because people have to see who they agree to hear from' })
  if (input.on && !getAccount().ownerEmail && !getAccount().ownerPhone) throw needs('your_email', { why: 'Add your email first, because the privacy policy has to say how people reach you' })
  // Whoever got more or less so far says nothing about a new choice.
  if (input.newContacts !== undefined) db.delete(turns).where(eq(turns.listId, 'widget')).run()
  setSetting('widget', { ...next, ...(input.on && !before.since && { since: Date.now() }) })
  queuePush()
  return widgetView()
}

// ---- What the public page knows ----

const legalName = (s = widgetSettings()) => s.legalName || getAccount().businessName
const shown = (s = widgetSettings()) => { const a = getAccount(); return { email: a.ownerEmail, phone: s.showPhone ? formatPhone(a.ownerPhone) || a.ownerPhone : '', address: s.showAddress ? a.address : '' } }
const textsOf = (s = widgetSettings()) => consentTexts({ legal: legalName(s), topics: s.topics, offers: s.offers, extra: s.extra })
const website = () => { const { website: w } = getAccount(), full = w.trim() && (/^https?:\/\//i.test(w.trim()) ? w.trim() : `https://${w.trim()}`); return full && URL.canParse(full) ? new URL(full).href.replace(/\/$/, '') : '' }

function pictureOf(s: WidgetSettings): (WidgetPicture & { version: string }) | null {
  const [, type, data] = /^data:(image\/\w+);base64,(.+)$/.exec(s.picture) ?? []
  return data ? { type, data, version: createHash('sha256').update(data).digest('hex').slice(0, 12) } : null
}
/** The day the privacy policy and the terms last changed, worked out from what is in them. */
function legalDate(parts: unknown) {
  const key = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16), last = getSetting<{ key: string; at: number }>('widget_legal')
  if (last?.key === key) return last.at
  const now = { key, at: Date.now() }
  setSetting('widget_legal', now)
  return now.at
}
function docOf(s: WidgetSettings, legalAt: (parts: unknown) => number): WidgetDoc {
  const { businessName, ownerName, timezone } = getAccount(), { on, color, side, theme, greeting, intro, phone, email, thanks, topics, offers, privacyUrl, termsUrl } = s
  const about = { business: businessName || ownerName, legal: legalName(s), topics, offers, contact: { ...shown(s), website: website() } }
  return { ...about, on, color, ink: inkOn(color), side, theme, greeting, intro, phone, email, thanks, privacyUrl, termsUrl, timezone, picture: pictureOf(s)?.version ?? null, texts: textsOf(s), legalAt: legalAt(about) }
}
/** Without a phone no text could go out, and without a name and a way to write to the business nobody would know who they agree to hear from. */
function onBooking(): WidgetView['onBooking'] {
  const { ownerEmail, ownerPhone } = getAccount()
  return !(duty.mine() ? getState() : duty.reach()?.phone) ? 'no_phone' : legalName() && (ownerEmail || ownerPhone) ? 'asks' : 'no_business'
}
/** What booking pages ask next to a phone number. */
export function bookingConsent(): BookingDoc['consent'] {
  const s = widgetSettings()
  return onBooking() === 'asks' ? { legal: legalName(s), texts: textsOf(s), privacyUrl: s.privacyUrl, termsUrl: s.termsUrl } : null
}
/** A booking page that has the boxes. */
const askingPage = () => (bookingConsent() && listCalendars().find(c => c.active && bookingOf(c).on && phoneQuestion(bookingFields(bookingOf(c).fields, c.locationType)))) || null
/** Whoever agrees is pointed at the privacy policy and the terms, so those go online with the boxes and stay. */
export function widgetDoc() {
  if (!saved().since && askingPage()) setSetting('widget', { ...saved(), since: Date.now() })
  return saved().since ? docOf(widgetSettings(), legalDate) : null
}
export const legalDoc = (online: boolean) => docOf(widgetSettings(), online ? legalDate : () => getSetting<{ at: number }>('widget_legal')?.at ?? Date.now())
onPush('widget', widgetDoc)
onPush('widget_picture', () => { const p = saved().since ? pictureOf(widgetSettings()) : null; return p && { type: p.type, data: p.data } })

// ---- In settings ----

const linksAt = (page: string | null, s: WidgetSettings) => (page ? { join: `${page}/join`, privacy: s.privacyUrl || `${page}/privacy`, terms: s.termsUrl || `${page}/terms` } : null)
/** The addresses in the sentences. Before the page is online they only show where it will be. */
export const consentLinks = () => linksAt(cloudUrl() ?? 'https://your-page.workers.dev', widgetSettings())!
export const lastCheck = () => getSetting<SiteCheck>('widget_check')
export function widgetView(): Omit<WidgetView, 'registered'> {
  const settings = widgetSettings(), page = cloudUrl(), { businessName, ownerEmail, address } = getAccount()
  return {
    settings, page, links: linksAt(page, settings), legalName: legalName(settings), website: website(), texts: textsOf(settings), shown: shown(settings), check: lastCheck(), agreed: countAgreed(), onBooking: onBooking(),
    code: page && `<script src="${page}/w.js" async></script>`,
    tagManager: page && `<script>\n(function (d) {\n  var s = d.createElement('script');\n  s.src = '${page}/w.js';\n  s.async = true;\n  d.head.appendChild(s);\n})(document);\n</script>`,
    missing: [...(businessName || settings.legalName ? [] : ['name' as const]), ...(ownerEmail ? [] : ['email' as const]), ...(address ? [] : ['address' as const])],
  }
}
export const PREVIEWS = ['closed', 'open', 'done', 'join', 'privacy', 'terms'] as const
/** The same pages the internet gets, with the settings as they are now. */
export function widgetPreview(show: (typeof PREVIEWS)[number], phoneSize: boolean, nonce: string) {
  const s = widgetSettings(), doc = docOf(s, () => getSetting<{ at: number }>('widget_legal')?.at ?? Date.now()), page = cloudUrl() ?? 'https://your-page.workers.dev', links = consentLinks()
  if (show === 'privacy' || show === 'terms') return (show === 'privacy' ? privacyHtml : termsHtml)(doc, links, nonce)
  const data: ChatData = { ...doc, mode: show === 'join' ? 'page' : 'chat', preview: true, api: page, links, picture: s.picture || null, seal: '', ...(show !== 'join' && { show, phoneSize }) }
  return show === 'join' ? joinHtml(data, { legal: doc.legal, ...doc.contact }, nonce) : chatPreviewHtml(data, nonce)
}

/** What the registration for business texting wants to know. Null while there is no page where people can agree. */
export function optInFacts(): OptInFacts | null {
  const s = widgetSettings(), page = cloudUrl(), links = linksAt(page, s), check = lastCheck()
  if (!page || !links || !s.on || s.phone === 'off') return null
  const texts = textsOf(s), onSite = check?.items.find(i => i.key === 'chat')?.state === 'ok' && new URL(check.url).origin !== page
  const said = (t: string) => `"${t.replace(/[[\]]/g, '')}"`, where = onSite ? `on ${check.url}, in the chat at the bottom of the page. The same form is open to everyone at ${links.join}` : `at ${links.join}, which is open to everyone without signing in`
  const booking = askingPage(), also = booking ? ` The same two checkboxes are on our booking pages, such as ${page}/b/${booking.slug}.` : ''
  const start = `End users opt in ${where}. They enter their name, phone number, email address and message. Below that are two separate checkboxes for text messages. Neither is checked beforehand and neither is required to send the form.${also}`
  const end = ` Privacy policy: ${links.privacy} Terms: ${links.terms} End users can opt out at any time by replying STOP and get help by replying HELP.`
  const full = `${start} The first says: ${said(texts.info)} The second says: ${said(texts.marketing)}${end}`
  return { legalName: legalName(s), website: website() || page, formUrl: onSite ? check.url : links.join, privacyUrl: links.privacy, termsUrl: links.terms, texts, flow: full.length <= 2048 ? full : `${start} The first is for informational and transactional messages and says: ${said(texts.info)} The second says the same about marketing messages.${end}`.slice(0, 2048) }
}

// ---- What people send ----

const place = (page: string) => (URL.canParse(page) ? `${new URL(page).hostname.replace(/^www\./, '')}${new URL(page).pathname.replace(/\/$/, '')}` : 'your website')
/** Whose somebody new from the website is. The chat can have a rule of its own, with turns of its own. */
function whose() {
  const to = widgetSettings().newContacts
  return alone() ? undefined : !to ? personForNew() : to.kind === 'first' ? null : giveTo(to, 'widget')
}
/** Finds or makes the person, and fills in what was not known yet. */
function personOf(e: WidgetEvent, email: string | null, phone: string | null): ContactView {
  const known = (email && anybody({ email })) || (phone && anybody({ phone })) || null, found = known && comeBack(known.id, 'They wrote on your website')
  if (!found) return createContact({ name: e.name, email, phone, type: 'lead', source: 'Website chat', timezone: e.timezone || null, assignedId: whose() })
  const patch: ContactInput = {}
  // Writing to us is as good as an answer to a cold email.
  if (found.type === 'cold' || found.type === 'other') patch.type = 'lead'
  if (!found.firstName && !found.lastName) patch.name = e.name
  if (!found.timezone && e.timezone) patch.timezone = e.timezone
  if (email && !found.email) patch.email = email
  if (phone && !anybody({ phone })) { if (found.phone) patch.additionalPhones = [...found.additionalPhones, phone]; else patch.phone = phone }
  else if (email && found.email && !anybody({ email })) patch.additionalEmails = [...found.additionalEmails, email]
  return Object.keys(patch).length ? updateContact(found.id, patch) : found
}
const isHere = (id: string) => withDeleted(() => !!db.select({ id: messages.id }).from(messages).where(and(eq(messages.provider, 'widget'), eq(messages.providerId, id))).get()
  || !!db.select({ id: activities.id }).from(activities).where(and(eq(activities.type, 'website_message'), sql`json_extract(${activities.meta}, '$.id') = ${id}`)).get())

/** Takes in one message from the public page. Safe to repeat. It runs as the person, so automations and agents see who wrote. */
export function takeWidget(e: WidgetEvent, at: number) {
  if (isHere(e.id)) return
  const phone = normalizePhone(e.phone), email = normalizeEmail(e.email), yes = !!phone && !!(e.agreed?.info || e.agreed?.marketing)
  runAs({ actor: 'contact', depth: 0 }, () => db.transaction(() => {
    const had = phone ? anybody({ phone }) : null, contact = personOf(e, email, phone), knew = had && !isDeleted(had.id) ? had : null
    if (phone && e.agreed) noteAsked(contact.id, knew?.id, e.agreed, { at, how: e.own ? 'join' : 'website', phone, page: e.page })
    const has = !!phone && [contact.phone, ...contact.additionalPhones].includes(phone), blocked = contact.dnd.all || contact.dnd.sms
    // Where they can be answered: by text when they agreed to it, else by email.
    const channel = has && ((yes && !blocked) || !email) ? 'sms' as const : 'email' as const
    if (!e.message) {
      logActivity({ type: 'website_message', title: `Signed up for texts on ${place(e.page)}`, contactId: contact.id, createdAt: at, meta: { id: e.id } })
      return notify(`${contact.name} signed up for texts`, { body: place(e.page), link: `/contacts/${contact.id}`, group: 'sign_ups', who: contact.name, kind: 'message', about: contact.id, to: contact.assignedId ? [contact.assignedId] : { kind: 'everyone' } })
    }
    // A number that cannot be one, or that somebody else has here, is still something they wanted to say.
    const body = e.phone && !has ? `${e.message}\n\nPhone: ${e.phone}` : e.message
    receiveMessage({ contactId: contact.id, channel, from: (channel === 'sms' ? phone : email) ?? '', body, subject: `Message on ${place(e.page)}`.slice(0, 200), provider: 'widget', providerId: e.id, createdAt: at, website: true })
  }))
}
onPulled<WidgetEvent>('widget', item => takeWidget(item.data, item.at))

export function startWidget() {
  let last = ''
  // Business details are in the privacy policy, so a change there goes out too.
  onTopics(topics => {
    if (!topics.includes('settings')) return
    const now = JSON.stringify([widgetDoc(), bookingConsent()])
    if (now !== last) { last = now; queuePush() }
  })
  onEvent(e => {
    if (!e.contactId) return
    if ((e.type === 'message.received' && e.data.channel === 'sms') || (e.type === 'contact.updated' && e.data.fields?.includes('contact.phone'))) { refreshConsent(e.contactId); refreshAiCallConsent(e.contactId) }
  })
}
