import { ClipboardList, Copy, Ellipsis, ExternalLink, Plus, Search, Trash2 } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { FormRow } from '@shared/forms'
import { EmptyState, Page } from '@/components/app/page'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyLink } from '@/features/calendar/booking-links'
import { copyForm, deleteForm, useForms } from '@/features/forms/data'
import { kindOf, NewForm, NewFormDialog } from '@/features/forms/new-form'
import { FormBadge } from '@/features/forms/parts'
import { useMay } from '@/features/records/assign'
import { useNow } from '@/hooks/use-now'
import { useSearchParams } from '@/hooks/use-search-params'
import { showError } from '@/lib/api'
import { ago, plural } from '@/lib/format'
import { useActiveProject } from '@/lib/queries'
import { cn } from '@/lib/utils'

const COLUMNS = 'grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-4 px-4 @2xl:grid-cols-[2rem_minmax(0,1fr)_8rem_7rem_4.5rem] @4xl:grid-cols-[2rem_minmax(0,1fr)_minmax(0,14rem)_9rem_7rem_4.5rem]'

export default function FormsPage() {
  useNow()
  const { data: forms, error, refetch } = useForms(), [params, setParams] = useSearchParams(), may = useMay()('setup')
  const set = (patch: Record<string, string | null>) => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true })
  const q = params.get('q') ?? '', needle = q.trim().toLowerCase(), shown = forms?.filter(f => `${f.name} ${kindOf(f.kind).name} ${f.sites.map(s => s.name).join(' ')}`.toLowerCase().includes(needle)), some = !!forms?.length
  return (
    <Page title="Forms" count={forms?.length || undefined} actions={may && (some || (!forms && !error)) && <Button size="sm" onClick={() => set({ new: '1' })}><Plus />New form</Button>} toolbar={(some || (!forms && !error)) && <SearchInput placeholder="Search forms" value={q} onChange={q => set({ q })} />}>
      <div className="@container">
        {error && !forms ? <EmptyState icon={ClipboardList} title="Forms did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
          : !forms ? <Skeleton className="h-60 rounded-xl" />
          : !some ? (may ? (
            <div className="flex justify-center">
              <div className="w-full max-w-3xl">
                <div className="mb-6 text-center"><h2 className="text-lg font-semibold tracking-tight text-balance">Ask people something, and have it in your CRM</h2><p className="mt-1 text-pretty text-muted-foreground">Whoever fills in a form becomes a contact, with everything they said. Put it on your website or send the link.</p></div>
                <NewForm />
              </div>
            </div>
          ) : <EmptyState icon={ClipboardList} title="No forms yet" description="Forms your team makes show up here, with everything people answered." />)
          : !shown!.length ? <EmptyState icon={Search} title={`Nothing matches "${q}"`}><Button variant="outline" onClick={() => set({ q: null })}>Clear search</Button></EmptyState>
          : (
            <>
              <div aria-hidden className={cn(COLUMNS, 'pb-2 text-xs text-muted-foreground @max-2xl:hidden')}><span className="col-span-2">Name</span><span className="@max-4xl:hidden">Where it is</span><span>Answers</span><span>Status</span><span /></div>
              <ul className="divide-y overflow-hidden rounded-xl border">{shown!.map(f => <Row key={f.id} form={f} may={may} />)}</ul>
            </>
          )}
      </div>
      <NewFormDialog open={params.get('new') === '1' && may} onClose={() => set({ new: null })} />
    </Page>
  )
}

function Row({ form: f, may }: { form: FormRow; may: boolean }) {
  const { chosen } = useActiveProject(), navigate = useNavigate(), { icon: Icon, name: kind } = kindOf(f.kind), answers = f.answers ? plural(f.answers, 'answer') : chosen ? 'No answers' : 'No answers yet', where = f.sites.map(s => s.name).join(', ')
  const duplicate = () => copyForm(f.id).then(made => toast.success(`Made "${made.name}"`, { action: { label: 'Open', onClick: () => void navigate(`/forms/${made.id}`) } }), showError)
  return (
    <li className={cn(COLUMNS, 'relative py-2.5 hover:bg-muted/40')}>
      <span className="grid size-8 place-items-center rounded-lg bg-muted"><Icon className="size-4 text-foreground/80" /></span>
      <div className="min-w-0">
        <Link to={`/forms/${f.id}${may ? '' : '?view=answers'}`} className="block truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{f.name}</Link>
        <p className="truncate text-[13px] text-muted-foreground"><span className="@max-2xl:hidden">{kind}</span><span className="@2xl:hidden">{answers}{f.lastAt ? `, last ${ago(f.lastAt)}` : ''}</span>{where && <span className="@4xl:hidden"> · On {where}</span>}</p>
      </div>
      <span title={where} className="truncate text-[13px] text-muted-foreground @max-4xl:hidden">{where || (f.live ? 'Only its link' : '')}</span>
      <Link to={`/forms/${f.id}?view=answers`} className="relative min-w-0 rounded text-[13px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring @max-2xl:hidden"><span className={cn('block truncate tabular-nums', !f.answers && 'text-muted-foreground')}>{answers}</span>{f.lastAt && <span className="block truncate text-xs text-muted-foreground">Last {ago(f.lastAt)}</span>}</Link>
      <span className="@max-2xl:hidden"><FormBadge form={f} /></span>
      <div className="relative z-10 flex items-center justify-end">
        <span className="mr-2 @2xl:hidden"><FormBadge form={f} short /></span>
        {f.url && <span className="@max-2xl:hidden"><CopyLink url={f.url} size="icon-xs" /></span>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`More for ${f.name}`} className="text-muted-foreground [&_svg]:size-4!"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {f.url && <DropdownMenuItem asChild><a href={f.url} target="_blank" rel="noreferrer"><ExternalLink />Open the form</a></DropdownMenuItem>}
            {may && <><DropdownMenuItem onSelect={() => void duplicate()}><Copy />Duplicate</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={() => void deleteForm(f)}><Trash2 />Delete</DropdownMenuItem></>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  )
}
