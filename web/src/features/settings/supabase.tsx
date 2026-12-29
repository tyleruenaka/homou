import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, CircleAlert, Copy, ExternalLink, Plus, Table2 } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { TOKEN_RIGHTS, type FoundCrm, type Keep, type Project, type ProjectList, type ProjectLook, type SupabaseStatus } from '@shared/sync'
import { FIRST_ID } from '@shared/team'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useOnline } from '@/features/needs/sleep'
import { Stored } from '@/features/needs/stored'
import { Together, useSeveral } from '@/features/workspaces/together'
import { ApiError, api } from '@/lib/api'
import { ago, dateTime, fileSize, plural } from '@/lib/format'
import { at, BASE } from '@/lib/place'
import { useMe, useTeam } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { STATUS, useRunHere, useSupabase } from './supabase-work'

const CARD = '/settings/connections#supabase'
const NEW_PROJECT = 'https://supabase.com/dashboard/new/_'
const textLink = 'font-medium text-foreground underline-offset-4 hover:underline'
const REGIONS: Record<string, string> = {
  'us-east-1': 'US East', 'us-east-2': 'US East', 'us-west-1': 'US West', 'us-west-2': 'US West', 'ca-central-1': 'Canada', 'sa-east-1': 'Brazil', 'eu-west-1': 'Ireland', 'eu-west-2': 'London', 'eu-west-3': 'Paris', 'eu-north-1': 'Stockholm',
  'eu-central-1': 'Frankfurt', 'eu-central-2': 'Zurich', 'ap-south-1': 'Mumbai', 'ap-southeast-1': 'Singapore', 'ap-southeast-2': 'Sydney', 'ap-northeast-1': 'Tokyo', 'ap-northeast-2': 'Seoul', 'ap-east-1': 'Hong Kong',
}

export function SupabaseSettings() {
  const { data, error, refetch } = useSupabase(true), team = useTeam().length > 1
  if (error && !data) return <div className="flex items-center gap-3"><p className="flex-1 text-muted-foreground">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div>
  if (!data) return <Skeleton className="h-40" />
  if (data.project) return <Connected status={data} />
  if (BASE) return <div className="space-y-5">{data.problem && <p role="alert" className="flex items-start gap-2 text-pretty"><CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />{data.problem.message}</p>}{data.work.state === 'off' && <Work status={data} />}<Together to={CARD} says={first => (data.problem ? `Supabase is connected in ${first}.` : `All workspaces share one Supabase. Connect it in ${first}, and this workspace follows by itself.`)} /></div>
  return <div className="space-y-5">{data.work.state === 'off' && <Work status={data} />}<Stored className="text-sm" />{team && <p className="text-[13px] text-muted-foreground">Only for your own computers. Teammates sign in instead.</p>}<Setup tokenUrl={data.tokenUrl} /></div>
}

// ---- Connecting ----

