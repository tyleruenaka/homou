import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FilePlus2, Users } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Navigate } from 'react-router'
import { toast } from 'sonner'
import type { SetupView } from '@shared/views'
import { Wordmark } from '@/components/app/logo'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { WriteAbout } from '@/features/ai/write-about'
import { Stored } from '@/features/needs/stored'
import { tellApp, useAppAbout } from '@/features/leads/app'
import { changesTo, emailProblem, optionalNote, START, websiteProblem, type Details, type Progress } from '@/features/opening/list'
import { Currency, TimeZone } from '@/features/settings/business'
import { hostNext, usePlaces } from '@/features/settings/online-next'
import { ConnectCards } from '@/features/setup/connect'
import { PLACE, usePending, useSetup } from '@/features/setup/first-run'
import { PipelineChoice } from '@/features/setup/pipeline'
import { useSearchParams } from '@/hooks/use-search-params'
import { api, showError } from '@/lib/api'
import { SETUP, useAccount, useLiveUpdates, usePref, type Account } from '@/lib/queries'
import { cn } from '@/lib/utils'

const STEPS = [
  { key: 'you', title: 'Welcome to Homou', about: 'This takes two minutes. You can change all of it later.' },
  { key: 'pipeline', title: 'What should it keep track of?', about: 'Pick the closest one. The stages are yours to rename, and you can add more pipelines later.' },
  { key: 'host', title: 'Where should it run?', about: 'You can change this at any time. It moves as it is, and comes back the same way.' },
  { key: 'connect', title: 'Connect what you use', about: '' },
  { key: 'about', title: 'What do you do?', about: 'AI reads this before it writes anything for you.' },
  { key: 'start', title: 'How do you want to start?', about: 'You can change your mind at any time.' },
] as const
type Wrong = { ownerEmail?: string | null; website?: string | null }

export default function SetupPage() {
  useLiveUpdates()
  const { data: setup, error } = useSetup(), { data: account } = useAccount(), pending = usePending()
  if (error) return <div className="grid h-svh place-items-center p-6 text-center"><p className="text-muted-foreground">{error.message}</p></div>
  if (!setup || !account) return null
  if (!pending) return <Navigate to="/" replace />
  return <Setup setup={setup} account={account} />
}

