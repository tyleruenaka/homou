import { createHmac } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import { linkText } from '../../cloud/track.ts'
import { DEFAULT_EMAIL } from '../../shared/campaigns.ts'
import type { EmailSettings, MessageView } from '../../shared/types.ts'
import { db, emailSends, workflows } from '../db/index.ts'
import { cloudUrl, signKey } from '../providers/cloud.ts'
import { isMany } from './messages.ts'
import { plainText } from './protection.ts'

/** An email as it leaves: with the pixel, the counted links and the headers mail apps read. What is stored in messages stays as written. */
export type Outgoing = MessageView & { headers?: Record<string, string>; /** Send no html part at all. */ textOnly?: boolean; /** Goes below the signature. */ footer?: { html: string; text: string }; untracked?: Pick<MessageView, 'html' | 'body'> }

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** Runs `change` over every web address in plain text. A full stop or bracket after it belongs to the sentence. */
const eachUrl = (text: string, change: (url: string) => string) => text.replace(/https?:\/\/[^\s<>"']+/gi, found => {
  let end = found.length
  while (/[.,;:!?*]/.test(found[end - 1]) || (found[end - 1] === ')' && found.slice(0, end).split(')').length > found.slice(0, end).split('(').length)) end--
  return change(found.slice(0, end)) + found.slice(end)
})
/** For an email that was only written as text. */
const asHtml = (text: string) => `<div>${eachUrl(text, url => `\u0001${url}\u0002`).replace(/[^\u0001\u0002]+/g, escape).replace(/\u0001([^\u0002]*)\u0002/g, '<a href="$1">$1</a>').replace(/\r?\n/g, '<br>')}</div>`

/** The line at the very end that says how to get no more emails. A link needs the public page. Without it, people are asked to reply. */
export function optOut({ optOut: how, optOutText }: Pick<EmailSettings, 'optOut' | 'optOutText'>, token: string): Outgoing['footer'] {
  const url = cloudUrl(), words = optOutText.trim(), asksForReply = /\breply\b/i.test(words)
  if (how === 'none') return
  const style = 'style="margin-top:16px;color:#8a8a8a;font-size:12px"'
  if (how === 'link' && url) {
    const label = words && !asksForReply ? words : 'Unsubscribe', href = `${url}/u/${token}`
    return { html: `<div ${style}><a href="${href}" style="color:#8a8a8a">${escape(label)}</a></div>`, text: `${label}: ${href}` }
  }
  const line = how === 'line' && words ? words : asksForReply ? words : DEFAULT_EMAIL.optOutText
  return { html: `<div ${style}>${escape(line)}</div>`, text: line }
}

/** The way out of an email you send to many at once. */
const TO_MANY = { optOut: 'link', optOutText: 'Reply "stop" if you do not want these emails.' } as const

/** Adds whatever this email needs to be counted and to be easy to say no to. What you write to one person by hand leaves exactly as you wrote it. */
export function dress(m: MessageView): Outgoing {
  const send = db.select().from(emailSends).where(eq(emailSends.messageId, m.id)).get()
  const many = isMany(m), automated = !!send?.workflowId || many
  if (!send || !(automated || send.tracksOpens || send.tracksClicks)) return m
  const own = send.workflowId ? db.select({ settings: workflows.settings }).from(workflows).where(eq(workflows.id, send.workflowId)).get()?.settings.email : undefined, look = own && { ...DEFAULT_EMAIL, ...own }
  const first = () => !db.select({ id: emailSends.messageId }).from(emailSends).where(and(eq(emailSends.contactId, m.contactId), eq(emailSends.workflowId, send.workflowId!), eq(emailSends.practice, send.practice), gt(emailSends.sentAt, 0))).limit(1).get()
  const textOnly = !!look && plainText(look, first())
  const url = cloudUrl(), key = signKey(), { token } = send
  const opens = send.tracksOpens && !!url && !textOnly, clicks = send.tracksClicks && !!url && !!key

  let html = m.html, body = m.body
  const links: string[] = []
  if (clicks) {
    const count = (to: string) => {
      if (to.startsWith(`${url}/u/`)) return to
      const n = links.includes(to) ? links.indexOf(to) : links.push(to) - 1
      return `${url}/c/${token}/${n}/${createHmac('sha256', key).update(linkText(token, n, to)).digest('base64url')}?u=${encodeURIComponent(to)}`
    }
    html = (html ?? asHtml(body)).replace(/(<a\b[^<>]*?\shref\s*=\s*)(?:"([^"<>]*)"|'([^'<>]*)')/gi, (all, before: string, a?: string, b?: string) => {
      const to = unescape(a ?? b ?? '').trim()
      return /^https?:\/\//i.test(to) ? `${before}"${escape(count(to))}"` : all
    })
    body = eachUrl(body, count)
  }
  if (opens) html = `${html ?? asHtml(body)}<img src="${url}/o/${token}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">`
  // Rates are only out of emails that could be counted at all.
  db.update(emailSends).set({ links, tracksOpens: opens, tracksClicks: clicks }).where(eq(emailSends.messageId, m.id)).run()

  const from = m.fromAddress?.includes('@') ? `<mailto:${m.fromAddress}?subject=${encodeURIComponent(`unsubscribe ${token}`)}>` : null
  const ways = automated && look?.optOutHeader !== false ? [url && `<${url}/u/${token}>`, from].filter(way => way != null) : []
  return {
    ...m, html, body, textOnly, untracked: opens || clicks ? { html: m.html, body: m.body } : undefined, footer: look ? optOut(look, token) : many ? optOut(TO_MANY, token) : undefined,
    headers: { ...(ways.length ? { 'List-Unsubscribe': ways.join(', ') } : {}), ...(ways.length && url ? { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}) },
  }
}

const TOKEN = '[\\w-]{12,40}'
const PIXEL = new RegExp(`/o/${TOKEN}\\.gif`, 'i')
const COUNTED = new RegExp(`https?://[\\w.-]{1,253}(?::\\d{1,5})?/c/${TOKEN}/\\d{1,3}/[\\w-]{43}\\?u=([^\\s"'<>&#]+)`, 'gi')
/** The same, inside the link checker Outlook puts around every link. */
const WRAPPED = new RegExp(`https?://[\\w.-]{1,253}/[^\\s"'<>]{0,300}?%2Fc%2F${TOKEN}%2F\\d{1,3}%2F[\\w-]{43}%3Fu%3D([^\\s"'<>&]+)(?:&[^\\s"'<>]*)?`, 'gi')
/**
 * Takes our own pixel and counted links out again. Answers quote the email they answer, and looking at one here must not count as
 * them opening it. It goes by the shape, because the page may have had another address back then.
 */
export function undress(text: string, html = false) {
  const plain = (all: string, encoded: string, times: number) => {
    try {
      let to = encoded
      for (let i = 0; i < times; i++) to = decodeURIComponent(to)
      return /^https?:\/\//i.test(to) ? (html ? escape(to) : to) : all
    } catch { return all }
  }
  let out = html ? text.replace(/<img\b[^<>]*>/gi, tag => (PIXEL.test(tag) ? '' : tag)) : text
  out = out.replace(COUNTED, (all, to: string) => plain(all, to, 1))
  return /%2Fc%2F/i.test(out) ? out.replace(WRAPPED, (all, to: string) => plain(all, to.replace(/%26.*$/i, ''), 2)) : out
}
