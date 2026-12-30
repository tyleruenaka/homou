import { Plus, X } from 'lucide-react'
import type { FormField, FormRule, RuleOp } from '@shared/forms'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { nameOf, needsValue, OPS, opsFor, valuesOf } from './content'

type When = FormRule['when'][number]
const fresh = (f: FormField): When => { const op = opsFor(f.type)[0]; return { field: f.id, op, value: needsValue(op) ? valuesOf(f)?.[0]?.value ?? (f.max ? String(Math.ceil(((f.min ?? 0) + f.max) / 2)) : '') : '' } }

export function RuleEditor({ rule, fields, onChange, add = 'Add a condition' }: { rule: FormRule | null | undefined; fields: FormField[]; onChange: (rule: FormRule | null) => void; add?: string }) {
  const when = rule?.when ?? [], match = rule?.match ?? 'all', set = (next: When[]) => onChange(next.length ? { match, when: next } : null)
  const setAt = (i: number, patch: Partial<When>) => set(when.map((w, n) => (n === i ? { ...w, ...patch } : w)))
  if (!fields.length && !when.length) return <p className="text-[13px] text-pretty text-muted-foreground">There is no question before this one that it could depend on.</p>
  return (
    <div className="space-y-2">
      {when.map((w, i) => {
        const field = fields.find(f => f.id === w.field), ops = field ? opsFor(field.type) : [w.op], values = field && valuesOf(field)
        return (
          <div key={i} className="space-y-1.5 rounded-lg border bg-muted/30 p-2">
            <div className="flex items-center gap-1.5">
              {i === 0 ? <span className="w-12 shrink-0 text-xs text-muted-foreground">Only if</span> : <Select value={match} onValueChange={m => onChange({ match: m as FormRule['match'], when })}><SelectTrigger size="sm" aria-label="And or or" className="h-7 w-16 shrink-0 px-2 text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">and</SelectItem><SelectItem value="any">or</SelectItem></SelectContent></Select>}
              <Select value={field?.id ?? ''} onValueChange={id => { const f = fields.find(x => x.id === id); if (f) setAt(i, fresh(f)) }}><SelectTrigger size="sm" aria-label="Question" className="min-w-0 flex-1"><SelectValue placeholder="Pick a question" /></SelectTrigger><SelectContent className="max-w-80">{fields.map(f => <SelectItem key={f.id} value={f.id}>{nameOf(f)}</SelectItem>)}</SelectContent></Select>
              <Button variant="ghost" size="icon-xs" aria-label="Remove condition" onClick={() => set(when.filter((_, n) => n !== i))}><X /></Button>
            </div>
            {field && (
              <div className="flex flex-wrap gap-1.5">
                <Select value={w.op} onValueChange={op => setAt(i, { op: op as RuleOp, value: needsValue(op as RuleOp) ? w.value || (values?.[0]?.value ?? '') : '' })}><SelectTrigger size="sm" aria-label="How" className="min-w-28 flex-1"><SelectValue /></SelectTrigger><SelectContent>{ops.map(op => <SelectItem key={op} value={op}>{OPS[op]}</SelectItem>)}</SelectContent></Select>
                {needsValue(w.op) && (values ? <Select value={w.value} onValueChange={value => setAt(i, { value })}><SelectTrigger size="sm" aria-label="Answer" className="min-w-28 flex-1"><SelectValue placeholder="Pick an answer" /></SelectTrigger><SelectContent className="max-w-80">{values.map(v => <SelectItem key={v.value} value={v.value}>{v.label}</SelectItem>)}</SelectContent></Select>
                  : <Input aria-label="Answer" className="h-8 min-w-28 flex-1" type={['number', 'rating', 'scale'].includes(field.type) ? 'number' : 'text'} placeholder="Answer" value={w.value} onChange={e => setAt(i, { value: e.target.value })} />)}
              </div>
            )}
          </div>
        )
      })}
      {fields.length > 0 && <Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => set([...when, fresh(fields.at(-1)!)])}><Plus />{when.length ? 'Add another' : add}</Button>}
    </div>
  )
}
