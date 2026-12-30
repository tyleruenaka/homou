import { useQuery, type QueryClient } from '@tanstack/react-query'
import type { DomainsView } from '@shared/domains'
import { toast } from 'sonner'
import type { PageSettings, SectionInfo, SitePage, SiteRow, SiteSettings, SiteTheme, SiteVersion, SiteView, SiteWish } from '@shared/sites'
import { api, qs, showError } from '@/lib/api'
import { at } from '@/lib/place'
import { putBack, queryClient } from '@/lib/queries'

export type Library = { sections: SectionInfo[]; templates: { key: string; name: string; description: string; icon: string; theme: SiteTheme }[] }
export type SitePatch = Partial<Pick<SiteView, 'name' | 'theme' | 'header' | 'footer'>> & { settings?: Partial<SiteSettings> }
export type PagePatch = Partial<Pick<SitePage, 'name' | 'path' | 'html'>> & { settings?: Partial<PageSettings>; openedAt?: number }

export const siteKey = (id: string) => ['sites', 'one', id]
export const useSites = () => useQuery({ queryKey: ['sites', 'list'], queryFn: () => api.get<SiteRow[]>('/sites') })
export const useSite = (id: string) => useQuery({ queryKey: siteKey(id), queryFn: () => api.get<SiteView>(`/sites/${id}`) })
export const useLibrary = () => useQuery({ queryKey: ['site-library'], queryFn: () => api.get<Library>('/sites/library') })
export const useDomains = () => useQuery({ queryKey: ['domains'], queryFn: () => api.get<DomainsView>('/domains') })

const keep = (qc: QueryClient, site: SiteView) => { qc.setQueryData(siteKey(site.id), site); return site }
export async function patchSite(id: string, patch: SitePatch) {
  queryClient.setQueryData<SiteView>(siteKey(id), old => old && { ...old, ...patch, settings: { ...old.settings, ...patch.settings } })
  return keep(queryClient, await api.patch<SiteView>(`/sites/${id}`, patch))
}
export async function patchPage(siteId: string, pageId: string, patch: PagePatch) {
  const page = await api.patch<SitePage>(`/sites/${siteId}/pages/${pageId}`, patch)
  queryClient.setQueryData<SiteView>(siteKey(siteId), old => old && { ...old, changed: true, pages: old.pages.map(p => (p.id === pageId ? page : p)) })
  return page
}
export const publishSite = async (id: string, name?: string) => keep(queryClient, await api.post<SiteView>(`/sites/${id}/publish`, { name }))
export const takeOffline = async (id: string) => keep(queryClient, await api.post<SiteView>(`/sites/${id}/offline`, {}))
export const previewUrl = async (id: string, small?: boolean) => at((await api.post<{ url: string }>(`/sites/${id}/preview`, { small })).url)
export const mediaUrl = (siteId: string, path: string) => at(`/api/sites/${siteId}/media${path}`)

const LIST = ['sites', 'list']
export const useVersions = (id: string, enabled = true) => useQuery({ queryKey: ['sites', 'versions', id], queryFn: () => api.get<SiteVersion[]>(`/sites/${id}/versions`), enabled })
export const usePreviewUrl = (id: string, enabled = true, small = false) => useQuery({ queryKey: ['site-preview', id, small], queryFn: () => previewUrl(id, small), enabled, staleTime: 6 * 3_600_000, gcTime: 6 * 3_600_000 })
export const saveSite = (id: string, patch: SitePatch) => patchSite(id, patch).then(() => true, err => { putBack('sites')(err); return false })
export const makeSite = async (input: { name?: string; template?: string; theme?: SiteTheme } = {}) => keep(queryClient, await api.post<SiteView>('/sites', input))
export const writeSite = async (wish: SiteWish) => keep(queryClient, await api.post<SiteView>('/sites/write', wish))
export const copySite = async (id: string) => keep(queryClient, await api.post<SiteView>(`/sites/${id}/copy`, {}))
export async function deleteSite(site: Pick<SiteRow, 'id' | 'name' | 'live'>, leave?: () => void) {
  const before = queryClient.getQueryData<SiteRow[]>(LIST), back = () => void api.post<SiteView>(`/sites/${site.id}/back`, {}).then(() => queryClient.invalidateQueries({ queryKey: ['sites'] }), showError)
  queryClient.setQueryData<SiteRow[]>(LIST, old => old?.filter(s => s.id !== site.id))
  try { await api.del(`/sites/${site.id}`) } catch (err) { queryClient.setQueryData(LIST, before); return showError(err) }
  leave?.()
  toast(`Deleted "${site.name}"`, { duration: 10_000, ...(site.live && { description: 'It is offline now.' }), action: { label: 'Undo', onClick: back } })
}
export const exportUrl = (id: string) => at(`/api/sites/${id}/export`)
export async function bringSite(name: string, zip: Blob): Promise<SiteView> {
  const { id } = await makeSite({ name })
  try { return keep(queryClient, await api.post<SiteView>(`/sites/${id}/import`, zip)) } catch (err) { await api.del(`/sites/${id}`).catch(() => {}); throw err }
}
export const restoreVersion = async (siteId: string, versionId: string) => keep(queryClient, await api.post<SiteView>(`/sites/${siteId}/versions/${versionId}/restore`, {}))
export const keepVersion = (siteId: string, name: string) => api.post<SiteVersion>(`/sites/${siteId}/versions`, { name })
export const toSite = (id: string, more: { view?: string; page?: string; section?: string; walk?: string } = {}) => `/sites/${id}${qs(more)}`
