import { useMutation } from '@tanstack/react-query'
import { Braces, Check, Copy, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import type { CustomValue } from '@shared/types'
import { knowledgeFields } from '@shared/fields'
import { byName } from '@shared/words'
import { FieldInput } from '@/components/app/field-input'
import { EmptyState } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { NameInput } from '@/features/contacts/name-input'
import { api, showError } from '@/lib/api'
import { putBack, queryClient, useKnowledgeList, useValues } from '@/lib/queries'

/** The tag to paste into a message, copied with one click. */
export function CopyTag({ tag }: { tag: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => void navigator.clipboard.writeText(`{{${tag}}}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  return <Button variant="ghost" size="xs" title={`Copy {{${tag}}} to use in a message`} onClick={copy} className="max-w-80 min-w-0 shrink font-mono text-[11px] text-muted-foreground max-sm:hidden"><span className="truncate">{`{{${tag}}}`}</span>{copied ? <Check className="text-success" /> : <Copy />}</Button>
}

export type UsedBy = { usedBy: string[] }
/** Said when something is deleted that a list, workflow or template still counts on. */
export const stillUsed = ({ usedBy: [first, second, ...more] }: UsedBy, undo = true) => first && `Still used in "${first}"${second ? `${more.length ? ', ' : ' and '}"${second}"` : ''}${more.length ? ` and ${more.length} more` : ''}. ${undo ? 'Undo it, or change' : 'Change'} ${second ? 'those' : 'that'} too.`

export function ValueSettings() {
  const { data: values, isPending } = useValues(), sources = knowledgeFields({ knowledge: useKnowledgeList().data })
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: () => api.post<CustomValue>('/values', { name: name.trim(), value: '' }),
    onSuccess: v => { setName(''); queryClient.setQueryData<CustomValue[]>(['values'], old => [...(old ?? []).filter(x => x.id !== v.id), v].sort((a, b) => byName(a.name, b.name))); setTimeout(() => document.getElementById(`value-${v.id}`)?.focus(), 50) },
  })
  const patch = (v: CustomValue, body: Partial<CustomValue>) => { queryClient.setQueryData<CustomValue[]>(['values'], old => old?.map(x => (x.id === v.id ? { ...x, ...body } : x))); api.patch(`/values/${v.id}`, body).catch(putBack('values')) }
  const remove = (v: CustomValue) => {
    queryClient.setQueryData<CustomValue[]>(['values'], old => old?.filter(x => x.id !== v.id))
    api.del<UsedBy>(`/values/${v.id}`).then(r => toast(`Deleted "${v.name}"`, { description: stillUsed(r) ?? 'Messages that use it will show a blank there.', duration: 10_000, action: { label: 'Undo', onClick: () => void api.post('/values', { name: v.name, value: v.value, key: v.key }).catch(showError) } }), putBack('values'))
  }
  const add = (e: FormEvent) => { e.preventDefault(); if (name.trim()) create.mutate() }
  if (isPending) return <div className="cols-104 gap-2"><Skeleton className="h-20" /><Skeleton className="h-20" /></div>
  return (
    <div className="space-y-4">
      <form onSubmit={add} className="flex max-w-2xl gap-2">
        <Input aria-label="New custom value" placeholder="New value, like Booking link or Holiday hours" value={name} onChange={e => setName(e.target.value)} />
        <Button type="submit" variant="outline" disabled={!name.trim() || create.isPending}><Plus />Add value</Button>
      </form>
      {values?.length ? (
        <ul className="cols-104 overflow-hidden rounded-lg border *:-mr-px *:-mb-px *:border-r *:border-b">
          {values.map(v => (
            <li key={v.id} className="space-y-1 p-2">
              <div className="flex items-center gap-1"><NameInput value={v.name} label={`Name of ${v.name}`} onSave={n => patch(v, { name: n })} className="font-medium" /><CopyTag tag={`custom_values.${v.key}`} /><Button variant="ghost" size="icon-xs" aria-label={`Delete ${v.name}`} title="Delete" className="shrink-0 text-muted-foreground" onClick={() => remove(v)}><Trash2 /></Button></div>
              <FieldInput id={`value-${v.id}`} kind="longtext" value={v.value} onChange={value => patch(v, { value: value ?? '' })} placeholder="What it says in messages" className="min-h-9" />
            </li>
          ))}
        </ul>
      ) : <EmptyState icon={Braces} title="No custom values yet" description="Write something once, like your booking link, and use it in every message. Change it here and it changes everywhere." />}
      {sources.length > 0 && (
        <section aria-labelledby="from-knowledge" className="space-y-2 pt-4">
          <h3 id="from-knowledge" className="font-medium">From Company knowledge</h3>
          <p className="text-[13px] text-pretty text-muted-foreground">Every note, link, file and repository under <Link to="/settings/knowledge" className="font-medium text-foreground underline-offset-4 hover:underline">Company knowledge</Link> gets one by itself. Put it in the prompt of an AI step in an automation, and AI goes by exactly that.</p>
          <ul className="divide-y rounded-lg border">{sources.map(s => <li key={s.path} className="flex items-center gap-2 px-3 py-1.5"><span className="min-w-0 flex-1 truncate" title={s.label}>{s.label}</span><CopyTag tag={s.path} /></li>)}</ul>
        </section>
      )}
    </div>
  )
}
