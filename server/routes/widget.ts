import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import type { WidgetView } from '../../shared/widget.ts'
import { body } from '../lib/http.ts'
import { normalizePhone } from '../lib/phone.ts'
import { AppError } from '../lib/errors.ts'
import { aiCallConsentOf, consentOf, noteAiCallConsent, noteConsent } from '../services/consent.ts'
import { getContact } from '../services/contacts.ts'
import { registeredBoxes } from '../services/registration.ts'
import { checkSite } from '../services/site-check.ts'
import { PREVIEWS, saveWidget, widgetInput, widgetPreview, widgetView } from '../services/widget.ts'

export const widgetRoutes = new Hono()
const view = (): WidgetView => ({ ...widgetView(), registered: registeredBoxes() })
widgetRoutes.get('/', c => c.json(view()))
widgetRoutes.patch('/', async c => { saveWidget(await body(c, widgetInput)); return c.json(view()) })
widgetRoutes.get('/preview', c => {
  const nonce = randomBytes(16).toString('base64url'), show = PREVIEWS.find(p => p === c.req.query('show')) ?? 'open'
  c.header('Content-Security-Policy', `sandbox allow-scripts allow-popups allow-forms; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`)
  return c.html(widgetPreview(show, c.req.query('phone') === 'true', nonce))
})
widgetRoutes.post('/check', async c => c.json(await checkSite((await body(c, z.object({ url: z.string().max(500).optional() }))).url)))
widgetRoutes.get('/consent/:contactId', c => c.json(consentOf(c.req.param('contactId'))))
/** For somebody who agreed another way, such as on paper or on the phone. */
widgetRoutes.post('/consent/:contactId', async c => {
  const { how, marketing } = await body(c, z.object({ how: z.string().trim().min(3, 'Write down how they agreed').max(500), marketing: z.boolean() })), contact = getContact(c.req.param('contactId')), phone = normalizePhone(contact.phone)
  if (!phone) throw new AppError(`${contact.name} has no phone number`)
  noteConsent(contact.id, { how: 'you', phone, info: true, marketing, note: how })
  return c.json(consentOf(contact.id))
})
widgetRoutes.get('/ai-call-consent/:contactId', c => c.json(aiCallConsentOf(c.req.param('contactId'))))
widgetRoutes.post('/ai-call-consent/:contactId', async c => {
  const { how, agreed } = await body(c, z.object({ how: z.string().trim().min(3, 'Write down how they agreed').max(500), agreed: z.boolean().default(true) })), contact = getContact(c.req.param('contactId')), phone = normalizePhone(contact.phone)
  if (!phone) throw new AppError(`${contact.name} has no phone number`)
  noteAiCallConsent(contact.id, { how: 'you', phone, agreed, note: how })
  return c.json(aiCallConsentOf(contact.id))
})
