export type DomainOffer = { name: string; free: boolean; why?: string; firstCents: number | null; renewCents: number | null; currency: string; years?: number }
export type DomainPerson = { name: string; organization: string; email: string; phone: string; street: string; city: string; state: string; postal: string; country: string }
export type DomainOrder = { name: string; years: number; autoRenew: boolean; person: DomainPerson; firstCents: number; renewCents: number | null; currency: string; siteId: string | null }
export type DomainState = 'buying' | 'confirm_email' | 'nameservers' | 'certificate' | 'on' | 'problem' | 'idle'
export type DnsNote = { type: string; name: string; value: string }
export type DomainNews = { state: DomainState; text: string; at: number; bought?: boolean; nameservers?: string[]; expiresAt?: number | null; autoRenew?: boolean; inUse?: string | null; copied?: boolean; replace?: boolean; records?: DnsNote[] }
export type DomainUse = { kind: 'site'; siteId: string } | { kind: 'forward'; to: string; keepPath: boolean } | { kind: 'none' }
export type DomainRow = {
  id: string; host: string; use: DomainUse; www: boolean; state: DomainState; text: string
  nameservers: string[]
  bought: { expiresAt: number | null; autoRenew: boolean } | null
  inUse: string | null
  records?: DnsNote[]
}
export type DomainsView = {
  connected: boolean
  rights: { dns: boolean; buy: boolean }
  accountUrl: { card: string; contact: string; token: string } | null
  domains: DomainRow[]
}
