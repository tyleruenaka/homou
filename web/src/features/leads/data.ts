import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { AppInfo, DownloadsWatch, LeadExport, LeadSite, SiteCheck } from '@shared/leads'
import type { FileRow } from '@shared/types'
import { optimistic } from '@/features/tasks/optimistic'
import { api, qs, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { putBack, queryClient as qc, TEAM_DOOR, useMe } from '@/lib/queries'

/** The Downloads folder and the app are only at the computer the CRM runs on. */
export function useAtHome() { const me = useMe(); return me ? me.door === 'home' : !TEAM_DOOR }

export const people = (n: number) => plural(n, 'person', 'people')

// ---- Platforms ----

const SITES = ['leads', 'sites']
export const useSites = () => useQuery({ queryKey: SITES, queryFn: () => api.get<LeadSite[]>('/leads/sites') })
/** On screen first, and back to what it was when the server does not take it. An address that was typed is only shown once it is known to be one. */
export async function saveSites(sites: LeadSite[], typed = false) {
  await qc.cancelQueries({ queryKey: SITES })
  if (!typed) qc.setQueryData(SITES, sites)
  try { qc.setQueryData(SITES, await api.put<LeadSite[]>('/leads/sites', { sites })); return true } catch (err) { putBack('leads')(err); return false }
}
export const useSiteCheck = (url: string) => useQuery({ queryKey: ['leads-check', url], queryFn: () => api.get<SiteCheck>(`/leads/sites/check${qs({ url })}`) })
export const useAppInfo = () => useQuery({ queryKey: ['leads', 'app'], queryFn: () => api.get<AppInfo>('/leads/app'), enabled: useAtHome() })

// ---- Exports ----

const FILES = ['leads', 'files'], store = optimistic<LeadExport>('leads/files')
/** What became of them can change on any other screen, so it is looked at again each time. */
export function useExports() { const query = useQuery({ queryKey: FILES, queryFn: () => api.get<LeadExport[]>('/leads/files'), refetchOnMount: 'always' }); return { ...query, rows: store.useRows(query.data) } }
export const removeExport = (f: LeadExport) => store.remove(f.id, `Deleted "${f.name}"`)
export function dealtWith(id: string, seen = true) {
  qc.setQueryData<LeadExport[]>(FILES, old => old?.map(f => (f.id === id ? { ...f, seen } : f)))
  void api.patch(`/leads/files/${id}`, { seen }).catch(putBack('leads'))
}
/** A file dropped or picked by hand. */
export async function bringIn(files: Iterable<File>) {
  for (const file of files) {
    if (!/\.(csv|tsv|txt)$/i.test(file.name)) { toast.error('Save the spreadsheet as a CSV file first, then drop it here.'); continue }
    try { await api.post<FileRow>(`/leads/files${qs({ name: file.name })}`, new Blob([file], { type: 'text/csv' })) } catch (err) { showError(err) }
  }
}
export const useDownloads = () => useQuery({ queryKey: ['leads', 'downloads'], queryFn: () => api.get<DownloadsWatch>('/leads/downloads'), enabled: useAtHome() })
export async function watchDownloads(on: boolean) {
  qc.setQueryData<DownloadsWatch>(['leads', 'downloads'], old => old && { ...old, on, problem: null })
  try { qc.setQueryData(['leads', 'downloads'], await api.post<DownloadsWatch>('/leads/downloads', { on })) } catch (err) { putBack('leads')(err) }
}

/** "app.apollo.io" out of the whole address. */
export const hostOf = (url: string) => URL.parse(url)?.host.replace(/^www\./, '') ?? url
export function nameOfSite(url: string) { const word = hostOf(url).split('.').find(p => !['app', 'www', 'login', 'dashboard', 'my'].includes(p)) ?? ''; return word.charAt(0).toUpperCase() + word.slice(1) }
