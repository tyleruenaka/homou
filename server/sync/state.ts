import { eq } from 'drizzle-orm'
import { db, syncState } from '../db/index.ts'
import type { Keep } from '../../shared/sync.ts'
import { getSetting } from '../lib/settings.ts'
import type { Access } from './supabase.ts'

/** Which project this copy is connected to, and how far it got. */
export type Link = {
  ref: string
  name: string
  organization: string
  /** Where the project is, such as us-east-1. Not known for one that was connected before anybody asked. */
  region?: string
  /** Made up when connecting. Two copies never share one, or they would not hear of each other's changes. */
  device: string
  /** Which data is in the project. It changes when another computer puts its own data there. */
  epoch: string
  /** The last number that was read from Supabase. */
  after: number
  /** Read everything once more, also what this computer wrote: an update taught it columns that others had filled already. */
  whole?: boolean
  /** Counts batches, so a database that was put back from a backup can be told from the one that sent them. */
  pushNo: number
  /** Supabase's clock minus this one, in ms. */
  offset: number
  phase: 'down' | 'up' | 'live'
  /** Records in the first upload or download. */
  total: number
  /** This computer sends, checks for mail and runs the automations. */
  mine: boolean
  /** No other computer uses this project. */
  alone: boolean
  /** The tables and columns this version knew when it last looked. Only from before versions had a number. */
  shape?: Record<string, string[]>
  /** The version of the data both sides were at when they last spoke. Not there: look first. */
  data?: number
  /** The version of the functions in Supabase. */
  functions?: number
  /** Look whether every table is still there, after a new token. */
  check?: boolean
  /** Tables Supabase had lost. They are made again, and then everything in them goes up once more, as it was at that moment. */
  resend?: { tables: string[]; at: number }
  /** The two sides cannot be told to belong together any more. The owner has to choose. */
  apart?: 'replaced' | 'rewound' | 'unsure'
  share?: { turn: string; keep: Keep | null; left: string[] }
  turn?: string
}

export function recall<T>(key: string): T | null { return (db.select().from(syncState).where(eq(syncState.key, key)).get()?.value ?? null) as T | null }
export function keep(key: string, value: unknown) {
  if (value === null) db.delete(syncState).where(eq(syncState.key, key)).run()
  else db.insert(syncState).values({ key, value }).onConflictDoUpdate({ target: syncState.key, set: { value } }).run()
}

/** Both are asked for with everything that happens, so they are remembered. */
let known: Link | null | undefined, standby: boolean | undefined
/** The copy that runs online, while this computer does something for it. Nothing of that is kept here. */
export type Lent = { link: Link; key: string; renew: string | null; workspace?: string }
let lent: Lent | null = null
export async function inPlaceOf<T>(other: Lent, job: () => Promise<T>): Promise<T> { lent = { ...other }; try { return await job() } finally { lent = null } }
export const link = (): Link | null => (lent ? lent.link : known === undefined ? (known = recall<Link>('link')) : known)
export function saveLink(patch: Partial<Link>): Link {
  if (lent) return lent.link = { ...lent.link, ...patch }
  known = { ...link()!, ...patch }
  keep('link', known)
  return known
}
export function setLink(next: Link | null) { known = next; keep('link', next) }
/** After a transaction that was rolled back. */
export const rereadLink = () => { known = standby = undefined }

/** `RENEW` goes with it: the second key, without which nobody can renew the functions in Supabase. */
export const SECRET = 'supabase_key', RENEW = 'supabase_renew'
export function access(): Access | null {
  const l = link(), key = lent ? lent.key : l && getSetting<string>(SECRET)
  return key ? { ref: l!.ref, key, ...(lent && { workspace: lent.workspace }) } : null
}
export const renewKey = () => (lent ? lent.renew : getSetting<string>(RENEW))
/** A copy that was disconnected while other computers carry on. It must not send the same things again. */
export const isStandby = () => (standby ??= recall<boolean>('standby') === true)
export function setStandby(on: boolean) { standby = on; keep('standby', on || null) }
