/** Running the whole CRM online, on the owner's own account at Cloudflare or Vercel. Used by server and client. */
export type HostKey = 'cloudflare' | 'vercel'
export const HOST_NAMES: Record<HostKey, string> = { cloudflare: 'Cloudflare', vercel: 'Vercel' }

/** What the screen says about a host. Every host brings its own (server/host/cloudflare.ts, vercel.ts), checked against the company's own pages. */
export type HostCard = {
  key: HostKey
  name: string
  /** One line on the choice: "Free for a small company, $5 a month above that". */
  price: string
  /** What it costs and what to know, before the first click. Plain sentences, the most important first. */
  facts: string[]
  /** Where to make the token, with the rights filled in when the company allows that. */
  tokenUrl: string
  /** What to click there, one line each. */
  tokenSteps: string[]
  /** What the token looks like, for the empty field. */
  tokenHint: string
  /** Anything else this host needs, such as a second account. Handed to `check` and `put` by its key. */
  more?: { key: string; label: string; secret?: boolean; url?: string; steps?: string[]; hint?: string }[]
  /** Shown as a small mark: "Recommended". */
  mark?: string
  memory?: { region: string | null }
}

/**
 * Where the CRM of this computer is.
 * here: on this computer, as always. making: the online copy is being made, everything goes on here meanwhile. copying: this computer has stopped and hands everything over.
 * opening: all of it is there, and the online copy may have started. away: it runs online, this computer does nothing by itself.
 * updating: the online copy gets a new version. fetching: the online copy has stopped, and everything comes back. landing: everything is here, and the next start uses it.
 */
export type HomePhase = 'here' | 'making' | 'copying' | 'opening' | 'away' | 'updating' | 'fetching' | 'landing'

/**
 * What the online copy is doing, written down there.
 * empty: locked, nothing in it. taking: a copy is coming in. ready: all of it is there and counted. working: it is the CRM.
 * pausing: it finishes what is going out. paused: it has stopped, and starts only when it is told to. given: the computer has taken over, this copy never starts again by itself.
 * stuck: it cannot start, and `note` says why. Nothing is deleted because of that.
 */
export type OnlinePhase = 'empty' | 'taking' | 'ready' | 'working' | 'pausing' | 'paused' | 'given' | 'stuck'
/** `GET /api/host/state`, with the key. */
export type OnlineState = {
  phase: OnlinePhase
  host: HostKey
  /** Of the program that runs there. */
  version: string
  /** Of the data in there, see DATA in server/db/update.ts. Null: it could not be read. */
  data: number | null
  /** Which copy came in, and how many parts of it are there. */
  pack: { id: string; parts: number } | null
  /** In plain words, when something is wrong. */
  note: string | null
  storeTrouble?: string | null
  since: number
  workspaces?: string[]
  gone?: string[]
}

