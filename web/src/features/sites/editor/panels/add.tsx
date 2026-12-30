import { ArrowUp, Sparkles } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import type { SectionGroup, SectionInfo } from '@shared/sites'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { useIsMobile } from '@/hooks/use-mobile'
import { api, showError } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { sayUndo } from '../act'
import { useCanvas, useEditor, useSections } from '../context'
import { elementOf } from '../html'
import { GROUPS } from '../names'
import { inSection, PARTS, type Part } from '../parts'
import { SectionPreview, useTheme } from '../preview'
import { networkIcons, socialLinks } from '../social'
import { kindOf } from '../types'

const ORDER = (Object.keys(GROUPS) as SectionGroup[]).filter(g => g !== 'header' && g !== 'footer')
const WORDS: Partial<Record<SectionGroup, string>> = { hero: 'top start headline banner', services: 'offer features what we do', about: 'story who we are', proof: 'testimonials logos results stars', gallery: 'photos images portfolio', steps: 'process timeline', pricing: 'cost plans packages', team: 'people staff', faq: 'faq answers', contact: 'address phone map hours', form: 'contact lead quote', booking: 'calendar appointment', cta: 'call to action button', content: 'article paragraph video' }
export function AddPanel() {
  const { canvas, draft, site, place, setPlace, openPanel } = useEditor(), isMobile = useIsMobile(), { selected } = useCanvas(canvas), { sections, say } = useSections(), theme = useTheme(draft), [text, setText] = useState(''), q = useDeferredValue(text.trim().toLowerCase()), body = useRef<HTMLDivElement>(null), [now, setNow] = useState<SectionGroup>('hero')
  const groups = useMemo(() => ORDER.flatMap(group => { const all = sections?.filter(s => s.group === group) ?? [], hit = `${GROUPS[group]} ${WORDS[group] ?? ''}`.toLowerCase().includes(q), some = q && !hit ? all.filter(s => s.name.toLowerCase().includes(q)) : all; return some.length ? [{ group, some }] : [] }), [sections, q])
  const spot = () => place ?? (selected && canvas.topOf(selected).parent() && canvas.isTop(canvas.topOf(selected)) ? canvas.topOf(selected).index() + 1 : canvas.sections().length)
  const add = (html: string) => { const at = spot(), made = canvas.insert(html, at); setPlace(null); return made }
  const use = (html: string) => { add(html); if (isMobile) openPanel(null) }
  const said = ({ key, name, html }: Part) => (key === 'button' || key === 'picture' ? elementOf(say({ key: `part-${key}`, group: 'content', name, html: `<section><div>${html}</div></section>` }))!.firstElementChild!.innerHTML : html)
  const addPart = async (part: Part) => {
    const html = part.key === 'social' ? socialLinks(await queryClient.fetchQuery(networkIcons)) : said(part), near = place === null && selected?.parent() && !(part.wide && canvas.numberOf(selected) === 'header') ? canvas.addInside(html, selected) : null, made = near ?? add(inSection(html)), one = made && (near ?? canvas.within(made, c => !!kindOf(c)))
    if (isMobile) openPanel(null)
    if (!one) return
    canvas.select(one)
    if (canvas.writes(one) && !isMobile) canvas.edit(one)
    if (part.asks) canvas.point()
  }
  useEffect(() => {
    const look = new IntersectionObserver(entries => { const top = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (top) setNow((top.target as HTMLElement).dataset.group as SectionGroup) }, { root: body.current, rootMargin: '-10% 0px -70% 0px' })
    for (const el of body.current!.querySelectorAll('[data-group]')) look.observe(el)
    return () => look.disconnect()
  }, [groups])
  const jump = (group: SectionGroup) => body.current!.querySelector(`[data-group=${group}]`)?.scrollIntoView({ block: 'start' })
  const carry = (s: SectionInfo) => ({ draggable: true, onDragStart: (e: React.DragEvent) => { e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', s.name); canvas.carried = say(s) }, onDragEnd: () => { canvas.carried = null; canvas.setPlace(null) } })
  return (
    <>
      <div className="space-y-2 border-b p-3">
        <SearchInput value={text} onChange={setText} placeholder="Search sections" className="sm:w-full" />
        {!q && <nav aria-label="Kinds of sections" className="-mx-3 flex gap-1 overflow-x-auto px-3 [scrollbar-width:none]">{groups.map(({ group, some }) => <button key={group} type="button" onClick={() => jump(group)} aria-current={group === now || undefined} ref={el => { if (el && group === now) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }} className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-current:bg-accent aria-current:text-foreground">{GROUPS[group]}<span className="tabular-nums opacity-60">{some.length}</span></button>)}</nav>}
      </div>
      <div ref={body} className="min-h-0 flex-1 space-y-6 overflow-y-auto p-3">
        {!q && <Write onMade={use} />}
        {!q && (
          <section aria-label="Small things">
            <h3 className="mb-2 text-[13px] font-medium">Small things</h3>
            <div className="grid grid-cols-4 gap-1.5">{PARTS.map(p => <button key={p.key} type="button" data-makes onClick={() => void addPart(p).catch(showError)} className="flex h-15 flex-col items-center justify-center gap-1.5 rounded-md border text-[11px] outline-none hover:border-foreground/25 hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/40"><p.icon className="size-4 text-foreground/80" />{p.name}</button>)}</div>
          </section>
        )}
        {groups.map(({ group, some }) => (
          <section key={group} data-group={group} aria-label={GROUPS[group]} className="scroll-mt-3">
            <h3 className="mb-2 text-[13px] font-medium">{GROUPS[group]}</h3>
            <div className="space-y-3">{some.map(s => (
              <button key={s.key} type="button" data-makes {...carry(s)} onClick={() => use(say(s))} className="group block w-full space-y-1.5 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <SectionPreview html={() => say(s)} site={site} theme={theme} className="group-hover:border-brand" />
                <span className="block text-xs text-muted-foreground group-hover:text-foreground">{s.name}</span>
              </button>
            ))}</div>
          </section>
        ))}
        {!sections && [0, 1, 2].map(i => <Skeleton key={i} className="h-32 rounded-md" />)}
        {sections && q && !groups.length && <p className="py-8 text-center text-[13px] text-pretty text-muted-foreground">Nothing for "{text}". Try a shorter word, or let AI make it.</p>}
      </div>
    </>
  )
}

function Write({ onMade }: { onMade: (html: string) => void }) {
  const { site, page, draft } = useEditor(), [text, setText] = useState(''), [busy, setBusy] = useState(false), [open, setOpen] = useState(false), need = useNeed('ai')
  const go = async () => {
    const ask = text.trim()
    if (!ask || busy) return
    setBusy(true)
    try { const { html, said } = await api.post<{ html: string; said: string }>(`/sites/${site.id}/write`, { pageId: page.id, html: inSection('<p class="text-lg">Empty</p>'), ask: `Turn this empty section into a new one for this page. What it should be: ${ask}` }); onMade(html); setText(''); sayUndo(draft, said || 'The section is there') } catch (err) { showError(err) } finally { setBusy(false) }
  }
  if (!open) return <Button type="button" variant="outline" size="sm" className="w-full justify-start font-normal" onClick={() => setOpen(true)}><Sparkles className="text-brand" />Describe it and AI makes it</Button>
  if (need.missing) return <NeedNote name="ai" />
  return (
    <form onSubmit={e => { e.preventDefault(); void go() }} className="rounded-md border p-2 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40">
      <TextareaAutosize autoFocus minRows={2} maxRows={8} aria-label="Describe the section" placeholder="Our opening hours as a table, next to a picture of the shop" value={text} disabled={busy} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void go() } if (e.key === 'Escape') { e.stopPropagation(); setOpen(false) } }} className="block w-full resize-none bg-transparent text-sm outline-none placeholder:text-muted-foreground disabled:opacity-60" />
      <div className="mt-1 flex items-center justify-between"><span className={cn('text-xs text-muted-foreground', busy && 'shimmer')}>{busy ? 'AI is writing' : ''}</span><Button type="submit" variant="secondary" size="icon-sm" className="size-7" aria-label="Make this section" disabled={!text.trim() || busy}>{busy ? <Spinner /> : <ArrowUp />}</Button></div>
    </form>
  )
}
