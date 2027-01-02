import type { Contact, Message } from '../../shared/types.ts'
import type { PhoneChoice } from '../../shared/views.ts'
import { duty, type Reach } from '../lib/duty.ts'
import { needs, notConnected } from '../lib/errors.ts'
import { claudeStatus } from '../ai/client.ts'
import type { Outgoing } from '../services/email-dress.ts'
import { callProvider } from './call-provider.ts'
import { connectedMailboxIds, mainEmailAccount, providerMailbox } from './email-adapter.ts'
import { calendarAccounts, MAIN } from './google-auth.ts'
import { choiceOf, inOrder } from './twilio-setup.ts'
import { phone } from './twilio.ts'
import { testProvider } from './test.ts'

export type SendResult = { providerId: string; threadId?: string; rfcMessageId?: string; simulated?: boolean }
export type MessageProvider = {
  name: string
  connected: () => boolean
  /** The address or number messages go out from. */
  from: () => string | null
  send: (message: Outgoing) => Promise<SendResult>
}

/** Where another computer does the sending, what counts is what that one is connected to. */
function sender(real: MessageProvider, address: (reach: Reach) => string | null | undefined): MessageProvider {
  const reach = duty.mine() ? null : duty.reach()
  return reach ? { ...real, connected: () => address(reach) != null, from: () => address(reach) ?? null } : real
}
const phoneSender = () => sender(phone, r => r.phone)
/** Your phone numbers, the default first. Where another computer does the sending, the ones over there. */
export function myNumbers(): PhoneChoice[] {
  const reach = duty.mine() ? null : duty.reach()
  if (!reach) return inOrder().map(choiceOf)
  return reach.phones ?? (reach.phone ? [{ number: reach.phone, label: null, sms: true, voice: true, problem: null }] : [])
}
/** The mailbox for everyday email. */
export const everyday = () => (duty.mine() ? null : duty.reach()?.everyday) ?? mainEmailAccount()
/** The mailbox with this id, wherever it is connected. */
export const mailSender = (id: string) => sender(providerMailbox(id), r => r.mail[id])

export const mailIds = () => [everyday(), ...connectedMailboxIds(), ...Object.keys((duty.mine() ? null : duty.reach())?.mail ?? {})].filter(id => mailSender(id).connected())

/** Sample contacts only ever get practice messages, whatever is connected. */
function pick(real: MessageProvider, what: 'phone' | 'google', contact: Pick<Contact, 'sample'>) {
  if (contact.sample) return testProvider
  if (real.connected()) return real
  if (testProvider.connected()) return testProvider
  throw notConnected(what)
}
export const smsProvider = (contact: Pick<Contact, 'sample'>) => pick(phoneSender(), 'phone', contact)
/** Any other than the first one is a real one, so without it nothing goes out, not even as practice. */
function mailer(mailboxId: string) {
  const real = mailSender(mailboxId)
  if (mailboxId === MAIN) return real
  if (!real.connected()) throw needs('email', { why: 'The mailbox this goes out from is not connected any more. Add it again under Automations, Mailboxes.', link: `/workflows?tab=mailboxes${real.from() ? `&box=${mailboxId}` : ''}` })
  return real
}
/** `mailboxId`: the connected mailbox to send from, or else the one for everyday email. */
export const emailProvider = (contact: Pick<Contact, 'sample'>, mailboxId?: string | null) => (contact.sample ? testProvider : pick(mailer(mailboxId ?? everyday()), 'google', contact))
/** What was connected may have changed since a message was written. Practice stays practice, and a real one never turns into practice. */
export function providerFor(message: Pick<Message, 'channel' | 'provider' | 'mailboxId'>, contact: Pick<Contact, 'sample'>) {
  if (contact.sample || message.provider === testProvider.name) return testProvider
  const [real, what] = message.channel === 'sms' ? [phoneSender(), 'phone'] as const : [mailer(message.mailboxId ?? MAIN), 'google'] as const
  if (!real.connected()) throw notConnected(what)
  return real
}

/** What the UI needs to know about each connection. Never includes a secret. */
export function connectionStatus() {
  // In a team the main one can be missing while somebody has their own.
  const phone = phoneSender(), email = mailSender(mailIds()[0] ?? everyday())
  return {
    phone: { connected: phone.connected(), bluebox: callProvider()?.name === 'bluebox', number: phone.connected() ? phone.from() : null, numbers: myNumbers() },
    google: { connected: email.connected(), email: email.connected() ? email.from() : null, calendar: calendarAccounts().length > 0 },
    claude: claudeStatus(),
    /** Any AI, whichever company it is from. */
    ai: { connected: claudeStatus().connected },
  }
}
