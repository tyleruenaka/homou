export type Look = 'plain' | 'soft' | 'brand' | 'dark'
export const LOOKS: readonly { key: Look; label: string }[] = [{ key: 'plain', label: 'Plain' }, { key: 'soft', label: 'Soft' }, { key: 'brand', label: 'Color' }, { key: 'dark', label: 'Dark' }]

export type SiteColors = { brand: string; accent: string; ink: string; paper: string; soft: string }
export type SiteTheme = { palette: string; colors: SiteColors; fonts: { heading: string; body: string }; corners: 'sharp' | 'soft' | 'round'; spacing: 'snug' | 'normal' | 'airy' }

export type SiteRedirect = { from: string; to: string }
export type SiteSettings = {
  title: string
  description: string
  language: string
  favicon: string
  shareImage: string
  hidden: boolean
  chat: boolean
  stats: boolean
  cookieNotice: 'auto' | 'on' | 'off'
  redirects: SiteRedirect[]
  head: string
  bodyEnd: string
  googleAnalytics: string
  tagManager: string
  metaPixel: string
  searchConsole: string
  trade: string
  offers: string[]
}
export const DEFAULT_SITE_SETTINGS: SiteSettings = { title: '', description: '', language: 'en', favicon: '', shareImage: '', hidden: false, chat: true, stats: true, cookieNotice: 'auto', redirects: [], head: '', bodyEnd: '', googleAnalytics: '', tagManager: '', metaPixel: '', searchConsole: '', trade: '', offers: [] }

export type PageSettings = { title: string; description: string; shareImage: string; hidden: boolean; inMenu: boolean; frame: boolean; head: string; bodyEnd: string; ownStyles?: boolean }
export const DEFAULT_PAGE_SETTINGS: PageSettings = { title: '', description: '', shareImage: '', hidden: false, inMenu: true, frame: true, head: '', bodyEnd: '' }

export type SitePage = { id: string; siteId: string; path: string; name: string; html: string; settings: PageSettings; position: number; updatedAt: number }
export type SiteFile = { id: string; siteId: string; path: string; mime: string; size: number; isText: boolean; updatedAt: number }
export type SiteLive = { at: number; versionId: string; worker: string; workerId: string; url: string; hash: string; files: number; problem?: string; mark?: string; account?: string }
export type Site = { id: string; name: string; theme: SiteTheme; header: string; footer: string; settings: SiteSettings; live: SiteLive | null; createdAt: number; updatedAt: number }
export type SiteRow = Pick<Site, 'id' | 'name' | 'live' | 'createdAt' | 'updatedAt'> & { url: string | null; pages: number; changed: boolean }
export type SiteView = Site & { url: string | null; changed: boolean; pages: SitePage[]; files: SiteFile[]; facts: Facts; hosts: string[]; said?: string }

export type Facts = { name: string; legal: string; phone: string; email: string; address: string; year: string }

export type VersionFile = { path: string; mime: string; text?: string; fileId?: string }
export type SiteContent = { theme: SiteTheme; header: string; footer: string; settings: SiteSettings; pages: Omit<SitePage, 'siteId' | 'updatedAt'>[]; files: VersionFile[] }
export type VersionWhy = 'published' | 'ai' | 'hand' | 'restored'
export type SiteVersion = { id: string; siteId: string; name: string; why: VersionWhy; createdAt: number; live: boolean }

export type SectionGroup = 'header' | 'hero' | 'services' | 'about' | 'proof' | 'gallery' | 'steps' | 'pricing' | 'team' | 'faq' | 'contact' | 'form' | 'booking' | 'cta' | 'content' | 'footer'
export type SectionInfo = { key: string; group: SectionGroup; name: string; html: string }
export type Filling = { title?: string; eyebrow?: string; text?: string; button?: { label: string; href: string }; button2?: { label: string; href: string }; image?: { src: string; alt: string }; items?: Filling[]; icon?: string; price?: string; note?: string; name?: string; role?: string; top?: boolean }
export type SectionUse = { key: string; look?: Look; fill?: Filling }
export type TemplatePage = { path: string; name: string; sections: SectionUse[]; settings?: Partial<PageSettings> }
export type SiteTemplate = { key: string; name: string; description: string; icon: string; theme: SiteTheme; header: SectionUse; footer: SectionUse; pages: TemplatePage[] }

export type SiteGoal = 'call' | 'book' | 'quote' | 'order' | 'visit'
export type SiteWish = { name: string; about: string; place: string; goal: SiteGoal; services: string[]; from: string; template: string; theme?: SiteTheme }

export type EmbedKind = 'form' | 'booking' | 'menu' | 'map' | 'video' | 'privacy' | 'terms'
export type CheckItem = { key: string; level: 'stop' | 'warn' | 'info'; title: string; text: string; pageId?: string; to?: string }

export type StatsRow = { name: string; visits: number; share: number }
export type SiteStats = {
  from: string; to: string
  visitors: number; visits: number; views: number; seconds: number; bounce: number; goals: number
  before: { visitors: number; visits: number; views: number; seconds: number; bounce: number; goals: number }
  days: { day: string; visitors: number; views: number; goals: number }[]
  pages: (StatsRow & { views: number; seconds: number })[]
  sources: StatsRow[]; tags: StatsRow[]; countries: StatsRow[]; cities: StatsRow[]; devices: StatsRow[]; browsers: StatsRow[]
  goalList: { name: string; count: number; to?: string }[]
  now: number
  live?: { page: string; source: string; place: string; device: string; at: number }[]
  over?: string[]
}

export type ScanState = 'ok' | 'fix' | 'warn' | 'unknown'
export type ScanItem = { key: string; group: 'site' | 'privacy' | 'terms' | 'form' | 'content'; state: ScanState; title: string; why: string; fix?: string; copy?: string; url?: string; code?: string; canFix?: boolean; pageId?: string; to?: string }
export type TextingScan = { url: string; siteId: string | null; at: number; pages: number; ai: boolean; problem?: string; items: ScanItem[] }

export type VisitSource = { page: string; landing: string; referrer: string; source: string; medium: string; tag: string; term: string; content: string; click: string; country: string; city: string; device: string; pages: number; seconds?: number }

export const isRtl = (language: string) => /^(ar|he|fa|ur|yi|ps|sd|ug|dv|ckb)\b/i.test(language)
