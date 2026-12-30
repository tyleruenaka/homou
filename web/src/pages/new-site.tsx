import { useMutation } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, CalendarCheck, Check, FileText, MapPin, Phone, Plus, ShoppingBag, Sparkles, X, type LucideIcon } from 'lucide-react'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type FormEvent, type ReactNode, type RefObject } from 'react'
import { Link, useNavigate } from 'react-router'
import TextareaAutosize from 'react-textarea-autosize'
import { toast } from 'sonner'
import { TEMPLATES, templateOf } from '@shared/site-kit/templates'
import { DEFAULT_THEME, FONT_PAIRS, fontFaces, fontStack, PALETTES } from '@shared/site-kit/theme'
import { offersFor, tradeFor } from '@shared/site-kit/trades'
import type { Facts, SiteGoal, SiteTemplate, SiteTheme, SiteWish } from '@shared/sites'
import { FIRST_ID } from '@shared/team'
import { Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { LONG } from '@/features/ai/action-view'
import { AiNotice, asProblem } from '@/features/ai/notice'
import { useNeed } from '@/features/needs/use-need'
import { NoRight } from '@/features/team/door'
import { toSite, writeSite } from '@/features/sites/data'
import { LookPreview, lookOf, useIcons, withIcons } from '@/features/sites/look'
import { useMay } from '@/features/records/assign'
import { useSearchParams } from '@/hooks/use-search-params'
import { useWide } from '@/hooks/use-wide'
import { api } from '@/lib/api'
import { phoneText } from '@/lib/format'
import { at } from '@/lib/place'
import { queryClient, useAccount, useCalendars, useConnections, useMe, usePref, type Account } from '@/lib/queries'
import { cn } from '@/lib/utils'

type Draft = Omit<SiteWish, 'theme'> & { palette: string; fonts: string }
const EMPTY: Draft = { name: '', about: '', place: '', goal: 'call', services: [], from: '', template: '', palette: '', fonts: '' }
const STEPS = ['Your business', 'What visitors do', 'What you offer', 'Pick a look'], MOST = 6, LOOKS = TEMPLATES.filter(t => t.key !== 'blank')
const GOALS: { key: SiteGoal; name: string; text: string; icon: LucideIcon }[] = [
  { key: 'call', name: 'Call me', text: 'Your number is always in sight, one tap on a phone.', icon: Phone }, { key: 'book', name: 'Book a time', text: 'They pick a time that is free in your calendar.', icon: CalendarCheck },
  { key: 'quote', name: 'Ask for a quote', text: 'A short form about the job. It lands in your contacts.', icon: FileText },
  { key: 'order', name: 'Place an order', text: 'They say what they want, how much and for which day.', icon: ShoppingBag }, { key: 'visit', name: 'Come by', text: 'Your address, the hours and a map.', icon: MapPin },
]
const cityOf = (address: string) => { const parts = address.split(/[,\n]+/).map(p => p.trim()).filter(Boolean), end = parts.findIndex(p => /^[A-Z]{2}\s+\d{5}/.test(p)); return end > 0 ? `${parts[end - 1]}, ${parts[end].slice(0, 2)}` : '' }

export default function NewSitePage() {
  const { data: account } = useAccount(), [saved, save, loading] = usePref<Draft | null>('new_site', null), may = useMay()('setup')
  if (!may) return <NoRight title="New website" right="setup" />
  if (!account || loading) return <Page title="New website" back={{ to: '/sites', label: 'Websites' }}><div className="flex justify-center"><Skeleton className="h-80 w-full max-w-xl" /></div></Page>
  return <Guide start={saved ? { ...EMPTY, ...saved } : { ...EMPTY, name: account.businessName, about: account.aboutBusiness.split(/\n/)[0].slice(0, 300), place: cityOf(account.address), from: account.website.replace(/^https?:\/\//, '').replace(/\/$/, '') }} save={save} />
}

type Details = { phone?: string; address?: string }
function useFacts(name: string, { phone, address }: Details): Facts {
  const { data: a } = useAccount(), { data: connections } = useConnections()
  return useMemo(() => ({ name: name || a?.businessName || 'Your business', legal: name || a?.businessName || 'Your business', phone: phoneText(connections?.phone.number || (phone ?? a?.ownerPhone)), email: a?.ownerEmail ?? '', address: (address ?? a?.address)?.trim().replace(/\s*\n\s*/g, ', ') || '', year: String(new Date().getFullYear()) }), [name, a, connections, phone, address])
}
function useDetails() {
  const { data: account } = useAccount(), { data: connections } = useConnections(), me = useMe(), [typed, setTyped] = useState<Details>({}), [problem, setProblem] = useState<{ of: string; text: string } | null>(null)
  const isFirst = me?.id === FIRST_ID, now = { phone: phoneText(account?.ownerPhone), address: account?.address ?? '' }, set = (next: Details) => { setTyped(next); setProblem(null) }
  const save = async () => {
    for (const [of, value] of Object.entries(typed) as [keyof Details, string][]) try {
      const text = value.trim(), saved = of === 'phone' ? phoneText(text) : text
      if (text !== now[of]) await (of === 'address' ? api.patch('/account', { address: text }) : isFirst ? api.patch('/me', { phone: text || null }) : api.patch('/account', { ownerPhone: text }))
      queryClient.setQueryData<Account>(['settings', 'account'], old => old && { ...old, [of === 'phone' ? 'ownerPhone' : of]: saved })
      setTyped({})
    } catch (err) { setProblem({ of, text: err instanceof Error ? err.message : 'This was not saved. Try again.' }); return false }
    return true
  }
  const shown = (of: keyof Details) => ({ value: typed[of] ?? now[of], problem: problem?.of === of ? problem.text : '', onType: (value: string) => set({ [of]: value }), onLeave: () => void save() })
  return { typed, set, save, shown, asksPhone: !connections?.phone.number && (isFirst || (me?.role === 'owner' && !now.phone)) }
}
function themeFor(template: SiteTemplate, { palette, fonts }: Pick<Draft, 'palette' | 'fonts'>): SiteTheme {
  const colors = PALETTES.find(p => p.key === palette), pair = FONT_PAIRS.find(p => p.key === fonts)
  return { ...template.theme, ...(colors && { palette: colors.key, colors: colors.colors }), ...(pair && { fonts: { heading: pair.heading, body: pair.body } }) }
}

function Guide({ start, save }: { start: Draft; save: (draft: Draft | null) => void }) {
  const [draft, setDraft] = useState(start), [params, setParams] = useSearchParams(), navigate = useNavigate(), ai = useNeed('ai'), body = useRef<HTMLDivElement>(null), wide = useWide(body, 900)
  const step = Math.min(STEPS.length, Math.max(1, Number(params.get('step')) || 1)), go = (n: number) => { setParams(p => { p.set('step', String(n)); return p }); body.current?.parentElement?.scrollTo({ top: 0 }) }
  const last = useRef(draft), done = useRef(false), change = (patch: Partial<Draft>) => setDraft(old => ({ ...old, ...patch }))
  useEffect(() => { if (last.current === draft) return; const timer = setTimeout(() => { last.current = draft; save(draft) }, 700); return () => clearTimeout(timer) }, [draft, save])
  const now = useRef(draft)
  now.current = draft
  useEffect(() => () => { if (!done.current && now.current !== last.current) save(now.current) }, [save])

  const trade = tradeFor(draft), looks = useMemo(() => { const first = LOOKS.find(t => t.key === trade?.template); return first ? [first, ...LOOKS.filter(t => t !== first)] : LOOKS }, [trade?.template])
  const chosen = templateOf(draft.template) ?? looks[0] ?? TEMPLATES[0], services = draft.services.map(s => s.trim()).filter(Boolean), details = useDetails(), facts = useFacts(draft.name.trim(), details.typed), { data: calendars } = useCalendars(), calendar = !!calendars?.some(c => c.active && (draft.goal === 'book' || c.booking?.on))
  const { palette, fonts, ...typed } = draft, theme = useMemo(() => themeFor(chosen, { palette, fonts }), [chosen, palette, fonts])
  const wish: SiteWish = { ...typed, name: draft.name.trim(), about: draft.about.trim(), place: draft.place.trim(), from: draft.from.trim(), services, template: chosen.key }, key = JSON.stringify([wish.name, wish.about, wish.place, wish.goal, wish.services])
  const slow = useSlow(key, 350), htmls = useMemo(() => new Map([chosen, ...looks].map(t => [t.key, lookOf(t, wish, facts, calendar)])), [slow, facts, calendar, looks, chosen]), icons = useIcons([...htmls.values()]), drawn = useMemo(() => new Map([...htmls].map(([k, html]) => [k, withIcons(html, icons)])), [htmls, icons])

  const make = useMutation({ mutationFn: () => writeSite({ ...wish, theme }), onError: () => {}, onSuccess: site => { done.current = true; save(null); void navigate(toSite(site.id), { replace: true }); if (site.said) toast(site.said, { duration: 9_000 }) } })
  const submit = async (e: FormEvent) => { e.preventDefault(); if (step === 2 && !await details.save()) return; if (step < STEPS.length) go(step + 1); else if (!make.isPending) make.mutate() }
  const empty = step === 1 ? !wish.name && !wish.about : step === 3 && !services.length
  if (make.isPending) return <Page title={wish.name || 'New website'} back={{ to: '/sites', label: 'Websites' }} flush><Making html={drawn.get(chosen.key) ?? ''} theme={theme} words={!ai.missing} from={wish.from} /></Page>
  return (
    <Page title="New website" back={{ to: '/sites', label: 'Websites' }} flush>
      <form onSubmit={e => void submit(e)} className="flex h-full flex-col">
        <div className="@container min-h-0 flex-1 overflow-y-auto">
          <div ref={body} className="p-4 pb-10 md:p-8">
            <Where step={step} onGo={go} />
            {step < STEPS.length ? (
              <div className={cn('flex gap-10', !wide && 'justify-center')}>
                <div className={cn('w-full max-w-xl', wide && 'w-[min(27rem,42%)] shrink-0')}>
                  {step === 1 ? <Business draft={draft} change={change} /> : step === 2 ? <Goal value={draft.goal} details={details} known={facts} calendar={!calendars || calendar} onChange={goal => { details.set({}); change({ goal }) }} /> : <Offer value={draft.services} suggested={offersFor(draft.about)} onChange={services => change({ services })} />}
                </div>
                {wide && <div className="min-w-0 flex-1"><Window name={wish.name}><LookPreview html={drawn.get(chosen.key)!} theme={theme} className="h-[min(42rem,calc(100dvh-19rem))]" /></Window><p className="mt-2.5 text-center text-[13px] text-muted-foreground">Your home page so far. You can pick another look at the end.</p></div>}
              </div>
            ) : (
              <div className="space-y-5">
                <Heading title="Pick a look">{ai.missing ? 'Your own home page each time, with your answers in it. The other texts are examples to change afterwards.' : 'Your own home page each time. AI writes the texts to fit your business, and you can change everything afterwards.'}</Heading>
                <Style palette={palette} fonts={fonts} onChange={change} />
                <Looks looks={looks} chosen={chosen.key} drawn={drawn} palette={palette} fonts={fonts} onPick={template => change({ template })} />
              </div>
            )}
          </div>
        </div>
        {make.error && step === STEPS.length && <AiNotice problem={asProblem(make.error)} use="have the words written for you" onRetry={() => make.mutate()} className="shrink-0 border-t bg-background px-4 py-3 md:px-8" />}
        <div className="flex shrink-0 items-center gap-2 border-t bg-background px-4 py-3 md:px-8">
          {step > 1 && <Button type="button" variant="ghost" className="-ml-3" onClick={() => go(step - 1)}><ArrowLeft />Back</Button>}
          <p className="ml-auto min-w-0 truncate text-[13px] text-muted-foreground max-sm:hidden">{step < STEPS.length ? 'You can change all of this later' : !ai.missing ? 'AI writes the words from your answers. That can take a few minutes.' : 'Your answers go into the look you picked.'}</p>
          {step === STEPS.length ? <Button type="submit" data-makes className="max-sm:ml-auto">{!ai.missing && <Sparkles />}Make it</Button> : <Button type="submit" variant={empty ? 'outline' : 'default'} className="max-sm:ml-auto">{empty ? 'Skip' : 'Next'}<ArrowRight /></Button>}
        </div>
      </form>
    </Page>
  )
}
function useSlow(text: string, ms: number) {
  const [slow, setSlow] = useState(text)
  useEffect(() => { const timer = setTimeout(() => setSlow(text), ms); return () => clearTimeout(timer) }, [text, ms])
  return slow
}

function Where({ step, onGo }: { step: number; onGo: (n: number) => void }) {
  return (
    <nav aria-label="Steps" className="mb-5 sm:mb-8">
      <p className="text-[13px] text-muted-foreground sm:hidden">Step {step} of {STEPS.length}</p>
      <ol className="flex flex-wrap items-center gap-x-1 max-sm:hidden">
        {STEPS.map((name, i) => <li key={name} className="flex items-center gap-1">{i > 0 && <span aria-hidden className="h-px w-5 bg-border" />}<button type="button" aria-current={step === i + 1 ? 'step' : undefined} onClick={() => onGo(i + 1)} className={cn('flex items-center gap-2 rounded-md px-2 py-1 text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring', step === i + 1 && 'font-medium text-foreground')}><span className={cn('grid size-5 place-items-center rounded-full bg-muted text-xs tabular-nums', step === i + 1 && 'bg-brand text-brand-foreground')}>{i + 1 < step ? <Check className="size-3" /> : i + 1}</span>{name}</button></li>)}
      </ol>
    </nav>
  )
}
const Heading = ({ title, children }: { title: string; children: ReactNode }) => <div><h2 className="text-xl font-semibold tracking-tight text-balance">{title}</h2><p className="mt-1 text-pretty text-muted-foreground">{children}</p></div>
const Window = ({ name, children }: { name: string; children: ReactNode }) => <div className="overflow-hidden rounded-xl border shadow-sm"><div aria-hidden className="flex h-9 items-center gap-1.5 border-b bg-muted/50 px-3"><span className="size-2.5 rounded-full bg-foreground/12" /><span className="size-2.5 rounded-full bg-foreground/12" /><span className="size-2.5 rounded-full bg-foreground/12" /><span className="ml-3 truncate text-xs text-muted-foreground">{name || 'Your website'}</span></div>{children}</div>

function Business({ draft, change }: { draft: Draft; change: (patch: Partial<Draft>) => void }) {
  const id = useId(), name: RefObject<HTMLInputElement | null> = useRef(null), [has, setHas] = useState(!!draft.from)
  useEffect(() => { if (!draft.name) name.current?.focus() }, [])
  return (
    <div className="space-y-6">
      <Heading title="Tell us about your business">A few words are enough. The more you say, the less is left to write afterwards.</Heading>
      <div className="space-y-1.5"><Label htmlFor={`${id}name`}>Name</Label><Input ref={name} id={`${id}name`} value={draft.name} maxLength={200} placeholder="Acme Plumbing" autoComplete="organization" onChange={e => change({ name: e.target.value })} /></div>
      <div className="space-y-1.5"><Label htmlFor={`${id}about`}>What do you do?</Label><TextareaAutosize id={`${id}about`} minRows={2} maxRows={8} maxLength={5_000} value={draft.about} placeholder="We fix leaks, drains and water heaters for homes. Family business since 2009, same-day visits." className={LONG} onChange={e => change({ about: e.target.value })} /></div>
      <div className="space-y-1.5"><Label htmlFor={`${id}place`}>Where?</Label><Input id={`${id}place`} value={draft.place} maxLength={300} placeholder="Austin, TX, or online only" onChange={e => change({ place: e.target.value })} /></div>
      {has ? (
        <div className="space-y-1.5"><Label htmlFor={`${id}from`}>Your website now</Label><div className="flex gap-1.5"><Input id={`${id}from`} value={draft.from} maxLength={500} inputMode="url" spellCheck={false} autoCapitalize="none" placeholder="example.com" onChange={e => change({ from: e.target.value })} /><Button type="button" variant="ghost" size="icon" aria-label="Do not use it" title="Do not use it" className="text-muted-foreground" onClick={() => { setHas(false); change({ from: '' }) }}><X /></Button></div><p className="text-[13px] text-pretty text-muted-foreground">Its words are used for the new one. Nothing changes there.</p></div>
      ) : <Button type="button" variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => setHas(true)}><Plus />I have a website already</Button>}
    </div>
  )
}

function Detail({ label, hint, problem, value, onType, onLeave, ...more }: { label: string; hint: string | false; problem: string; value: string; onType: (value: string) => void; onLeave: () => void } & Pick<ComponentProps<typeof Input>, 'type' | 'autoComplete' | 'placeholder'>) {
  const id = useId()
  return <div className="space-y-1.5 px-3.5 pb-2"><Label htmlFor={id}>{label}</Label><Input id={id} {...more} value={value} aria-invalid={!!problem} onChange={e => onType(e.target.value)} onBlur={onLeave} />{problem ? <p role="alert" className="text-[13px] text-pretty text-destructive">{problem}</p> : hint && <p className="text-[13px] text-pretty text-muted-foreground">{hint}</p>}</div>
}
function Goal({ value, details: d, known, calendar, onChange }: { value: SiteGoal; details: ReturnType<typeof useDetails>; known: Facts; calendar: boolean; onChange: (goal: SiteGoal) => void }) {
  const asks = value === 'call' ? d.asksPhone ? <Detail type="tel" autoComplete="tel" label="Which number do they call?" placeholder="(415) 555-0123" hint={!known.phone && 'Leave it empty, and the button says "Write to us" instead.'} {...d.shown('phone')} /> : !known.phone && <p className="px-3.5 pb-2 text-[13px] text-pretty text-muted-foreground">Your business has no phone number yet. An owner adds it under My profile.</p>
    : value === 'visit' ? <Detail autoComplete="street-address" label="Where do they find you?" placeholder="120 Main Street, Austin, TX 78701" hint={!known.address && 'Without it, there is no map on your website.'} {...d.shown('address')} />
    : value === 'book' && !calendar && <p className="px-3.5 pb-2 text-[13px] text-pretty text-muted-foreground">You have no calendar yet, so a form asks for a time instead. <Link to="/settings/calendars" className="text-foreground underline underline-offset-4">Make a calendar</Link></p>
  return (
    <div className="space-y-6">
      <Heading title="What should visitors do?">Pick the one that matters most. The big button on your website does that.</Heading>
      <div role="radiogroup" aria-label="What visitors should do" className="grid gap-2.5" onKeyDown={e => { if (!(e.target as Element).matches('[role=radio]')) return; const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!by) return; e.preventDefault(); const n = (GOALS.findIndex(g => g.key === value) + by + GOALS.length) % GOALS.length; onChange(GOALS[n].key); e.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')[n].focus() }}>
        {GOALS.map(({ key, name, text, icon: Icon }) => (
          <Fragment key={key}><button type="button" role="radio" aria-checked={key === value} tabIndex={key === value ? 0 : -1} onClick={() => onChange(key)} className="group flex items-center gap-3.5 rounded-xl border p-3.5 text-left transition-colors outline-none hover:border-foreground/25 focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-checked:border-brand aria-checked:bg-brand-soft/40">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted group-aria-checked:bg-brand group-aria-checked:text-brand-foreground"><Icon className="size-4" /></span>
            <span className="min-w-0"><span className="block font-medium">{name}</span><span className="block text-[13px] text-pretty text-muted-foreground">{text}</span></span>
          </button>{key === value && asks}</Fragment>
        ))}
      </div>
    </div>
  )
}

function Offer({ value, suggested, onChange }: { value: string[]; suggested: string[]; onChange: (services: string[]) => void }) {
  const list = useRef<HTMLUListElement>(null), rows = value.length < MOST && (value.at(-1)?.trim() || !value.length) ? [...value, ''] : value, left = suggested.filter(s => !value.some(v => v.trim().toLowerCase() === s.toLowerCase())), full = value.filter(v => v.trim()).length >= MOST
  const set = (i: number, text: string) => onChange(i < value.length ? value.map((v, n) => (n === i ? text : v)) : [...value, text]), focus = (i: number) => setTimeout(() => list.current?.querySelectorAll('input')[i]?.focus())
  return (
    <div className="space-y-6">
      <Heading title="What do you offer?">Up to six things, in the words your customers use.</Heading>
      <ul ref={list} className="space-y-2">
        {rows.map((text, i) => (
          <li key={i} className="flex gap-1.5">
            <Input aria-label={`Offer ${i + 1}`} autoFocus={i === 0 && !text} value={text} maxLength={200} placeholder={i ? 'Something else' : suggested[0]} onChange={e => set(i, e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && text.trim() && i < MOST - 1) { e.preventDefault(); focus(i + 1) } else if (e.key === 'Backspace' && !text && i) { e.preventDefault(); onChange(value.filter((_, n) => n !== i)); focus(i - 1) } }} />
            {i < value.length && <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${text || 'this line'}`} className="text-muted-foreground" onClick={() => onChange(value.filter((_, n) => n !== i))}><X /></Button>}
          </li>
        ))}
      </ul>
      {left.length > 0 && !full && <div className="space-y-2"><p className="text-[13px] text-muted-foreground">Many people add</p><div className="flex flex-wrap gap-1.5">{left.map(s => <button key={s} type="button" onClick={() => onChange([...value.filter(v => v.trim()), s])} className="flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"><Plus className="size-3.5 text-muted-foreground" />{s}</button>)}</div></div>}
    </div>
  )
}

const CHIP = 'flex h-9 shrink-0 items-center gap-2 rounded-lg border px-2.5 text-[13px] whitespace-nowrap outline-none hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-brand aria-pressed:bg-brand-soft/40 aria-pressed:font-medium'
function Style({ palette, fonts, onChange }: { palette: string; fonts: string; onChange: (patch: Partial<Draft>) => void }) {
  const faces = useMemo(() => FONT_PAIRS.map(p => fontFaces({ ...DEFAULT_THEME, fonts: { heading: p.heading, body: p.heading } }, at('/api/sites/fonts'))).join(''), [])
  const row = (label: string, children: ReactNode) => <div className="flex min-w-0 items-center gap-3"><span className="w-12 shrink-0 text-[13px] text-muted-foreground">{label}</span><div role="group" aria-label={label} className="flex min-w-0 gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:none]">{children}</div></div>
  return (
    <div className="space-y-2">
      <style>{faces}</style>
      {row('Colors', <><button type="button" aria-pressed={!palette} className={CHIP} onClick={() => onChange({ palette: '' })}>As designed</button>{PALETTES.map(p => <button key={p.key} type="button" aria-pressed={palette === p.key} className={CHIP} onClick={() => onChange({ palette: p.key })}><span className="flex overflow-hidden rounded-full border">{[p.colors.brand, p.colors.accent, p.colors.soft].map((c, i) => <span key={i} className="h-4 w-2" style={{ background: c }} />)}</span>{p.name}</button>)}</>)}
      {row('Fonts', <><button type="button" aria-pressed={!fonts} className={CHIP} onClick={() => onChange({ fonts: '' })}>As designed</button>{FONT_PAIRS.map(p => <button key={p.key} type="button" aria-pressed={fonts === p.key} className={CHIP} onClick={() => onChange({ fonts: p.key })}><span className="text-base leading-none" style={{ fontFamily: fontStack(p.heading) }}>Ag</span>{p.name}</button>)}</>)}
    </div>
  )
}

function Looks({ looks, chosen, drawn, palette, fonts, onPick }: { looks: SiteTemplate[]; chosen: string; drawn: Map<string, string>; palette: string; fonts: string; onPick: (key: string) => void }) {
  const [all, setAll] = useState(() => looks.findIndex(t => t.key === chosen) > 5), themes = useMemo(() => new Map(looks.map(t => [t.key, themeFor(t, { palette, fonts })])), [looks, palette, fonts])
  return (
    <>
      <div role="radiogroup" aria-label="Looks" className="grid gap-5 @xl:grid-cols-2 @4xl:grid-cols-3">
        {(all ? looks : looks.slice(0, 6)).map(t => (
          <div key={t.key} className={cn('group relative overflow-hidden rounded-xl border transition-shadow hover:shadow-md', t.key === chosen && 'border-brand ring-2 ring-brand')}>
            <LookPreview html={drawn.get(t.key)!} theme={themes.get(t.key)!} className="aspect-square" />
            <div className="flex items-start gap-2 border-t bg-background px-3.5 py-2.5"><div className="min-w-0 flex-1"><p className="font-medium">{t.name}</p><p className="text-[13px] text-pretty text-muted-foreground">{t.description}</p></div>{t.key === chosen && <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-brand text-brand-foreground"><Check className="size-3" /></span>}</div>
            <button type="button" role="radio" aria-checked={t.key === chosen} aria-label={`${t.name}. ${t.description}`} onClick={() => onPick(t.key)} className="absolute inset-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" />
          </div>
        ))}
      </div>
      {!all && looks.length > 6 && <Button type="button" variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground" onClick={() => setAll(true)}>Show {looks.length - 6} more</Button>}
    </>
  )
}

function Making({ html, theme, words, from }: { html: string; theme: SiteTheme; words: boolean; from: string }) {
  return (
    <div className="flex h-full flex-col gap-4 bg-muted/40 p-4 md:p-6">
      <div role="status" className="text-center"><p className={cn('text-lg font-semibold tracking-tight text-balance', words && 'shimmer')}>{!words ? 'Making your website' : from ? 'AI reads your website and writes the new one' : 'AI is writing your website'}</p><p className="mt-0.5 text-[13px] text-pretty text-muted-foreground">{words ? 'This can take a few minutes. The editor opens by itself.' : 'The editor opens by itself.'}</p></div>
      <div className="flex min-h-0 flex-1 justify-center"><LookPreview html={html} theme={theme} making={words ? 'words' : 'plain'} className="h-full w-full max-w-5xl rounded-xl border shadow-sm" /></div>
    </div>
  )
}
