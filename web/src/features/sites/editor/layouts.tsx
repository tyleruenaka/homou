import { useMemo, useState } from 'react'
import type { Look, SectionGroup } from '@shared/sites'
import { pour, read } from '@shared/site-kit/pour'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { sayUndo } from './act'
import { useEditor, useSections } from './context'
import { elementOf } from './html'
import { groupOf, GROUPS } from './names'
import { SectionPreview, useTheme } from './preview'
import { kindOf, type Component } from './types'

export function poured(html: string, from: HTMLElement): string {
  const root = elementOf(html)!, look = from.getAttribute('data-look') as Look | null, id = from.getAttribute('id')
  if (look) root.setAttribute('data-look', look)
  if (id) root.id = id
  pour(root, read(from))
  for (const holder of root.querySelectorAll('[data-homou]')) { const same = from.querySelector(`[data-homou="${holder.getAttribute('data-homou')}"]`); if (same) for (const name of ['data-id', 'data-address', 'data-url']) if (same.getAttribute(name)) holder.setAttribute(name, same.getAttribute(name)!) }
  return root.outerHTML
}

export function Layouts({ on, onDone }: { on: Component; onDone: () => void }) {
  const { canvas, draft, site } = useEditor(), { sections, say } = useSections(), theme = useTheme(draft), kind = kindOf(on), key = canvas.attr(on, 'data-section')
  const [group, setGroup] = useState<SectionGroup>(() => (kind === 'header' || kind === 'footer' ? kind : groupOf(key) ?? 'content')), [from] = useState(() => elementOf(canvas.htmlOf(on))!)
  const choices = useMemo(() => sections?.filter(s => s.group === group && s.key !== key).map(s => ({ ...s, html: poured(say(s), from) })) ?? [], [sections, say, group, key, from])
  const use = (html: string) => { const made = canvas.replace(on, html); onDone(); if (made) { canvas.flash(made); canvas.reach(made) } sayUndo(draft, 'The layout is new, your content is the same') }
  return (
    <div className="space-y-3">
      {!groupOf(key) && kind === 'section' && <div className="flex flex-wrap gap-1.5">{(Object.keys(GROUPS) as SectionGroup[]).filter(g => g !== 'header' && g !== 'footer').map(g => <Button key={g} type="button" size="xs" variant={g === group ? 'secondary' : 'ghost'} className="font-normal" onClick={() => setGroup(g)}>{GROUPS[g]}</Button>)}</div>}
      <div className={cn('grid items-start gap-3', group !== 'header' && 'sm:grid-cols-2')}>
        {choices.map(s => (
          <button key={s.key} type="button" onClick={() => use(s.html)} className="group space-y-1.5 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <SectionPreview html={s.html} site={site} theme={theme} most={170} className="group-hover:border-brand" />
            <span className="block text-xs">{s.name}</span>
          </button>
        ))}
      </div>
      {sections && !choices.length && <p className="text-[13px] text-muted-foreground">There is no other layout for this one yet.</p>}
    </div>
  )
}
