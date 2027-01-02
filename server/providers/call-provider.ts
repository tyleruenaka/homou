import type { CallContext, CallProviderName, Dialed } from '../../shared/calls.ts'
import { startInBluebox } from './bluebox-calls.ts'
import { blueboxHere, blueboxSettings } from './bluebox.ts'
import { readyState } from './twilio-api.ts'
import { US_AND_CANADA } from './twilio-function.ts'

export type CallProvider = { name: CallProviderName; connected: () => boolean; reaches: (phone: string) => boolean; practice?: () => boolean; start?: (to: Dialed, context?: CallContext) => Promise<Dialed['approve']> }
const PROVIDERS: CallProvider[] = [
  { name: 'bluebox', connected: () => blueboxHere(), reaches: () => true, practice: () => blueboxSettings().mode === 'Rehearsal', start: startInBluebox },
  { name: 'twilio', connected: () => readyState() != null, reaches: phone => US_AND_CANADA.test(phone) },
]
export function callProvider(name?: CallProviderName | null) {
  const there = PROVIDERS.filter(p => (!name || p.name === name) && p.connected())
  return there.find(p => !p.practice?.()) ?? there[0] ?? null
}