const Problem = ({ children, action }: { children: ReactNode; action?: ReactNode }) => <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]"><p className="flex min-w-0 flex-1 items-start gap-1.5 text-pretty text-destructive"><CircleAlert className="mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 break-words">{children}</span></p>{action}</div>
const Rights = ({ children }: { children: ReactNode }) => <b className="font-medium text-foreground">{children}</b>
/** To tick off while they are set on the page where the token is made. Nothing remembers the ticks. */
const Permissions = () => (
  <ul aria-label="Permissions" className="max-w-lg divide-y rounded-lg border">
    {TOKEN_RIGHTS.map(([name, how]) => <li key={name}><label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-[13px] hover:bg-muted/50"><Checkbox /><span className="min-w-0 flex-1 font-medium">{name}<span className="sr-only">: </span></span><span className="text-muted-foreground">{how}</span></label></li>)}
  </ul>
)

function Setup({ tokenUrl }: { tokenUrl: string }) {
  const [token, setToken] = useState(''), [list, setList] = useState<ProjectList | null>(null), [ref, setRef] = useState<string | null>(null), [making, setMaking] = useState(false)
  const projects = useMutation({ mutationFn: (t: string) => api.post<ProjectList>('/supabase/projects', { token: t }), onError: () => {}, onSuccess: list => { setList(list); const ready = list.projects.filter(p => p.state === 'ready'); setRef(r => r ?? (ready.length === 1 ? ready[0].ref : null)); if (!list.projects.length && list.organizations) setMaking(true) } })
  const project = list?.projects.find(p => p.ref === ref && p.state === 'ready')
  // A project that was just made takes a minute or two.
  const starting = !!list?.projects.some(p => p.state === 'starting'), { mutate: load } = projects
  useEffect(() => { if (!starting) return; const t = setInterval(() => load(token), 5_000); return () => clearInterval(t) }, [starting, load, token])
  return (
    <ol className="space-y-5">
      <Step n={1} title="Make a project" done={!!list}>
        {!list && <>
          <p className="text-pretty text-muted-foreground">Any name will do, and the free plan is enough. Where it asks for a database password, choose <Rights>Generate a password</Rights>. You will not need it. Have a project already? Go on with step 2.</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><Button asChild variant="outline" size="sm"><a href={NEW_PROJECT} target="_blank" rel="noreferrer">Make a project<ExternalLink /></a></Button><p className="text-[13px] text-muted-foreground">No account yet? <a href="https://supabase.com/dashboard/sign-up" target="_blank" rel="noreferrer" className={textLink}>Make a free one</a> with your email. GitHub is not needed.</p></div>
        </>}
      </Step>
      <Step n={2} title="Get a token for that project" done={!!list}>
        {!list && <>
          <p className="text-pretty text-muted-foreground">Choose <Rights>Generate new token</Rights>, pick only that project, and allow these six. Leave the rest as it is.</p>
          <Permissions />
          <Button asChild variant="outline" size="sm"><a href={tokenUrl} target="_blank" rel="noreferrer">Get a token<ExternalLink /></a></Button>
        </>}
      </Step>
      <Step n={3} title="Paste it here" done={!!list}>
        {list ? <p className="text-muted-foreground">Accepted. It is forgotten once you are connected. <button type="button" className={cn(textLink, 'rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50')} onClick={() => { projects.reset(); setList(null); setToken(''); setRef(null); setMaking(false) }}>Use another one</button></p>
          : <TokenField value={token} onChange={t => { setToken(t); if (projects.isError) projects.reset() }} onSubmit={() => projects.mutate(token)} busy={projects.isPending} error={projects.error?.message} action="Show my projects" hint="It is only used to set things up, and never saved." />}
      </Step>
      {list && (
        <Step n={4} title="Pick a project">
          {list.projects.length > 0 && <Projects list={list.projects} value={making ? null : ref} onChange={r => { setRef(r); setMaking(false) }} />}
          {making ? <NewProject token={token} organizations={list.organizations ?? []} onCancel={list.projects.length ? () => setMaking(false) : undefined} onMade={p => { setMaking(false); setRef(p.ref); load(token) }} />
            : list.organizations ? <Button type="button" variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => setMaking(true)}><Plus />New project</Button>
            : <p className="text-[13px] text-pretty text-muted-foreground">{list.projects.length ? 'Not the one you want? A token only shows the projects it was made for.' : <>This token does not reach a project. <a href={NEW_PROJECT} target="_blank" rel="noreferrer" className={textLink}>Make one</a>, then a token for it.</>}</p>}
        </Step>
      )}
      {project && !making && <Create key={project.ref} token={token} project={project} />}
    </ol>
  )
}
function Step({ n, title, done, children }: { n: number; title: ReactNode; done?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium tabular-nums">{done ? <Check className="size-3 text-success" /> : n}</span>
      <div className="min-w-0 flex-1 space-y-2"><h4 className="leading-5 font-medium">{title}</h4>{children}</div>
    </li>
  )
}
function TokenField({ value, onChange, onSubmit, busy, error, action, hint }: { value: string; onChange: (v: string) => void; onSubmit: () => void; busy: boolean; error?: string; action: string; hint: string }) {
  const id = useId()
  return (
    <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (value.trim() && !busy) onSubmit() }}>
      <p className="text-pretty text-muted-foreground">{hint}</p>
      <div className="flex max-w-lg flex-wrap gap-2">
        <Input id={id} type="password" autoComplete="off" spellCheck={false} data-1p-ignore className="min-w-40 flex-1" placeholder="sbp_..." aria-label="Access token" value={value} disabled={busy} aria-invalid={!!error} aria-describedby={`${id}-said`} onChange={e => onChange(e.target.value)} />
        <Button type="submit" variant={value.trim() ? 'default' : 'outline'} disabled={!value.trim() || busy}>{busy && <Spinner />}{action}</Button>
      </div>
      <div id={`${id}-said`} aria-live="polite">{error && <Problem>{error}</Problem>}</div>
    </form>
  )
}
const SAYS: Record<Project['state'], string> = { ready: '', paused: 'Paused', starting: 'Starting, takes a minute or two', broken: 'Has a problem' }
function Projects({ list, value, onChange }: { list: Project[]; value: string | null; onChange: (ref: string) => void }) {
  return (
    <RadioGroup value={value ?? ''} onValueChange={onChange} aria-label="Project" className="max-h-72 gap-0 divide-y overflow-y-auto rounded-lg border">
      {list.map(p => (
        <label key={p.ref} className={cn('flex items-center gap-3 px-3 py-2.5 has-[:focus-visible]:bg-muted/50', p.state === 'ready' ? 'cursor-pointer hover:bg-muted/50' : 'text-muted-foreground')}>
          {p.state === 'starting' ? <Spinner className="size-4 shrink-0" /> : <RadioGroupItem value={p.ref} disabled={p.state !== 'ready'} />}
          <span className="min-w-0 flex-1"><span className="block truncate font-medium" title={p.name}>{p.name}</span><span className="block truncate text-[13px] text-muted-foreground">{[p.organization, REGIONS[p.region] ?? p.region, SAYS[p.state]].filter(Boolean).join(' · ')}</span></span>
          {(p.state === 'paused' || p.state === 'broken') && <Button asChild variant="outline" size="xs"><a href={`https://supabase.com/dashboard/project/${p.ref}`} target="_blank" rel="noreferrer">{p.state === 'paused' ? 'Resume it' : 'Open it'}<ExternalLink /></a></Button>}
        </label>
      ))}
    </RadioGroup>
  )
}
/** Where most people with this clock would want their data. */
const nearby = () => { const zone = Intl.DateTimeFormat().resolvedOptions().timeZone; return /^(Europe|Africa|Atlantic)/.test(zone) ? 'emea' : /^(Asia|Australia|Pacific|Indian)/.test(zone) ? 'apac' : 'americas' }
function NewProject({ token, organizations, onCancel, onMade }: { token: string; organizations: { slug: string; name: string }[]; onCancel?: () => void; onMade: (p: Project) => void }) {
  const [name, setName] = useState('Homou'), [organization, setOrganization] = useState(organizations[0]?.slug ?? ''), [region, setRegion] = useState(nearby)
  const make = useMutation({ mutationFn: () => api.post<Project>('/supabase/projects/new', { token, name, organization, region }), onError: () => {}, onSuccess: onMade })
  if (!organizations.length) return <p className="text-[13px] text-pretty text-muted-foreground">You have no organization in Supabase yet. <a href={NEW_PROJECT} target="_blank" rel="noreferrer" className={textLink}>Make one there</a>, then paste the token again.</p>
  return (
    <form className="space-y-4 rounded-lg bg-muted/50 p-4" onSubmit={e => { e.preventDefault(); if (name.trim() && !make.isPending) make.mutate() }}>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1.5 text-[13px]"><span className="font-medium">Name</span><Input value={name} maxLength={100} className="bg-background" onChange={e => setName(e.target.value)} /></label>
        <Pick label="Organization" value={organization} onChange={setOrganization} options={organizations.map(o => [o.slug, o.name])} />
        <Pick label="Where" value={region} onChange={v => setRegion(v as typeof region)} options={[['americas', 'Americas'], ['emea', 'Europe'], ['apac', 'Asia and Pacific']]} />
      </div>
      <p className="text-[13px] text-pretty text-muted-foreground"><b className="font-medium text-foreground">What it costs:</b> on the free plan you may have two projects at no charge. In a paid organization, Supabase bills every extra project each month.</p>
      {make.isError && <Problem>{make.error.message}</Problem>}
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!name.trim() || make.isPending}>{make.isPending && <Spinner />}Make the project</Button>{onCancel && <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>}</div>
    </form>
  )
}
function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="space-y-1.5 text-[13px]">
      <span className="font-medium">{label}</span>
      <Select value={value} onValueChange={onChange}><SelectTrigger className="w-full bg-background" aria-label={label}><SelectValue /></SelectTrigger><SelectContent>{options.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}</SelectContent></Select>
    </div>
  )
}

