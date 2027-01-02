import { z } from 'zod'
import { ACCOUNT_ID, type Account } from '../../shared/accounts.ts'
import { asCrm, changed } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import { keeper } from '../lib/inside.ts'
import { WORKSPACE } from '../lib/paths.ts'
import { getSetting, setSetting } from '../lib/settings.ts'
import { webAddress } from '../providers/web.ts'

const ACCOUNTS = 'accounts', GONE = 'accounts_gone'
export const accountInput = z.object({ id: z.string().regex(ACCOUNT_ID), name: z.string().trim().min(1, 'Give it a name').max(60), url: z.string().trim().min(1, 'Type its address').max(2000) })
export const listAccounts = (): Account[] => getSetting<Account[]>(ACCOUNTS) ?? []
const isThere = (id: string) => listAccounts().some(a => a.id === id)
const ofElsewhere = (id: string) => (WORKSPACE ? !id.startsWith(`account-${WORKSPACE}-`) : keeper.ids().some(other => id.startsWith(`account-${other}-`)))
export const goneAccounts = () => (getSetting<string[]>(GONE) ?? []).filter(id => !isThere(id))
export const allAccounts = () => [...listAccounts().map(a => a.id), ...goneAccounts()]
export const forgetAccounts = (ids: string[]) => { if (ids.length) setSetting(GONE, [...new Set([...goneAccounts(), ...ids])].slice(-50)) }

const signers: ((id: string) => void)[] = []
export const onSignedIn = (fn: (id: string) => void) => { signers.push(fn) }

function save(accounts: Account[]) {
  setSetting(ACCOUNTS, accounts)
  changed('accounts')
  return accounts
}
const mark = (id: string, signedOut: boolean) => save(listAccounts().map(a => (a.id === id ? { ...a, signedOut } : a)))

export function saveAccount({ id, name, url }: z.infer<typeof accountInput>): Account[] {
  const at = webAddress(url)
  if (at.protocol !== 'https:') throw new AppError('Only an address that starts with https works here')
  if (ofElsewhere(id)) throw new AppError('That account belongs to another workspace')
  save([...new Map([...listAccounts(), { id, name, url: at.href, signedOut: false }].map(a => [a.id, a])).values()])
  return signedIn(id)
}
export function signedIn(id: string): Account[] {
  if (!isThere(id)) throw notFound('Account')
  const accounts = mark(id, false)
  for (const fn of signers) asCrm(() => fn(id))
  return accounts
}
export function signedOut(id: string) { if (listAccounts().some(a => a.id === id && !a.signedOut)) mark(id, true) }
export function removeAccount(id: string): Account[] {
  if (!isThere(id)) throw notFound('Account')
  setSetting(GONE, [...goneAccounts(), id].slice(-50))
  return save(listAccounts().filter(a => a.id !== id))
}
