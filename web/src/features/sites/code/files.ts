import { toast } from 'sonner'
import type { SiteFile, SiteView } from '@shared/sites'
import { latin } from '@shared/slug'
import type { useConfirm } from '@/components/app/confirm'
import { api, qs, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { queryClient } from '@/lib/queries'
import { mediaUrl, siteKey } from '../data'
import { packed, useful, zipIn, type Found } from '../folder'
import { readFile, showFiles, writeFile, type Store } from './source'

export { dropped, picked, type Found } from '../folder'
export type Node = { path: string; name: string; depth: number; file: SiteFile | null }
const IS_TEXT = /\.(html?|css|m?js|json|svg|xml|txt|md|csv|webmanifest|vcf|ics|vtt)$/i, IS_PAGE = /\.html?$/i
const sorted = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' })

export function treeOf(files: SiteFile[]): Node[] {
  const inside = (folder: string, depth: number): Node[] => {
    const here = files.filter(f => f.path.startsWith(folder)), rest = here.map(f => f.path.slice(folder.length)), folders = [...new Set(rest.filter(p => p.includes('/')).map(p => p.split('/')[0]))].sort(sorted)
    return [...folders.flatMap(name => [{ path: `${folder}${name}/`, name, depth, file: null }, ...inside(`${folder}${name}/`, depth + 1)]), ...here.filter((_, i) => !rest[i].includes('/')).sort((a, b) => sorted(a.path, b.path)).map(file => ({ path: file.path, name: file.path.slice(folder.length), depth, file }))]
  }
  return inside('/', 0)
}
export const cleaned = (path: string) => `/${path.split('/').filter(p => p && p !== '.').map(p => latin(p).replace(/[^A-Za-z0-9._~@-]+/g, '-').replace(/^-+|-+$/g, '')).join('/')}`

async function bringPages(store: Store, files: Found[]): Promise<void> {
  const zip = await packed(files)
  await store.flush()
  queryClient.setQueryData(siteKey(store.site.id), await api.post<SiteView>(`/sites/${store.site.id}/import`, zip))
}
const send = (siteId: string, file: Blob, to: { path?: string; name?: string }) => api.post<SiteFile>(`/sites/${siteId}/upload${qs(to)}`, file.type ? file : new Blob([file], { type: 'application/octet-stream' }))
const drop = (siteId: string, path: string) => api.del(`/sites/${siteId}/file${qs({ path })}`)

export async function bring(store: Store, found: Found[], into: string | null, confirm: ReturnType<typeof useConfirm>): Promise<string | null> {
  const files = useful(found), { site } = store, pages = files.filter(f => IS_PAGE.test(f.path)).length, zip = zipIn(files)
  if (!files.length) return null
  if (zip || pages) {
    if (!await confirm({ title: zip ? 'Unpack this ZIP file here?' : `Bring in ${plural(pages, 'page')}${files.length > pages ? ` and ${plural(files.length - pages, 'file')}` : ''}?`, description: 'HTML files become pages of this website, everything else becomes files. Whatever has the same address is replaced. How it is now is kept in the history.', action: 'Bring in' })) return null
    const busy = toast.loading('Bringing it in')
    try { await bringPages(store, files); toast.success('Everything is in') } catch (err) { showError(err) } finally { toast.dismiss(busy) }
    return null
  }
  const wanted = files.map(({ path, file }) => ({ file, path: into ? cleaned(into + path) : path.includes('/') || IS_TEXT.test(path) ? cleaned(path) : null })), there = wanted.filter(w => site.files.some(f => f.path === w.path)).length
  const replace = there > 0 && await confirm({ title: files.length === 1 ? `Replace ${wanted[0].path!.slice(1)}?` : `Replace ${plural(there, 'file')}?`, description: files.length === 1 ? 'There is a file with this name already.' : `${there === files.length ? 'They are' : 'Some are'} on this website already, under the same names.`, action: 'Replace', keep: 'Keep both' })
  const busy = files.length > 1 ? toast.loading(`Uploading ${plural(files.length, 'file')}`) : null, bad: string[] = []
  let last: string | null = null, why = ''
  for (const [i, { file, path }] of wanted.entries()) {
    if (busy) toast.loading(`Uploading ${i + 1} of ${files.length}`, { id: busy })
    try {
      const old = replace && site.files.find(f => f.path === path)
      if (old && old.isText) last = (await writeFile(site.id, old.path, await file.text())).path
      else { if (old) await drop(site.id, old.path); const made = await send(site.id, file, path ? { path } : { name: file.name }); showFiles(site.id, all => [...all.filter(f => f.path !== made.path), made]); last = made.path }
    } catch (err) { bad.push(file.name); why = err instanceof Error ? err.message : '' }
  }
  if (busy) toast.dismiss(busy)
  if (bad.length) toast.error(bad.length === 1 ? `${bad[0]} was not uploaded` : `${plural(bad.length, 'file')} were not uploaded`, { description: why })
  else if (files.length > 1) toast.success(`${plural(files.length, 'file')} uploaded`)
  return files.length === 1 ? last : null
}

export async function makeFile(store: Store, typed: string): Promise<string | null> {
  const path = cleaned(typed), { site } = store
  if (site.files.some(f => f.path === path)) return path
  try { if (!typed.trim() || typed.trim().endsWith('/')) throw new Error('Add a name for the file too, such as css/extra.css'); return (await writeFile(site.id, path, '')).path } catch (err) { showError(err); return null }
}
export async function moveFiles(store: Store, node: Node, typed: string): Promise<{ from: string; to: string }[]> {
  const { site } = store, to = cleaned(typed), moved: { from: string; to: string }[] = []
  try {
    if (to === '/') throw new Error('Give it a name with letters and numbers')
    await store.flush()
    for (const f of node.file ? [node.file] : site.files.filter(f => f.path.startsWith(node.path))) {
      const made = await api.post<SiteFile>(`/sites/${site.id}/file/move`, { from: f.path, to: node.file ? to : `${to}/${f.path.slice(node.path.length)}` })
      store.move(f.path, made.path)
      showFiles(site.id, all => all.map(old => (old.path === f.path ? made : old)))
      moved.push({ from: f.path, to: made.path })
    }
  } catch (err) { showError(err) }
  return moved
}
export async function removeFiles(store: Store, node: Node) {
  const { site } = store, files = node.file ? [node.file] : site.files.filter(f => f.path.startsWith(node.path))
  try {
    await store.flush()
    const kept = await Promise.all(files.map(async f => ({ path: f.path, was: f.isText ? await readFile(site.id, f.path) : await fetch(mediaUrl(site.id, f.path)).then(r => r.blob()) })))
    for (const f of files) { await drop(site.id, f.path); store.drop(f.path); showFiles(site.id, all => all.filter(o => o.path !== f.path)) }
    const back = async () => { for (const { path, was } of kept) if (typeof was === 'string') await writeFile(site.id, path, was); else { const made = await send(site.id, was, { path }); showFiles(site.id, all => [...all.filter(f => f.path !== made.path), made]) } }
    toast(`Deleted "${node.name}"`, { duration: 10_000, ...(!node.file && { description: plural(files.length, 'file') }), action: { label: 'Undo', onClick: () => void back().catch(showError) } })
  } catch (err) { showError(err) }
}
