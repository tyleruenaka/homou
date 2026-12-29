export type Account = { id: string; name: string; url: string; signedOut: boolean }
export type Computer = 'here' | 'soon' | 'away'

export const ACCOUNT_ID = /^account-[\w-]{8,48}$/
export const newAccountId = (start = 'account') => `${start}-${crypto.randomUUID()}`
export const KNOWN_ACCOUNTS: { name: string; url: string }[] = [
  { name: 'LinkedIn', url: 'https://www.linkedin.com' },
  { name: 'Instagram', url: 'https://www.instagram.com' },
  { name: 'Facebook', url: 'https://www.facebook.com' },
  { name: 'X', url: 'https://x.com' },
]

export const onSite = (address: string, account: string) => {
  const { protocol, hostname } = new URL(address), bare = new URL(account).hostname.replace(/^www\./, '')
  return protocol === 'https:' && (hostname === bare || hostname.endsWith(`.${bare}`))
}
export const PRIVATE_HOST = /^accountscenter\./i
export const PRIVATE_PATH = /\/(messaging|messages|direct|inbox|chats?|mail|notifications?|settings|preferences|mypreferences|password|reset-password|security|personal_info|password_and_security|accounts\/edit|billing|payments?|log-?in|sign-?in|log-?out|sign-?out|checkpoint|authwall|uas)([/.]|$)/i

export type PageLink = { text: string; url: string }
export type PageJob = { id: string; run: string; account: { id: string; url: string } } & ({ do: 'open'; url: string } | { do: 'scroll' })
export type PageAnswer = { url: string; title: string; text: string; links: PageLink[]; signedOut: boolean } | { problem: string }
export type PageNews = { job: PageJob | null; gone: string[]; some: boolean; others?: string[] }

export type WaitingAt = { workflowId: string; stepId: string; name: string; people: number }
export type ResearchWaiting =
  | { why: 'away' | 'resume' | 'going'; at: WaitingAt[]; people: number }
  | { why: 'signed_out'; account: { id: string; name: string }; at: WaitingAt[]; people: number }
