/** A project in the owner's Supabase account. */
export type Project = { ref: string; name: string; region: string; organization: string; createdAt: number; state: 'ready' | 'paused' | 'starting' | 'broken' }
export type ProjectList = { projects: Project[]; /** Null when the token may not see them. Then no new project can be made. */ organizations: { slug: string; name: string }[] | null }
/** What the token has to be allowed, by the names on Supabase's page (supabase.com/docs/guides/platform/personal-access-tokens). */
export const TOKEN_RIGHTS = [['Database', 'Read and write'], ['Data API config', 'Read and write'], ['Data API JWT secret', 'Read only'], ['API keys', 'Read only'], ['API key secrets', 'Read only'], ['Projects (account-wide)', 'Read only']] as const
/** What is in a project before anything is changed. */
export type ProjectLook = {
  /** Every table that will be made. */
  tables: string[]
  /** The CRM that is in it already. */
  found: FoundCrm | null
}
export type FoundCrm = { people: number; rows: number; lastUsedAt: number | null; computers: { name: string; seenAt: number }[]; workspaces?: number }
/** Which data stays when both sides have some. */
export type Keep = 'theirs' | 'mine'

export type SupabaseStatus = {
  project: { ref: string; name: string; organization: string; schema: string; tablesUrl: string } | null
  /** down: bringing everything here for the first time. up: sending everything there. live: in step. */
  phase: 'down' | 'up' | 'live' | null
  progress: { done: number; total: number } | null
  /** Supabase is not at the version of this CRM yet, and what is being done about it. `share`: 0 to 1, once it is under way here. */
  update: { text: string; share: number | null } | null
  lastSyncAt: number | null
  /** Records that still have to go up. */
  waiting: number
  offline: boolean
  /** fix: open `url`, paste a new token, choose which data stays, update the CRM on this computer (`command` is for the terminal) or on the other one, or nothing to do but wait. */
  problem: { message: string; fix: 'open' | 'token' | 'choose' | 'update' | 'other' | 'first' | null; url?: string; command?: string; quiet?: true } | null
  /** Records Supabase would not take. */
  refused: { table: string; name: string; error: string }[]
  files: { waiting: number; tooBig: { name: string; size: number }[] }
  conflicts: { id: string; name: string; kind: string; why: 'newer' | 'same' | 'parent'; at: number; link: string | null }[]
  /** Which computer sends, checks for mail and runs the automations. */
  work: {
    /** here: this one. elsewhere: another one. moving: it is on its way here. nobody: the one that did it has not been heard from. off: this is a copy that was disconnected. */
    state: 'here' | 'elsewhere' | 'moving' | 'nobody' | 'off'
    computer: string | null
    seenAt: number | null
    /** What is connected there and not here. */
    missing: string[]
    /** The other one may still be working without reaching Supabase. */
    unsure: boolean
    /** No other computer uses this project. */
    alone: boolean
  }
  thisComputer: string
  tokenUrl: string
}