function Setup({ setup, account }: { setup: SetupView; account: Account }) {
  const app = useAppAbout()
  const qc = useQueryClient(), [params, setParams] = useSearchParams()
  const at = Math.max(0, STEPS.findIndex(s => s.key === params.get('step'))), step = STEPS[at]
  const [details, setDetails] = useState<Details>({ ownerName: account.ownerName, ownerEmail: account.ownerEmail, website: account.website, businessName: account.businessName, aboutBusiness: account.aboutBusiness, timezone: account.timezone, currency: account.currency })
  const [sample, setSample] = useState(true), [busy, setBusy] = useState(false), [noSite, setNoSite] = useState(at > 0 && !!account.ownerEmail && !account.website), [wrong, setWrong] = useState<Wrong>({})
  const [kept, keep] = usePref<Progress | null>('opening', null), { host } = { ...START, ...kept }
  const heading = useRef<HTMLHeadingElement>(null), page = useRef<HTMLDivElement>(null), opened = useRef(at)
  // The news that something is connected is on its card here, and would lie on top of the button that goes on.
  useEffect(() => { document.title = 'Set up Homou'; toast.dismiss() }, [])
  // Screen readers hear the new step, and the keyboard carries on from its top. The first one puts you in the first box instead.
  useEffect(() => { if (opened.current !== at) { opened.current = at; page.current?.scrollTo({ top: 0 }); if (at) heading.current?.focus() } }, [at])
  useEffect(() => sessionStorage.setItem(PLACE, `/setup?${params}`), [params])
  const go = (n: number) => setParams(n ? { step: STEPS[n].key } : {})
  const change = (patch: Partial<Details>) => { setDetails(d => ({ ...d, ...patch })); setWrong(w => ({ ...w, ...Object.fromEntries(Object.keys(patch).map(k => [k, null])) })) }
  const saveDetails = async () => {
    const changes = changesTo(details, account)
    if (Object.keys(changes).length) { await api.patch('/account', changes); qc.setQueryData<Account>(['settings', 'account'], old => old && { ...old, ...changes }) }
  }
  const lacks = (found: Wrong) => { setWrong(found); if (!found.ownerEmail && !found.website) return false; go(0); requestAnimationFrame(() => document.getElementById(found.ownerEmail ? 'setup-email' : 'setup-website')?.focus()); return true }
  const finish = async (withSample: boolean) => {
    if (lacks({ ownerEmail: emailProblem(details.ownerEmail) })) return
    await saveDetails()
    if (withSample) await api.post('/account/sample')
    const done = await api.post<SetupView>('/setup/finish')
    await qc.invalidateQueries()
    if (kept) keep(null)
    if (host !== 'here') hostNext.set(host)
    qc.setQueryData(SETUP.queryKey, done)
  }
  const run = async (work: () => Promise<unknown>) => { if (busy) return; setBusy(true); try { await work() } catch (err) { showError(err) } setBusy(false) }
  const next = () => run(async () => { if (step.key === 'start') return finish(sample); if (step.key === 'you' && lacks({ ownerEmail: emailProblem(details.ownerEmail), website: noSite ? null : websiteProblem(details.website) })) return; if (step.key === 'you' || step.key === 'about') await saveDetails(); go(at + 1) })
  return (
    <div className="flex h-svh flex-col">
      <header className="top-row glass-pane flex h-(--top-h) shrink-0 items-center gap-2 pr-[calc(1rem+var(--room-right))] pl-[max(1rem,var(--room-left))] sm:pr-[calc(1.5rem+var(--room-right))] sm:pl-[max(1.5rem,var(--room-left))]">
        <Wordmark />
        <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" disabled={busy} onClick={() => run(() => finish(false))}>Skip setup</Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:in-[.glass]:pl-2"><div ref={page} className="glass-work min-h-0 flex-1 overflow-y-auto"><main className="mx-auto w-full max-w-2xl px-4 pt-6 pb-12 sm:px-6 sm:pt-[8vh]">
        <div role="progressbar" aria-label="Setup" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={at + 1} aria-valuetext={`Step ${at + 1} of ${STEPS.length}`} className="mb-8 flex gap-1.5">
          {STEPS.map((s, i) => <span key={s.key} className={cn('h-1 w-10 rounded-full transition-colors', i <= at ? 'bg-brand' : 'bg-muted')} />)}
        </div>
        <form key={step.key} noValidate onSubmit={e => { e.preventDefault(); void next() }} className="motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1">
          <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{step.title}</h1>
          <p className="mt-1.5 mb-8 text-[15px] text-pretty text-muted-foreground">{step.key === 'connect' ? optionalNote(host) : step.about}</p>
          {step.key === 'you' && <You details={details} wrong={wrong} noSite={noSite} onNoSite={setNoSite} onChange={change} />}
          {step.key === 'pipeline' && <PipelineChoice setup={setup} />}
          {step.key === 'host' && <Host value={host} onChange={host => keep({ ...START, ...kept, host })} />}
          {step.key === 'connect' && <><ConnectCards connected={setup.connected} /><Stored className="mt-6" /></>}
          {step.key === 'about' && <div className="space-y-2">
            <Textarea id="setup-about" className="min-h-32" aria-label="What do you do?" maxLength={4000} placeholder="We do the books for small restaurants. Most of them pay a fixed price per month." value={details.aboutBusiness} onChange={e => change({ aboutBusiness: e.target.value })} onBlur={() => void saveDetails().catch(showError)} />
            {details.website && <WriteAbout website={details.website} value={details.aboutBusiness} onWrite={aboutBusiness => change({ aboutBusiness })} />}
          </div>}
          {step.key === 'start' && <Start sample={sample} onChange={setSample} />}
          {/* Only in the app people download. Whoever ran the CRM from its folder before gets their data here (desktop/inside.ts). */}
          {step.key === 'you' && app && <p className="mt-6 text-[13px] text-muted-foreground">Used the CRM from a folder on this computer before? <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => void tellApp({ do: 'bring' })}>Take your data along</button></p>}
          {/* In view on every screen, however long the list above is. */}
          <div className="sticky bottom-0 mt-6 flex items-center gap-2 bg-background py-4">
            {at > 0 && <Button type="button" variant="ghost" onClick={() => go(at - 1)}><ArrowLeft />Back</Button>}
            <Button type="submit" className="ml-auto min-w-28" disabled={busy}>{busy && <Spinner />}{step.key === 'start' ? 'Open my CRM' : 'Continue'}</Button>
          </div>
        </form>
      </main></div></div>
    </div>
  )
}

