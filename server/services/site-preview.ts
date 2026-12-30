import type { EmbedKind, SiteContent } from '../../shared/sites.ts'
import { onTopics } from '../lib/bus.ts'
import { seal, unseal } from '../lib/seal.ts'
import { cloudUrl } from '../providers/cloud.ts'
import { draftDoc, formDoc } from './forms.ts'
import { buildSite, linksOf, type SiteAsset } from './site-build.ts'
import { embedHtml } from './site-embeds.ts'
import { contentOf, facts, getSite, hashOf, siteOf, versionOf } from './sites.ts'
import { legalDoc } from './widget.ts'

const HOURS = 12 * 3_600_000

export type Shown = { siteId: string; versionId?: string; small?: boolean }
const contentFor = ({ siteId, versionId }: Shown) => (versionId ? versionOf(siteOf(siteId).id, versionId) : contentOf(siteId))
export function previewUrl(shown: Shown): string {
  contentFor(shown)
  return `/site-preview/${seal(JSON.stringify([shown.siteId, Date.now() + HOURS, shown.versionId, shown.small])).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}/`
}
export function shownBy(token: string): Shown | null {
  try { const [siteId, until, versionId, small] = JSON.parse(unseal(token.replaceAll('-', '+').replaceAll('_', '/'))) as [string, number, string?, boolean?]; return until > Date.now() ? { siteId, ...(versionId && { versionId }), ...(small && { small }) } : null } catch { return null }
}

const made = new Map<string, { key: string; files: Promise<Map<string, SiteAsset>> }>()
onTopics(topics => { if (topics.some(t => ['sites', 'forms', 'settings', 'phone', 'cloud'].includes(t))) made.clear() })
export async function previewFiles(shown: Shown, page: boolean): Promise<Map<string, SiteAsset>> {
  const { siteId, versionId = '' } = shown, name = `${siteId} ${versionId}`, last = made.get(name)
  if (last && !page) return last.files
  const content = contentFor(shown), about = facts(), key = hashOf([content, about, cloudUrl()])
  if (last?.key === key) return last.files
  const files = buildSite(content, { origin: '', siteId, facts: about, forms: id => draftDoc(id), page: cloudUrl(), preview: true })
  if (made.size > 3) made.delete(made.keys().next().value!)
  made.set(name, { key, files })
  files.catch(() => made.delete(name))
  return files
}
export async function exportSite(siteId: string) {
  const site = getSite(siteId)
  return buildSite(contentOf(siteId), { origin: site.url ?? '', siteId, facts: facts(), forms: id => formDoc(id) ?? draftDoc(id), page: cloudUrl() })
}
export const canvasEmbed = (siteId: string, kind: EmbedKind, attrs: Record<string, string>) => {
  const content: SiteContent = contentOf(siteId)
  return embedHtml(kind, attrs, { facts: facts(), forms: id => draftDoc(id), page: cloudUrl(), origin: getSite(siteId).url ?? '', legal: () => legalDoc(false), pages: content.pages, look: 'canvas', links: linksOf(content), settings: content.settings })
}
