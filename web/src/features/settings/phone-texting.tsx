import type { PhoneLine, PhoneStatus } from '@shared/views'
import { ScanLine } from '@/features/sites/scan'
import { BusinessTexting } from './registration/card'

/** Local numbers are registered in one go, in the CRM. A toll-free one is verified at Twilio, by itself. */
const isOurs = (l: PhoneLine) => !!l.texting.link?.startsWith('/settings/phone')
/** Where to go on about the texts of one number, unless the card below already leads there. */
export const ownLink = (l: PhoneLine) => (isOurs(l) ? null : l.texting.link)

/** Registering for texts to US phones, in one place for all numbers. */
export const TextingRegistration = ({ status }: { status: PhoneStatus }) => (!status.lines.length || status.lines.some(l => l.number.startsWith('+1')) ? <div className="space-y-3 empty:hidden"><BusinessTexting quiet={!status.lines.length} /><ScanLine /></div> : null)
