import { ImagePlus, X } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { SitePage } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { mediaUrl, type PagePatch } from '../data'
import { useEditor } from './context'
import { savePage } from './pages'
import { PictureDialog } from './picture-dialog'

const firstWords = (html: string) => { const all = [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('p')].map(p => p.textContent!.replace(/\s+/g, ' ').trim()).find(t => t.length > 50) ?? ''; return all.length > 160 ? `${all.slice(0, 157)}...` : all }
export function PageSettingsForm({ page }: { page: SitePage }) {
  const { site, draft } = useEditor(), s = page.settings, home = page.path === '/', [picking, setPicking] = useState(false), html = page.id === draft.pageId ? draft.doc.html : page.html
  const save = (patch: PagePatch) => void savePage(site.id, page, patch)
  const title = s.title || (home ? site.settings.title || site.name : `${page.name} | ${site.settings.title || site.name}`), said = s.description || (home && site.settings.description) || firstWords(html), host = (site.url ?? 'https://your-website.com').replace(/^https?:\/\//, '')
  return (
    <div className="space-y-5">
      <Text label="Page name" value={page.name} onSave={name => name && save({ name })} />
      {!home && <Text label="URL path" value={page.path} hint="Links to this page are updated, and the old URL redirects here." onSave={path => path && save({ path })} />}
      <section className="space-y-3">
        <h3 className="text-[13px] font-medium">SEO</h3>
        <div className="rounded-md border p-3"><p className="truncate text-xs text-muted-foreground">{host}{home ? '' : page.path}</p><p className="mt-0.5 line-clamp-2 text-[15px] leading-5 text-brand">{title}</p><p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{said || 'Google picks text from the page.'}</p></div>
        <Text label="SEO title" value={s.title} placeholder={title} onSave={v => save({ settings: { title: v } })} />
        <Text label="Meta description" long value={s.description} placeholder={said || 'One or two sentences about this page'} onSave={v => save({ settings: { description: v } })} />
      </section>
      <section className="space-y-2">
        <h3 className="text-[13px] font-medium">Social share image</h3>
        {s.shareImage ? <div className="relative overflow-hidden rounded-md border"><img src={mediaUrl(site.id, s.shareImage)} alt="" className="aspect-[1.91] w-full object-cover" /><Button size="icon-xs" variant="secondary" aria-label="Remove the image" className="absolute top-1.5 right-1.5" onClick={() => save({ settings: { shareImage: '' } })}><X /></Button></div> : <Button variant="outline" size="sm" onClick={() => setPicking(true)}><ImagePlus />Choose an image</Button>}
        <p className="text-xs text-pretty text-muted-foreground">Shown in the preview when the link is shared. 1200 x 630 px works best.</p>
        <PictureDialog open={picking} onOpenChange={setPicking} standIns={false} onPick={shareImage => save({ settings: { shareImage } })} />
      </section>
      <section className="space-y-3">
        <Toggle label="Show in navigation menu" on={s.inMenu} onChange={inMenu => save({ settings: { inMenu } })} />
        <Toggle label="Show header and footer" hint="Turn it off for a landing page." on={s.frame} onChange={frame => save({ settings: { frame } })} />
        <Toggle label="Hide from search engines (noindex)" on={s.hidden} onChange={hidden => save({ settings: { hidden } })} />
      </section>
    </div>
  )
}
function Text({ label, value, hint, placeholder, long, onSave }: { label: string; value: string; hint?: string; placeholder?: string; long?: boolean; onSave: (value: string) => void }) {
  const [text, setText] = useState(value), [was, setWas] = useState(value), id = useId()
  if (value !== was) { setWas(value); setText(value) }
  const done = () => { if (text.trim() !== value) onSave(text.trim()) }, shared = { id, value: text, placeholder, onBlur: done }
  return <div className="space-y-1.5"><label htmlFor={id} className="text-xs text-muted-foreground">{label}</label>{long ? <Textarea {...shared} rows={3} onChange={e => setText(e.target.value)} /> : <Input {...shared} className="h-8" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />}{hint && <p className="text-xs text-pretty text-muted-foreground">{hint}</p>}</div>
}
export function Toggle({ label, hint, on, onChange }: { label: ReactNode; hint?: string; on: boolean; onChange: (on: boolean) => void }) {
  return <label className="flex items-start justify-between gap-3 text-[13px]"><span>{label}{hint && <span className="block text-xs text-pretty text-muted-foreground">{hint}</span>}</span><Switch checked={on} onCheckedChange={onChange} /></label>
}
