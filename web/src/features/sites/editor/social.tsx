import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { api, qs } from '@/lib/api'
import { Pick } from './act'
import { SPOT, setValue, valueOf } from './classes'
import { useCanvas, useEditor } from './context'
import { elementOf } from './html'
import { Drawn, type Drawing } from './icon-picker'
import { classesOf, kindOf, type Component } from './types'

const NETWORKS: Record<string, { name: string; at: string }> = {
  facebook: { name: 'Facebook', at: 'https://www.facebook.com/' }, instagram: { name: 'Instagram', at: 'https://www.instagram.com/' }, google: { name: 'Google', at: 'https://www.google.com/' }, tiktok: { name: 'TikTok', at: 'https://www.tiktok.com/@' },
  youtube: { name: 'YouTube', at: 'https://www.youtube.com/@' }, linkedin: { name: 'LinkedIn', at: 'https://www.linkedin.com/company/' }, x: { name: 'X', at: 'https://x.com/' }, yelp: { name: 'Yelp', at: 'https://www.yelp.com/biz/' },
  whatsapp: { name: 'WhatsApp', at: 'https://wa.me/' }, nextdoor: { name: 'Nextdoor', at: 'https://nextdoor.com/pages/' }, pinterest: { name: 'Pinterest', at: 'https://www.pinterest.com/' }, threads: { name: 'Threads', at: 'https://www.threads.com/@' },
}
export const networkIcons = { queryKey: ['site-icons', 'networks'], queryFn: () => api.get<Drawing[]>(`/sites/icons${qs({ names: Object.keys(NETWORKS).map(key => `social:${key}`).join() })}`), staleTime: Infinity }
const keyOf = (icon: string | null | undefined) => icon?.replace('social:', '') ?? '', startOf = (key: string) => `${new URL(NETWORKS[key]!.at).origin}/`
const DRAWN = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'
export const socialLinks = (drawings: Drawing[]) => `<ul class="mt-6 flex flex-wrap gap-2">${drawings.slice(0, 3).map(({ name, body }) => `<li><a href="${startOf(keyOf(name))}" aria-label="${NETWORKS[keyOf(name)]!.name}" class="flex size-11 items-center justify-center rounded-lg border border-border transition-colors hover:bg-primary hover:text-primary-foreground"><svg data-icon="${name}" class="size-5" ${DRAWN}>${body}</svg></a></li>`).join('')}</ul>`

export function pageAt(key: string, typed: string): string {
  const said = typed.trim().replace(/^@/, '')
  if (!said) return startOf(key)
  return /^https?:\/\//i.test(said) ? said : said.includes('/') ? `https://${said}` : NETWORKS[key]!.at + (key === 'whatsapp' ? said.replace(/\D/g, '') : said)
}
const shortOf = (href: string) => { const bare = !URL.canParse(href) || /^(\/|\/@|\/(company|biz|pages)\/)$/.test(new URL(href).pathname); return bare ? '' : href.replace(/^https?:\/\/(www\.)?/, '') }

export function OfSocial({ on }: { on: Component }) {
  const { canvas, device } = useEditor(), { data: drawings } = useQuery(networkIcons), links: Component[] = [], classes = classesOf(on)
  useCanvas(canvas)
  on.onAll((c: Component) => { if (c.get('tagName') === 'a') links.push(c) })
  const iconOf = (link: Component) => keyOf(canvas.attr(canvas.within(link, c => kindOf(c) === 'icon') ?? link, 'data-icon'))
  const itemOf = (at: Component): Component => { const up = at.parent()!; return up === on || up.getEl()!.querySelectorAll('a').length > 1 ? at : itemOf(up) }
  const add = ({ name, body }: Drawing) => {
    const last = itemOf(links.at(-1)!), made = elementOf(canvas.htmlOf(last))!, link = made.matches('a') ? made : made.querySelector('a')!, icon = link.querySelector('svg')!
    link.setAttribute('href', startOf(keyOf(name)))
    link.setAttribute('aria-label', NETWORKS[keyOf(name)]!.name)
    icon.setAttribute('data-icon', name)
    icon.innerHTML = body
    canvas.put(last.parent()!, made.outerHTML)
  }
  const used = links.map(iconOf)
  return (
    <>
      <section aria-label="Where they lead" className="space-y-1.5">
        <h3 className="text-xs text-muted-foreground">Your page there, or just your name</h3>
        {links.map(link => <One key={link.cid} name={iconOf(link)} body={drawings?.find(d => keyOf(d.name) === iconOf(link))?.body ?? ''} href={canvas.attr(link, 'href') ?? ''} onSave={href => canvas.setAttrs(link, { href })} onRemove={links.length > 1 ? () => canvas.drop(itemOf(link)) : undefined} />)}
      </section>
      <section aria-label="Add another" className="space-y-1.5">
        <h3 className="text-xs text-muted-foreground">Add another</h3>
        <div className="flex flex-wrap gap-1.5">{drawings?.filter(d => !used.includes(keyOf(d.name))).map(d => <button key={d.name} type="button" title={NETWORKS[keyOf(d.name)]!.name} aria-label={`Add ${NETWORKS[keyOf(d.name)]!.name}`} onClick={() => add(d)} className="grid size-8 place-items-center rounded-md border outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"><Drawn body={d.body} className="size-4" /></button>)}</div>
      </section>
      <section aria-label="Align" className="space-y-1.5"><h3 className="text-xs text-muted-foreground">Align</h3><Pick label="Align" value={valueOf(classes, SPOT, device)} options={SPOT.options} onPick={v => canvas.setClasses(on, setValue(classes, SPOT, v, device))} /></section>
    </>
  )
}
function One({ name, body, href, onSave, onRemove }: { name: string; body: string; href: string; onSave: (href: string) => void; onRemove?: () => void }) {
  const known = NETWORKS[name], label = known?.name ?? 'Link', short = shortOf(href), [text, setText] = useState(short), [was, setWas] = useState(short)
  if (short !== was) { setWas(short); setText(short) }
  const save = () => { if (text.trim() !== short) onSave(known ? pageAt(name, text) : text.trim()) }
  return (
    <div className="flex items-center gap-1.5">
      <span title={label} className="grid size-8 shrink-0 place-items-center"><Drawn body={body} className="size-4" /></span>
      <Input aria-label={label} placeholder={name === 'whatsapp' ? 'Your number' : `${label} name or link`} value={text} spellCheck={false} onChange={e => setText(e.target.value)} onBlur={save} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} className="h-8 min-w-0" />
      {onRemove && <Button variant="ghost" size="icon-xs" aria-label={`Remove ${label}`} className="shrink-0 text-muted-foreground" onClick={onRemove}><X /></Button>}
    </div>
  )
}
