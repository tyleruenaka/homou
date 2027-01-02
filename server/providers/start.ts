import { startBooking } from '../services/booking.ts'
import { startBluebox } from './bluebox-calls.ts'
import { startPhone } from './twilio-sync.ts'
import { startGoogle } from './google-sync.ts'
import { startImap } from './smtp-imap.ts'
import { startWaiting } from './email-adapter.ts'
import { startCloud } from './cloud.ts'
import { startMailboxes } from '../services/mailboxes.ts'
import { startWidget } from '../services/widget.ts'
import { startForms } from '../services/forms.ts'
import { startSites } from '../services/site-publish.ts'
import { startRegistration } from '../services/registration.ts'
import { resumeInboxChecks } from '../services/inbox-check.ts'
import { onDuty } from '../lib/duty.ts'

export function startProviders() {
  startPhone()
  startBluebox()
  startGoogle()
  startImap()
  startWaiting()
  startBooking()
  startMailboxes()
  startWidget()
  startForms()
  startSites()
  startRegistration()
  onDuty(resumeInboxChecks)
  startCloud()
}