function Create({ token, project }: { token: string; project: Project }) {
  const qc = useQueryClient()
  const look = useQuery({ queryKey: ['supabase', 'look', project.ref], queryFn: () => api.post<ProjectLook>('/supabase/look', { token, ref: project.ref }), gcTime: 0, retry: false })
  const connect = useMutation({
    mutationFn: (choice: { keep?: Keep; confirm?: string }) => api.post<SupabaseStatus>('/supabase/connect', { token, ref: project.ref, ...choice }), onError: err => { if (err instanceof ApiError && err.code === 'has_crm') void look.refetch() },
    onSuccess: s => { qc.setQueryData(STATUS, s); toast.success(`Connected to ${project.name}`, { id: 'connected' }) },
  })
  if (look.isPending) return <Step n={5} title="Create the tables"><p className="flex items-center gap-2 text-muted-foreground"><Spinner className="size-3.5" />Looking at the project</p></Step>
  if (look.error) return <Step n={5} title="Create the tables"><Problem action={<Button size="xs" variant="outline" onClick={() => void look.refetch()}>Try again</Button>}>{look.error.message}</Problem></Step>
  const { tables, found } = look.data
  if (found) return <Step n={5} title="Choose which data to keep"><Choose found={found} busy={connect.isPending} error={connect.error?.message} onPick={(keep, confirm) => connect.mutate({ keep, confirm })} /></Step>
  return (
    <Step n={5} title="Create the tables">
      <p className="text-pretty text-muted-foreground">This makes {plural(tables.length, 'table')} in a part of their own called <b className="font-medium text-foreground">crm</b>, and a private place for files. Nothing else in the project is read or changed, and only this CRM gets in. Then everything you have here goes there, and every change from now on.</p>
      <Collapsible>
        <CollapsibleTrigger className="group -mx-1 flex items-center gap-1 rounded-md px-1 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"><ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />See what is made</CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 pt-2">
          <p className="rounded-md bg-muted/50 p-3 font-mono text-xs leading-5 break-words text-muted-foreground">{tables.join(', ')}</p>
          <a href={at('/api/supabase/sql')} target="_blank" rel="noreferrer" className={cn(textLink, 'text-[13px]')}>Show the SQL</a>
        </CollapsibleContent>
      </Collapsible>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={connect.isPending} onClick={() => connect.mutate({})}>{connect.isPending ? <Spinner /> : <Table2 />}{connect.isPending ? 'Creating tables' : 'Create tables'}</Button>
        {connect.isPending && <p role="status" className="text-[13px] text-muted-foreground">This takes up to a minute.</p>}
      </div>
      {connect.isError && <Problem>{connect.error.message}</Problem>}
    </Step>
  )
}

