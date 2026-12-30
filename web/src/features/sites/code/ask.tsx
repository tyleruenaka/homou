import { ArrowUp, Sparkles } from 'lucide-react'
import { useMemo, useState } from 'react'
import TextareaAutosize from 'react-textarea-autosize'
import { toast } from 'sonner'
import type { SiteView } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { useShell } from '@/components/app/shell'
import { NeedNote } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { api, showError } from '@/lib/api'
import { plural } from '@/lib/format'
import { keys } from '@/lib/keys'
import { cn } from '@/lib/utils'
import { diffLines, hunksOf, rowsOf } from './diff'
import { languageOf } from './editor'
import { elementAround } from './element'
import { tight } from './icons'
import type { Source } from './source'

const IDEAS = [['Fix spelling', 'Fix spelling and grammar. Change nothing else.', 'html'], ['Better on phones', 'Make this look right on a phone. Keep how it looks on a computer.', 'html'], ['Tidy the code', 'Clean up this code. It has to look exactly as before.']]
type Offer = { source: Source; name: string; from: number; to: number; before: string; after: string; said: string }

const partOf = (source: Source) => { const { from, to } = source.editor.selection.main, { text } = source; return elementAround(text, from, to) }

export function useAsk(site: SiteView) {
  const [busy, setBusy] = useState<Source | null>(null), [offer, setOffer] = useState<Offer | null>(null), { openAssistant } = useShell()
  const ask = async (source: Source, pageId: string, name: string, what: string) => {
    if (busy) return false
    setBusy(source)
    try {
      await source.settled()
      if (languageOf(source.key) !== 'html') { openAssistant(`On the website "${site.name}", in the file ${source.key}: ${what}`); return true }
      const { text } = source, all = { from: 0, to: text.length, one: false }, at = partOf(source) ?? (source.key === 'header' || source.key === 'footer' ? elementAround(text, 0, text.length) : null) ?? all, before = text.slice(at.from, at.to)
      const { html, said } = await api.post<{ html: string; said: string }>(`/sites/${site.id}/write`, { pageId, html: before, ask: what, whole: !at.one }), after = source.shown(html)
      const now = source.text, from = now.slice(at.from, at.to) === before ? at.from : now.indexOf(before)
      if (from < 0) throw new Error(`You changed ${name} while AI was working on it, so its answer does not fit any more. Ask once more.`)
      if (after.trim() === before.trim()) toast('AI would leave it as it is', { description: said })
      else setOffer({ source, name, from, to: from + before.length, before, after: before.endsWith('\n') && !after.endsWith('\n') ? `${after}\n` : after, said })
      return true
    } catch (err) { showError(err); return false } finally { setBusy(null) }
  }
  const keep = () => {
    if (!offer) return
    const { source, from, to, before, after, name } = offer
    setOffer(null)
    source.write(after, from, to)
    void source.flush().catch(() => {})
    toast(`AI changed ${name}`, { action: { label: 'Undo', onClick: () => { const at = source.text.slice(from, from + after.length) === after ? from : source.text.indexOf(after); if (at < 0) toast.error('It was changed since then. Use the history to go back.'); else source.write(before, at, at + after.length) } } })
  }
  const dialog = (
    <Dialog open={!!offer} onOpenChange={o => { if (!o) setOffer(null) }}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-3 sm:max-w-4xl" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); keep() } }}>
        <DialogHeader><DialogTitle>What AI would change on {offer?.name}</DialogTitle><DialogDescription className="text-pretty">{offer?.said || 'Nothing is changed yet.'}</DialogDescription></DialogHeader>
        {offer && <Difference before={offer.before} after={offer.after} />}
        <DialogFooter><Button type="button" variant="outline" onClick={() => setOffer(null)}>Leave it as it was</Button><Button type="button" onClick={keep}>Keep the change</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
  return { busy, ask, dialog }
}

export function AskAi({ source, pageId, name, wide, asking: { busy, ask } }: { source: Source; pageId: string; name: string; wide: boolean; asking: ReturnType<typeof useAsk> }) {
  const need = useNeed('ai'), [open, setOpen] = useState(false), [wish, setWish] = useState(''), [part, setPart] = useState<string | null>(null), isHtml = languageOf(source.key) === 'html', here = busy === source
  const show = (on: boolean) => { if (on && isHtml) { const at = partOf(source), line = (pos: number) => source.editor.doc.lineAt(pos).number; setPart(at && (line(at.from) === line(at.to) ? `line ${line(at.from)}` : `lines ${line(at.from)} to ${line(at.to)}`)) } setOpen(on) }
  const go = (what: string) => { if (!what.trim()) return; setOpen(false); void ask(source, pageId, name, what.trim()).then(done => { if (done) setWish('') }) }
  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverTrigger asChild><Button type="button" variant="ghost" size={wide ? 'sm' : 'icon-sm'} className="h-7" aria-label={wide ? undefined : 'Ask AI'} title={busy && !here ? 'AI is still busy with the other file' : undefined} aria-busy={here} disabled={!!busy}>{here ? <Spinner /> : <Sparkles className="text-brand" />}{wide && (here ? 'AI is on it' : 'Ask AI')}</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-88 p-2">
        {need.missing ? <NeedNote name="ai" /> : (
          <form onSubmit={e => { e.preventDefault(); go(wish) }}>
            <p className="px-1 pb-1.5 text-xs text-muted-foreground">{part ? `About what you selected, ${part}` : isHtml ? `About all of ${name}. Select a part first to change only that.` : `About ${name}`}</p>
            <div className="flex items-end gap-1.5 rounded-md border px-2.5 py-1 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40">
              <TextareaAutosize autoFocus aria-label="What should be different?" placeholder="What should be different?" maxRows={8} value={wish} onChange={e => setWish(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(wish) } }} className="min-w-0 flex-1 resize-none bg-transparent py-1 text-sm outline-none placeholder:text-muted-foreground" />
              <Button type="submit" variant="secondary" size="icon-sm" className="size-7" aria-label="Ask AI" disabled={!wish.trim()}><ArrowUp /></Button>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">{IDEAS.filter(([, , only]) => isHtml || !only).map(([label, what]) => <Button key={label} type="button" variant="outline" size="xs" className="font-normal" onClick={() => go(what)}>{label}</Button>)}</div>
            <p className="px-1 pt-2 text-xs text-muted-foreground">{isHtml ? 'You see what would change before anything does.' : `AI changes it here while you watch. ${keys('⌘Z')} brings back what was.`}</p>
          </form>
        )}
      </PopoverContent>
    </Popover>
  )
}