/** One thing to know or to do before the move. `stop`: it cannot start before that is done. */
export type HostNote = { key: string; text: string; stop?: boolean; link?: string; copy?: string }
export const FREE = { read: 5_000_000, written: 100_000, requests: 100_000 }
export const SIZES = [{ gb: 2, from: 1, to: 4 }, { gb: 4, from: 5, to: 10 }]
const LARGEST = SIZES.at(-1)!
export const sizeFor = (workspaces: number) => (SIZES.find(s => workspaces <= s.to) ?? LARGEST).gb
export const goodFor = ({ from, to }: (typeof SIZES)[number]) => `${from} to ${to} workspaces`
export function outgrown(gb: number, workspaces: number, adding = false): string | null {
  const { to } = SIZES.find(s => s.gb === gb)!
  if (workspaces <= to) return null
  const says = `${adding ? 'With this one you have' : 'You have'} ${workspaces} workspaces, and ${adding ? `the ${gb} GB of memory your CRM has at Vercel` : `${gb} GB of memory`} is recommended for up to ${to}. With more, Homou gets slow, and with many more it can stop for everybody. ${LARGEST.gb} GB is the largest size here`
  return gb === LARGEST.gb ? `${says}.` : `${says} and is recommended for up to ${LARGEST.to}.${adding ? ' You can change it at any time under Connections, Vercel.' : ''}`
}
const PRICES: Record<string, [memory: number, processor: number]> = {
  iad1: [0.0212, 0.128], cle1: [0.0212, 0.128], pdx1: [0.0212, 0.128], sfo1: [0.0294, 0.177], yul1: [0.0243, 0.147], gru1: [0.0366, 0.221], dub1: [0.0278, 0.168], lhr1: [0.0292, 0.177], cdg1: [0.0292, 0.177],
  fra1: [0.0304, 0.184], arn1: [0.0266, 0.16], sin1: [0.0266, 0.16], bom1: [0.0232, 0.14], syd1: [0.0298, 0.18], hnd1: [0.0334, 0.202], icn1: [0.028, 0.169],
}
export const PRICE_PAGE = 'https://vercel.com/docs/sandbox/pricing', PRICES_READ = 'December 28, 2026'
export function aMonth(gb: number, region: string | null = null) {
  const own = PRICES[region ?? ''], all = (own ? [own] : Object.values(PRICES)).map(([memory, processor]) => Math.max(20, Math.round(730 * (gb * memory + 0.03 * processor)))), least = Math.min(...all), most = Math.max(...all)
  return least === most ? `$${least}` : `$${least} to $${most}`
}
export type HostMemory = { gb: number; region: string | null; next: number | null; problem: string | null }
export const nextFreeDay = (now = Date.now()) => (Math.floor(now / 86_400_000) + 1) * 86_400_000
export const whenFree = (until = nextFreeDay()) => `${new Date(until).toDateString() === new Date().toDateString() ? '' : 'tomorrow '}at ${new Date(until).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
export type HostUsage = { share: number; until: number }
/** `GET /api/host` on the owner's computer, and in a smaller form online. */
export type HostView = {
  phase: HomePhase
  /** This is the online copy itself. */
  online: boolean
  host: { key: HostKey; name: string } | null
  address: string | null
  since: number | null
  /** What is happening right now, one line each, the newest last. */
  lines: string[]
  /** 0 to 1 while something is being copied. */
  share: number | null
  /** Something is under way right now. Otherwise it stands still, and `problem` says why. */
  busy: boolean
  problem: string | null
  /** The version of the program, here and online. */
  version: string
  onlineVersion: string | null
  cards: HostCard[]
  /** The CRM is here, and a locked copy is still at the company. */
  leftover: boolean
  /** It could not be switched off there yet, so it still costs money. */
  runsOn: boolean
  /** Whether the online copy answered when it was last asked. */
  up: boolean
  /** An address of your own that is being set up, or works. Null: only the one the company gave it. */
  domain: { name: string; works: boolean; records: { type: string; name: string; value: string }[]; problem: string | null } | null
  /** Hosts with a saved account, by their key. */
  connected: Partial<Record<HostKey, { account: string }>>
  /** Only online: how much is stored there, and when a copy was downloaded last. */
  stored: { bytes: number; copiedAt: number | null } | null
  usage: HostUsage | null
  plan?: 'free'
  workspaces?: number
  memory?: HostMemory
}
/** `GET /api/host/before`: what is still to do or to know before the move. */
export type HostBefore = { notes: HostNote[]; workspaces: number; signIn: { email: string | null; password: boolean; code: boolean } }
export const COPY = 'Homou copy 1\n'
export type CopyOf = { workspace?: string; name?: string }
export async function copyOf(file: Blob): Promise<CopyOf | null> {
  const head = new DataView(await file.slice(0, COPY.length + 4).arrayBuffer()), from = COPY.length + 4
  if (head.byteLength < from || new TextDecoder().decode(new Uint8Array(head.buffer, 0, COPY.length)) !== COPY) return null
  try { return JSON.parse(await file.slice(from, from + head.getUint32(COPY.length)).text()) as CopyOf } catch { return null }
}
