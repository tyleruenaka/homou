import type { HostCard, HostKey } from '../../shared/host.ts'

export const NOT_CLEARED = 'not_cleared'
/** What a host made, by the ids it was given for them. Kept on the owner's computer, sealed. */
export type Made = {
  token: string
  account: string
  /** Https, without a slash at the end. */
  address: string
  /** Whatever the host needs to find its things again. Values that are secret are fine here, they are never shown. */
  parts: Record<string, string>
  /** The answers to HostCard.more. */
  more: Record<string, string>
}
export type Plan = {
  token: string
  account: string
  /** What it is called there, and the start of its address: small letters, numbers and dashes, at most 40. */
  name: string
  hostKey: string
  masterKey: string
  /** Of the program that goes up. */
  version: string
  more: Record<string, string>
  /** What an earlier try made, also one that was cut off. Empty the first time. Never make a second one of what is in here. */
  parts: Record<string, string>
  /** Its key was changed at the company. Everything goes there once more, also when nothing looks new. */
  anew?: boolean
  workspaces?: number
  memory?: number
}
export type Size = { gb: number; region: string | null; machine?: number; next?: { gb: number; machine: number; trouble: string | null } | null }
/** `records`: what the owner enters where the domain is looked after, until it works. `problem`: in plain words, when it cannot work like this. */
export type Domain = { works: boolean; records: { type: string; name: string; value: string }[]; problem?: string }
export type Host = {
  key: HostKey
  card: HostCard
  /** Whose token this is and where it may put things. `problem` in plain words when it is the wrong one or lacks a right. Never lists, reads or changes the person's other projects. */
  check(token: string, more: Record<string, string>): Promise<{ accounts: { id: string; name: string }[]; problem?: string }>
  /**
   * Makes the online copy, or brings the program of the one in `parts` to this version and leaves its data alone. Done when it answers.
   * May be called again at any time, after a crash too: it goes on and makes nothing twice. `keep` writes an id down for good, call it before or right after each thing is made.
   * What is there afterwards is locked by itself until the core opens it.
   */
  put(plan: Plan, say: (line: string) => void, keep: (parts: Record<string, string>) => void): Promise<{ address: string; parts: Record<string, string> }>
  /** What the company says about it, for when the copy itself does not answer. */
  status(made: Made): Promise<{ up: boolean; version?: string; note?: string }>
  /** Takes away what `put` made, by the ids it wrote down, and nothing else. What is gone already is fine. Afterwards nothing runs there. */
  remove(made: Made): Promise<void>
  /** The CRM is home again. What stays there until the owner takes it away may not cost anything any more. Left out: it costs nothing by itself. `put` starts it again. */
  rest?(made: Made): Promise<void>
  /**
   * An address of the owner's own, such as crm.example.com. Does what is still to do for it and says how far it is, so it is asked again and again while it waits.
   * Works means: the CRM answers there, with https. The core then moves everything to it (the one place is teamAddress()), and the address from `put` goes on answering.
   */
  domain(made: Made, name: string): Promise<Domain>
  /** Takes that name off the online copy again. One that is gone already is fine. */
  noDomain(made: Made, name: string): Promise<void>
  /** Domains that are in this account already, to pick from. Left out where one has to be typed. */
  domains?(made: Made): Promise<string[]>
  /** What this host cannot hold, in bytes. Looked at before the move, and named to the owner. Left out: no limit that matters. */
  limits?: { row?: number; file?: number; total?: number }
  memory?: { own(): Size; look(made?: Made): Promise<Size>; change(gb: number, made?: Made): Promise<Size> }
  lacks?(): string | null
}
