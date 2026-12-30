import { useMutation } from '@tanstack/react-query'
import { ArrowUpRight, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { StartCard } from '@/components/app/start-card'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { makeForm, useForms, useFormTemplates } from '@/features/forms/data'
import { kindOf } from '@/features/forms/new-form'
import { showError } from '@/lib/api'

const NEW = 'new'
export function FormChoice({ value, onPick }: { value: string; onPick: (id: string) => void }) {
  const { data: forms } = useForms(), [making, setMaking] = useState(false), there = forms?.some(f => f.id === value)
  if (!forms) return <Skeleton className="h-8" />
  return (
    <>
      {forms.length > 0 && (
        <Select value={there ? value : ''} onValueChange={v => { if (v === NEW) setMaking(true); else onPick(v) }}>
          <SelectTrigger size="sm" aria-label="Which form" className="w-full"><SelectValue placeholder="Choose a form" /></SelectTrigger>
          <SelectContent position="popper">{forms.map(f => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}<SelectSeparator /><SelectItem value={NEW}><Plus />Make a new form</SelectItem></SelectContent>
        </Select>
      )}
      {!forms.length ? <Button variant="outline" size="sm" onClick={() => setMaking(true)}><Plus />Make a form</Button> : there && <Button asChild variant="outline" size="sm"><Link to={`/forms/${value}`}>Edit this form<ArrowUpRight /></Link></Button>}
      <NewForm open={making} onOpenChange={setMaking} onMade={onPick} />
    </>
  )
}
function NewForm({ open, onOpenChange, onMade }: { open: boolean; onOpenChange: (open: boolean) => void; onMade: (id: string) => void }) {
  const { data: templates } = useFormTemplates(), make = useMutation({ mutationFn: makeForm, onError: showError, onSuccess: form => { onMade(form.id); onOpenChange(false); toast.success(`"${form.name}" is ready`, { description: 'Change its questions with "Edit this form".' }) } })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl" onMouseDown={e => e.stopPropagation()}>
        <DialogHeader><DialogTitle>Make a new form</DialogTitle><DialogDescription>Pick one to start with. You can change every question later.</DialogDescription></DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2">{templates ? templates.map(t => <StartCard key={t.key} icon={kindOf(t.kind).icon} name={t.name} description={t.description} disabled={make.isPending} onClick={() => make.mutate({ kind: t.kind, template: t.key })} />) : [0, 1, 2, 3].map(i => <Skeleton key={i} className="h-17 rounded-lg" />)}</div>
      </DialogContent>
    </Dialog>
  )
}