function You({ details: d, wrong, noSite, onNoSite, onChange }: { details: Details; wrong: Wrong; noSite: boolean; onNoSite: (none: boolean) => void; onChange: (patch: Partial<Details>) => void }) {
  return (
    <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
      <Labelled id="setup-name" label="Your name"><Input id="setup-name" autoFocus={!wrong.ownerEmail} autoComplete="name" maxLength={200} value={d.ownerName} onChange={e => onChange({ ownerName: e.target.value })} /></Labelled>
      <Labelled id="setup-email" label="Your email" wrong={wrong.ownerEmail}><Input id="setup-email" type="email" autoFocus={!!wrong.ownerEmail} autoComplete="email" maxLength={300} placeholder="name@example.com" aria-invalid={!!wrong.ownerEmail} value={d.ownerEmail} onChange={e => onChange({ ownerEmail: e.target.value })} /></Labelled>
      <Labelled id="setup-business" label="Business name"><Input id="setup-business" autoComplete="organization" maxLength={200} value={d.businessName} onChange={e => onChange({ businessName: e.target.value })} /></Labelled>
      <Labelled id="setup-website" label="Website" wrong={wrong.website}>
        <Input id="setup-website" inputMode="url" autoComplete="url" autoCapitalize="none" maxLength={300} placeholder="example.com" disabled={noSite} aria-invalid={!!wrong.website} value={d.website} onChange={e => onChange({ website: e.target.value })} />
        <label className="mt-2 flex w-fit items-center gap-2 text-[13px] text-muted-foreground"><Checkbox checked={noSite} onCheckedChange={v => { onNoSite(v === true); onChange({ website: '' }) }} />I have no website</label>
      </Labelled>
      <Labelled id="setup-zone" label="Time zone"><TimeZone id="setup-zone" value={d.timezone} onChange={timezone => onChange({ timezone })} /></Labelled>
      <Labelled id="setup-currency" label="Currency"><Currency id="setup-currency" value={d.currency} onChange={currency => onChange({ currency })} /></Labelled>
    </div>
  )
}
function Labelled({ id, label, wrong, children }: { id: string; label: string; wrong?: string | null; children: ReactNode }) {
  return <div className="min-w-0"><label htmlFor={id} className="mb-1.5 block text-[13px] font-medium">{label}</label>{children}{wrong && <p role="alert" className="mt-1.5 text-[13px] text-destructive">{wrong}</p>}</div>
}

const WAYS = [
  { value: 'sample', icon: <Users className="size-4.5" />, name: 'Look around with sample data', about: 'Made-up people, conversations, opportunities and automations. They never get a real message, and one click takes them out again.' },
  { value: 'empty', icon: <FilePlus2 className="size-4.5" />, name: 'Start empty', about: 'Add your own contacts right away, one by one or from a file.' },
]
const Start = ({ sample, onChange }: { sample: boolean; onChange: (sample: boolean) => void }) => <Ways label="How to start" ways={WAYS} value={sample ? 'sample' : 'empty'} onChange={v => onChange(v === 'sample')} />
function Host({ value, onChange }: { value: Progress['host']; onChange: (host: Progress['host']) => void }) {
  return <Ways label="Where should it run?" ways={usePlaces().map(p => ({ value: p.key, icon: p.icon, name: p.label, about: p.about }))} value={value} onChange={v => onChange(v as Progress['host'])} />
}
function Ways({ label, ways, value, onChange }: { label: string; ways: { value: string; icon: ReactNode; name: string; about: string }[]; value: string; onChange: (value: string) => void }) {
  return (
    <RadioGroup value={value} onValueChange={onChange} aria-label={label} className="grid gap-3">
      {ways.map(({ value, icon, name, about }) => (
        <label key={value} className="flex cursor-pointer items-start gap-4 rounded-lg border p-4 transition-colors hover:bg-muted/40 has-data-[state=checked]:border-brand has-data-[state=checked]:bg-brand-soft/50">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted">{icon}</span>
          <span className="min-w-0 flex-1"><span className="block font-medium">{name}</span><span className="mt-0.5 block text-[13px] text-pretty text-muted-foreground">{about}</span></span>
          <RadioGroupItem value={value} className="mt-0.5" />
        </label>
      ))}
    </RadioGroup>
  )
}
