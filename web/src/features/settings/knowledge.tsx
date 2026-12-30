import { useMutation } from '@tanstack/react-query'
import { BookOpen, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { KnowledgeView } from '@shared/ai'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useAutoSave } from '@/features/ai/use-auto-save'
import { NameInput } from '@/features/contacts/name-input'
import { AskBox } from '@/features/knowledge/ask-box'
import { addSource, patchSource, removeSource, useKnowledge } from '@/features/knowledge/data'
import { Sources, useOpenSource } from '@/features/knowledge/sources'
import { NeedNote } from '@/features/needs/line'
import { cn } from '@/lib/utils'
import { Group } from './group'

/** Notes most businesses need, with what is worth writing down in each. */
const STARTERS: { title: string; ask: string }[] = [
  { title: 'Services', ask: 'What you offer, who it is for, and what you do not do.' },
  { title: 'Prices', ask: 'What things cost, what is included, and when someone has to ask you for a quote.' },
  { title: 'Common questions', ask: 'Questions people keep asking, each with the answer you like to give.' },
  { title: 'Policies', ask: 'Refunds, cancellations, notice for moving an appointment, payment terms.' },
  { title: 'How we work', ask: 'What happens after someone says yes, step by step, and how long it takes.' },
  { title: 'Never say', ask: 'Promises, discounts or topics AI should leave to you.' },
]
const LINK = 'font-medium text-foreground underline-offset-4 hover:underline'

export function KnowledgeSettings() {
  const { company, error, refetch } = useKnowledge(), { open } = useOpenSource()
  const [fresh, setFresh] = useState<string | null>(null)
  const add = useMutation({ mutationFn: (title: string) => addSource({ kind: 'note', title, agentIds: null }), onSuccess: k => { setFresh(k.id); setTimeout(() => document.getElementById(`note-${k.id}`)?.focus(), 50) } })
  if (error && !company) return <EmptyState icon={BookOpen} title="Your knowledge did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  if (!company) return <div className="cols-104 gap-3">{[0, 1].map(i => <Skeleton key={i} className="h-32" />)}</div>
  const notes = company.filter(k => k.kind === 'note'), others = company.filter(k => k.kind !== 'note')
  const ideas = STARTERS.filter(s => !notes.some(n => n.title.toLowerCase() === s.title.toLowerCase()))
  const starters = (
    <div className="flex flex-wrap gap-2">
      {ideas.map(s => <Button key={s.title} size="sm" variant="outline" className="font-normal" title={s.ask} disabled={add.isPending} onClick={() => add.mutate(s.title)}><Plus />{s.title}</Button>)}
      <Button size="sm" variant="ghost" disabled={add.isPending} onClick={() => add.mutate('New note')}><Plus />Something else</Button>
    </div>
  )
  return (
    <div className="space-y-10">
      <p className="text-pretty text-muted-foreground">AI uses this everywhere: Ask AI, agents, suggested replies, automations, emails and websites. Code is only looked at by Ask AI, agents and AI research, or where you put <Link to="/settings/values" className={LINK}>its tag</Link>. What only one agent needs goes on its own page under Knowledge: <Link to="/agents" className={LINK}>see your agents</Link>. What your business does and how you write is under <Link to="/settings/business#about" className={LINK}>Your business</Link>.</p>
      <NeedNote name="knowledge" />
      <Group title="Notes" description="Facts in your own words. AI has the short ones in mind all the time.">
        {!notes.length ? <div className="space-y-3 rounded-lg border border-dashed p-4"><p className="text-pretty text-muted-foreground">Nothing yet. A few lines on each of these is enough to get useful answers. Pick one to begin.</p>{starters}</div> : (
          <>
            <ul className="cols-104 gap-3">
              {notes.map(k => (
                <li key={k.id} className="rounded-lg border p-2">
                  <div className="flex items-center gap-1.5">
                    <NameInput value={k.title} label={`Title of ${k.title}`} onSave={title => void patchSource(k.id, { title })} className="font-medium" />
                    {!k.body.trim() && k.id !== fresh && <span className="shrink-0 text-xs text-muted-foreground">Empty</span>}
                    <Switch size="sm" aria-label={`AI uses ${k.title}`} title={k.enabled ? 'AI uses this' : 'AI ignores this'} checked={k.enabled} onCheckedChange={enabled => void patchSource(k.id, { enabled })} />
                    <Button variant="ghost" size="icon-xs" aria-label={`Delete ${k.title}`} title="Delete" className="text-muted-foreground" onClick={() => removeSource(k.id, `Deleted "${k.title}"`)}><Trash2 /></Button>
                  </div>
                  <Body note={k} />
                </li>
              ))}
            </ul>
            <div className="mt-4 space-y-2"><p className="text-[13px] text-muted-foreground">Add another</p>{starters}</div>
          </>
        )}
      </Group>
      <Group title="Links, files and code" description="AI looks things up here when someone asks. Links and code are read again every day.">
        <Sources sources={others} agentIds={null} kinds={['link', 'file', 'repo']} empty="Nothing here yet. Add what already answers most questions." />
      </Group>
      {company.length > 0 && <AskBox onOpen={open} />}
    </div>
  )
}
function Body({ note: k }: { note: KnowledgeView }) {
  const { text, type, done } = useAutoSave(k.body, body => patchSource(k.id, { body }).then(saved => !!saved))
  return <Textarea id={`note-${k.id}`} aria-label={k.title} value={text} onChange={e => type(e.target.value)} onBlur={done} placeholder={STARTERS.find(s => s.title === k.title)?.ask ?? 'What AI should know'} className={cn('mt-1 max-h-96 min-h-20', !k.enabled && 'text-muted-foreground')} />
}