/** Both sides have data, and only one can stay. */
function Choose({ found, busy, error, onPick }: { found: FoundCrm; busy: boolean; error?: string; onPick: (keep: Keep, confirm?: string) => void }) {
  const [keep, setKeep] = useState<Keep>('theirs'), [typed, setTyped] = useState(''), several = useSeveral() && !BASE
  const where = found.computers[0], sure = keep === 'theirs' || typed.trim().toLowerCase() === 'replace'
  return (
    <form className="space-y-3" onSubmit={e => { e.preventDefault(); if (sure && !busy) onPick(keep, keep === 'mine' ? typed : undefined) }}>
      <p className="text-pretty text-muted-foreground">There is a CRM in this project already, with {plural(found.people, 'person', 'people')}{found.workspaces && ` in ${found.workspaces} workspaces`}{where && <>, last used {ago(where.seenAt)} on {where.name}</>}.</p>
      <RadioGroup value={keep} onValueChange={v => setKeep(v as Keep)} className="gap-0 divide-y rounded-lg border">
        <Way value="theirs" title="Use it here">Everything in it comes to this computer. What is here now is saved as a backup first, then replaced.</Way>
        <Way value="mine" title="Put this computer's data there instead">The CRM in this project is deleted for good, and what is on this computer takes its place.</Way>
      </RadioGroup>
      {(several || found.workspaces) && <p className="text-[13px] text-pretty text-muted-foreground">Your answer goes for all workspaces.{keep === 'theirs' ? several && ' One that is only on this computer stays, and goes there too.' : found.workspaces && ' One that is only in this project is deleted as well.'}</p>}
      {keep === 'mine' && <label className="block max-w-xs space-y-1.5 text-[13px]"><span>Type <b className="font-medium">replace</b> to confirm</span><Input value={typed} autoComplete="off" autoFocus onChange={e => setTyped(e.target.value)} /></label>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant={keep === 'mine' ? 'destructive' : 'default'} disabled={!sure || busy}>{busy && <Spinner />}{keep === 'mine' ? 'Replace it' : 'Use it here'}</Button>
        {busy && <p role="status" className="text-[13px] text-muted-foreground">This takes up to a minute.</p>}
      </div>
      {error && <Problem>{error}</Problem>}
    </form>
  )
}
const Way = ({ value, title, children }: { value: Keep; title: string; children: ReactNode }) => <label className="flex cursor-pointer gap-3 p-3 hover:bg-muted/50"><RadioGroupItem value={value} className="mt-0.5" /><span><span className="block font-medium">{title}</span><span className="block text-[13px] text-pretty text-muted-foreground">{children}</span></span></label>

// ---- Once connected ----

function Connected({ status: s }: { status: SupabaseStatus }) {
  const qc = useQueryClient(), project = s.project!, me = useMe()
  const [pasting, setPasting] = useState(false)
  const sync = useMutation({ mutationFn: () => api.post<SupabaseStatus>('/supabase/sync'), onSuccess: x => { qc.setQueryData(STATUS, x) } })
  const { problem, progress, files, update } = s
  const busy = s.phase !== 'live' && problem?.fix !== 'other' && progress
  return (
    <div className="space-y-5">
      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-destructive/10 px-3 py-2.5">
          <CircleAlert className="size-4 shrink-0 text-destructive" /><p className="min-w-48 flex-1 text-pretty">{problem.message}</p>
          {problem.fix === 'open' && <Button asChild size="sm" variant="outline"><a href={problem.url} target="_blank" rel="noreferrer">Open Supabase<ExternalLink /></a></Button>}
          {problem.command && <Command>{problem.command}</Command>}
          {problem.fix === 'token' && !pasting && <Button size="sm" variant="outline" onClick={() => setPasting(true)}>Paste a new token</Button>}
        </div>
      )}
      {problem?.fix === 'token' && pasting && <Renew tokenUrl={s.tokenUrl} onDone={() => setPasting(false)} />}
      {problem?.fix === 'choose' && <ChooseAgain />}
      {BASE && <Together to={CARD} says={first => `All workspaces share one Supabase. It is connected in ${first}.`} />}

      {(!BASE || me?.id === FIRST_ID) && <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5">
        <div className="min-w-52 flex-1"><p className="truncate font-medium" title={project.name}>{project.name}</p><p className="text-[13px] text-pretty text-muted-foreground">{project.organization && `${project.organization}. `}To see your tables in the Table Editor there, choose <Rights>{project.schema}</Rights> instead of public.</p></div>
        <Button asChild variant="outline" size="sm"><a href={project.tablesUrl} target="_blank" rel="noreferrer">Open the tables<ExternalLink /></a></Button>
      </div>}

      {update ? (
        <div role="status" className="space-y-2">
          <div className="flex items-baseline justify-between gap-3"><p className="flex min-w-0 items-start gap-2">{update.share === null && <Spinner className="mt-0.5 size-3.5 shrink-0" />}<span className="min-w-0 break-words">{update.text}</span></p>{update.share !== null && <p className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{Math.round(update.share * 100)}%</p>}</div>
          {update.share !== null && <Progress className="h-1.5" value={update.share * 100} aria-label={update.text} />}
          <p className="text-[13px] text-pretty text-muted-foreground">The CRM was updated, and the data in Supabase follows. You can go on working. If the CRM closes, it carries on at the next start.</p>
        </div>
      ) : busy ? (
        <div role="status" className="space-y-2">
          <div className="flex items-baseline justify-between gap-3"><p>{s.phase === 'down' ? 'Bringing everything here' : 'Sending everything to Supabase'}</p><p className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{progress.done.toLocaleString()} of {progress.total.toLocaleString()}</p></div>
          <Progress className="h-1.5" value={progress.total ? Math.min(100, (progress.done / progress.total) * 100) : 0} aria-label={s.phase === 'down' ? 'Bringing everything here' : 'Sending everything to Supabase'} />
          <p className="text-[13px] text-pretty text-muted-foreground">{s.offline ? 'You are offline. It goes on by itself once you are back.' : s.phase === 'down' ? 'What is on this computer stays until all of it has arrived. Then it is saved as a backup and replaced.' : 'You can go on working. If the CRM closes, it carries on where it was.'}</p>
        </div>
      ) : !problem && (
        <p role="status" className="flex items-start gap-2 text-pretty"><span className={cn('mt-1.5 size-2 shrink-0 rounded-full', s.offline ? 'bg-muted-foreground/40' : s.waiting ? 'bg-warning' : 'bg-success')} />
          <span>{s.offline ? `Supabase cannot be reached right now. ${s.waiting ? `${plural(s.waiting, 'change')} ${s.waiting === 1 ? 'waits' : 'wait'} and ${s.waiting === 1 ? 'goes' : 'go'} up once you are online.` : 'You can go on working.'}` : s.waiting ? `Sending ${plural(s.waiting, 'change')}` : 'Up to date. Everything here is in Supabase too, and what is changed there shows up here.'}</span></p>
      )}

      {problem?.fix !== 'choose' && !((problem?.fix === 'update' || problem?.fix === null || update) && s.work.state !== 'here') && <Work status={s} />}

      {files.waiting > 0 && s.phase !== 'down' && <p className="text-[13px] text-muted-foreground">{plural(files.waiting, 'file')} still on the way.</p>}
      {files.tooBig.length > 0 && <More title={`${plural(files.tooBig.length, 'file')} too big for your Supabase plan`} note="The free plan takes files up to 50 MB. These stay on the computer they were added on.">{files.tooBig.map((f, i) => <Line key={i} left={f.name} right={fileSize(f.size)} />)}</More>}
      {s.refused.length > 0 && <More title={`${plural(s.refused.length, 'record')} Supabase did not take`} note="They are safe on this computer. The CRM tries again every hour, and when you change them.">{s.refused.map((r, i) => <Line key={i} left={r.name || r.table} mid={r.name ? r.table : ''} right={r.error} />)}</More>}
      {s.conflicts.length > 0 && <More title={`${plural(s.conflicts.length, 'change')} ${s.conflicts.length === 1 ? 'was' : 'were'} made in two places`} note={<>The later one was kept. The others are in the table <a href={project.tablesUrl} target="_blank" rel="noreferrer" className={textLink}>sync_conflicts</a> for 30 days.</>}>{s.conflicts.map(c => <Line key={c.id} left={c.link ? <Link to={c.link} className="hover:underline">{c.name || c.kind}</Link> : c.name || c.kind} mid={c.why === 'same' ? `${c.kind}, made twice and now one` : c.why === 'parent' ? `${c.kind}, went with what it belonged to` : c.kind} right={dateTime(c.at)} />)}</More>}

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <p className="w-full text-[13px] text-muted-foreground sm:mr-auto sm:w-auto">{s.lastSyncAt ? `Last synced ${ago(s.lastSyncAt)}` : 'Not synced yet'}</p>
        <Button variant="outline" size="sm" disabled={sync.isPending || !!busy || problem?.fix === 'choose'} onClick={() => sync.mutate()}>{sync.isPending && <Spinner />}Sync now</Button>
        {!BASE && <Disconnect status={s} />}
      </div>
    </div>
  )
}
/** One line for the terminal, ready to be pasted there. */
function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false)
  return <span className="flex items-center gap-2"><code className="rounded-md bg-background px-2 py-1 font-mono text-xs">{children}</code><Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(children).then(() => setCopied(true))}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy'}</Button></span>
}
/** Which computer sends and runs the automations. By itself there is only this one, and nothing to say. */
function Work({ status: s }: { status: SupabaseStatus }) {
  const run = useRunHere(), online = useOnline(), { state, computer, seenAt } = s.work, other = computer ?? 'Another computer'
  if (state === 'here') return <p className="text-[13px] text-pretty text-muted-foreground">Messages go out and automations run {online ? 'in your online CRM' : 'on this computer'}. {s.work.alone ? `Connect ${online ? 'a computer' : 'another one'} to the same project, and it can look and edit too.` : 'What you send on another one goes out from here.'}</p>
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/60 px-3 py-2.5">
      <p className="min-w-48 flex-1 text-pretty">
        {state === 'moving' ? `Waiting for ${other} to finish. This takes a few seconds, or up to three minutes when it does not answer, so that nothing goes out twice.`
          : state === 'elsewhere' ? `${other} does the sending and runs the automations. You can do everything here, and what you send goes out from there.`
          : state === 'off' ? 'This copy was disconnected while another computer goes on with the same data, so it sends nothing and runs no automations.'
          : `Nothing is sent and no automation runs right now. ${other} does that, and was last heard from ${seenAt ? ago(seenAt) : 'a while ago'}.`}
      </p>
      {state === 'moving' ? <Button variant="outline" size="sm" onClick={run.cancel}><Spinner />Cancel</Button> : <Button variant="outline" size="sm" disabled={run.busy} onClick={() => void run.ask(s)}>Run it on this computer</Button>}
    </div>
  )
}
function Renew({ tokenUrl, onDone }: { tokenUrl: string; onDone: () => void }) {
  const qc = useQueryClient(), [token, setToken] = useState('')
  const renew = useMutation({ mutationFn: () => api.post<SupabaseStatus>('/supabase/token', { token }), onError: () => {}, onSuccess: s => { qc.setQueryData(STATUS, s); if (!s.problem) toast.success('Connected again'); onDone() } })
  return (
    <div className="space-y-3 rounded-lg bg-muted/50 p-4">
      <p className="text-pretty text-muted-foreground"><a href={tokenUrl} target="_blank" rel="noreferrer" className={textLink}>Make a new token</a> for this project and allow these six.</p>
      <Permissions />
      <TokenField value={token} onChange={t => { setToken(t); if (renew.isError) renew.reset() }} onSubmit={() => renew.mutate()} busy={renew.isPending} error={renew.error?.message} action="Connect again" hint="It is used once and never saved." />
    </div>
  )
}
function ChooseAgain() {
  const qc = useQueryClient()
  const { data: found, error, isPending, refetch } = useQuery({ queryKey: ['supabase', 'compare'], queryFn: () => api.get<FoundCrm | null>('/supabase/compare'), gcTime: 0 })
  const choose = useMutation({ mutationFn: (v: { keep: Keep; confirm?: string }) => api.post<SupabaseStatus>('/supabase/choose', v), onError: () => {}, onSuccess: s => { qc.setQueryData(STATUS, s) } })
  if (isPending) return <Skeleton className="h-32" />
  if (error) return <Problem action={<Button size="xs" variant="outline" onClick={() => void refetch()}>Try again</Button>}>{error.message}</Problem>
  return <div className="rounded-lg border p-4"><Choose found={found ?? { people: 0, rows: 0, lastUsedAt: null, computers: [] }} busy={choose.isPending} error={choose.error?.message} onPick={(keep, confirm) => choose.mutate({ keep, confirm })} /></div>
}
function More({ title, note, children }: { title: string; note: ReactNode; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group -mx-1 flex items-center gap-1 rounded-md px-1 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"><ChevronRight className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />{title}</CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 pt-2"><p className="text-[13px] text-pretty text-muted-foreground">{note}</p><ul className="max-h-60 divide-y overflow-y-auto rounded-lg border">{children}</ul></CollapsibleContent>
    </Collapsible>
  )
}
const Line = ({ left, mid, right }: { left: ReactNode; mid?: string; right: string }) => <li className="flex items-baseline gap-3 px-3 py-2 text-[13px]"><span className="min-w-0 flex-1 truncate">{left}</span>{mid && <span className="max-w-[45%] truncate text-muted-foreground max-sm:hidden">{mid}</span>}<span className="max-w-[45%] shrink-0 truncate text-muted-foreground tabular-nums" title={right}>{right}</span></li>

function Disconnect({ status: s }: { status: SupabaseStatus }) {
  const qc = useQueryClient(), others = !s.work.alone || s.problem?.fix === 'choose', several = useSeveral()
  const disconnect = useMutation({ mutationFn: () => api.post<SupabaseStatus>('/supabase/disconnect'), onSuccess: x => { qc.setQueryData(STATUS, x); toast.success('Supabase is disconnected') } })
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild><Button variant="ghost" size="sm" disabled={disconnect.isPending}>{disconnect.isPending && <Spinner />}Disconnect</Button></AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect Supabase?</AlertDialogTitle>
          <AlertDialogDescription>Everything stays where it is: on this computer and in your project. From then on, changes stay on the side they are made on.{several && ' This goes for all workspaces.'}{others && ' Because another computer goes on with the same data, this one stops sending and running automations, so nobody gets anything twice.'}{!others && s.waiting > 0 && ` ${plural(s.waiting, 'change')} ${s.waiting === 1 ? 'has' : 'have'} not gone up yet.`}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => disconnect.mutate()}>Disconnect</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