function Difference({ before, after }: { before: string; after: string }) {
  const { hunks, out, into } = useMemo(() => { const rows = rowsOf(diffLines(tight(before), tight(after))), count = (kind: string) => rows.filter(r => r.kind === kind).length; return { hunks: hunksOf(rows), out: count('out'), into: count('in') } }, [before, after])
  return (
    <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
      <p className="sticky top-0 border-b bg-background px-3 py-1.5 text-xs text-muted-foreground">{plural(into, 'new line')}, {plural(out, 'line')} gone</p>
      <div className="py-1 font-mono text-xs leading-5">
        {hunks.map((h, i) => (
          <div key={i}>
            {h.skipped > 0 && <p className="px-3 py-1 font-sans text-muted-foreground">{plural(h.skipped, 'line')} the same</p>}
            {h.rows.map((r, n) => <div key={n} className={cn('flex gap-2 px-3', r.kind === 'in' && 'bg-success/10', r.kind === 'out' && 'bg-destructive/8')}><span aria-label={r.kind === 'in' ? 'New' : r.kind === 'out' ? 'Gone' : undefined} className="w-2 shrink-0 text-muted-foreground select-none">{r.kind === 'in' ? '+' : r.kind === 'out' ? '-' : ''}</span><span className="min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap">{r.parts.map((p, k) => (p.loud ? <mark key={k} className={cn('rounded-xs text-inherit', r.kind === 'in' ? 'bg-success/30' : 'bg-destructive/25')}>{p.text.replace(/\n$/, '')}</mark> : p.text.replace(/\n$/, '')))}</span></div>)}
          </div>
        ))}
      </div>
    </div>
  )
}
