import { toast } from 'sonner'
import type { SitePage, SiteView } from '@shared/sites'
import { api, showError } from '@/lib/api'
import { putBack, queryClient } from '@/lib/queries'
import { patchPage, siteKey, type PagePatch } from '../data'

const show = (siteId: string, turn: (pages: SitePage[]) => SitePage[]) => queryClient.setQueryData<SiteView>(siteKey(siteId), old => old && { ...old, pages: turn(old.pages) })
export async function savePage(siteId: string, page: SitePage, patch: PagePatch) {
  show(siteId, pages => pages.map(p => (p.id === page.id ? { ...p, ...(patch.name && { name: patch.name }), settings: { ...p.settings, ...patch.settings } } : p)))
  try { return await patchPage(siteId, page.id, patch) } catch (err) { putBack('sites')(err); return null }
}
export async function newPage(siteId: string, input: { name: string; path?: string; from?: string; kind?: string; html?: string; settings?: Partial<SitePage['settings']> }) {
  const page = await api.post<SitePage>(`/sites/${siteId}/pages`, input)
  show(siteId, pages => [...pages.filter(p => p.id !== page.id), page])
  return page
}
export function orderPages(siteId: string, ids: string[]) {
  show(siteId, pages => ids.flatMap(id => pages.find(p => p.id === id) ?? []))
  void api.post(`/sites/${siteId}/pages/order`, { ids }).catch(putBack('sites'))
}
export async function removePage(site: SiteView, page: SitePage) {
  try {
    await api.del(`/sites/${site.id}/pages/${page.id}`)
    show(site.id, pages => pages.filter(p => p.id !== page.id))
    toast(`Deleted "${page.name}"`, { duration: 10_000, action: { label: 'Undo', onClick: () => void api.post<SitePage>(`/sites/${site.id}/pages/back`, { page }).then(back => show(site.id, pages => [...pages.filter(p => p.id !== back.id), back].sort((a, b) => a.position - b.position)), showError) } })
    return true
  } catch (err) { showError(err); return false }
}
