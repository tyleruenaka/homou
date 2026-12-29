import { ChevronDown, CodeXml, ExternalLink, Monitor, Plus, Send, Trash2, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { bookingFields, isWebLink, phoneQuestion, type BookingField, type BookingSettings } from '@shared/booking'
import { contactFields, type FieldDef } from '@shared/fields'
import type { Calendar } from '@shared/types'
import type { WidgetView } from '@shared/widget'
import { FieldSelect } from '@/components/app/filter-builder'
import { TagBadge, TagPicker } from '@/components/app/tags'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { bookingOf, CopyLink, NoLinkYet, SendLink, shortUrl, useBookingPages } from '@/features/calendar/booking-links'
import { useBookingRules } from '@/features/calendar/data'
import { SortableList, SortableRow } from '@/features/contacts/sortable'
import { NeedNote, NeedsLine } from '@/features/needs/line'
import { useNeed } from '@/features/needs/use-need'
import { api } from '@/lib/api'
import { at } from '@/lib/place'
import { useAccount, useFieldSources, useMe, usePipelines, useTags } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Reminders } from './booking-reminders'
import { blurOnEnter, Line, Stack, useSave } from './calendar-rows'
import { CopyText } from './widget-install'

/** Everything about the page where people book this type themselves. */
export function BookingPage({ type }: { type: Calendar }) {
  const save = useSave()
  const { urlOf, waits, outdated } = useBookingPages(), need = useNeed('booking_links')
  const [sending, setSending] = useState(false)
  const b = bookingOf(type), url = urlOf(type)
  const set = (patch: Partial<BookingSettings>) => void save.type(type.id, { booking: patch })
  if (!b.on) return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="flex min-w-0 flex-col items-start gap-3 px-5 py-6">
        <h3 className="font-medium">Let people pick a time themselves</h3>
        <p className="text-pretty text-muted-foreground">You get a link to send. The page only shows times that are open on your calendar, asks what you want to know, and puts the appointment and the person in your CRM.</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2"><Button onClick={() => { set({ on: true }); if (need.missing) need.ask() }}>Turn on the booking page</Button><NeedsLine name="booking_links" /></div>
        <div className="mt-4 w-full"><Reminders type={type} /></div>
      </div>
      <Preview type={type} />
    </div>
  )
  return (
    <div className="grid lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="flex min-w-0 flex-col gap-7 px-5 py-5">
        <div className="flex flex-col gap-3">
          <div className="flex flex-col divide-y rounded-lg border">
            <Line label="Booking page" text={type.active ? 'When off, the link stops working.' : 'This type is off, so nobody can open the link.'}><Switch aria-label="Booking page" checked onCheckedChange={() => set({ on: false })} /></Line>
            {url && <div className="flex items-center gap-1 py-1.5 pr-1.5 pl-3.5"><a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-brand hover:underline">{shortUrl(url)}</a><Button variant="ghost" size="icon-sm" aria-label="Open the page" title="Open" asChild><a href={url} target="_blank" rel="noreferrer"><ExternalLink /></a></Button><CopyLink url={url} /></div>}
          </div>
          <NeedNote name="booking_links" />
          {type.locationType === 'google_meet' && <NeedNote name="meet_links" />}
          <div className="flex flex-wrap gap-2 empty:hidden">
            {!type.active ? <Button variant="outline" size="sm" onClick={() => void save.type(type.id, { active: true })}>Turn this type on</Button> : url ? <><Button variant="outline" size="sm" onClick={() => setSending(true)}><Send />Send to someone</Button><OnWebsite url={url} outdated={outdated} /></> : waits(type) && <><NoLinkYet label="Copy link" variant="outline" size="sm">Copy link</NoLinkYet><NoLinkYet label="Send to someone" variant="outline" size="sm" icon={Send}>Send to someone</NoLinkYet></>}
            <Button variant="ghost" size="sm" className="lg:hidden" asChild><a href={at(`/api/calendars/${type.id}/preview`)} target="_blank" rel="noreferrer"><Monitor />See how it looks</a></Button>
          </div>
        </div>
        <Questions type={type} b={b} set={set} />
        <div className="flex flex-col gap-4">
          <Words label="Title on the page" value={b.headline ?? ''} placeholder={type.name} onSave={headline => set({ headline })} />
          <Words label="Description" long value={type.description ?? ''} placeholder="What it is about, and what to bring" onSave={description => void save.type(type.id, { description: description || null })} />
          <After b={b} set={set} />
        </div>
        <div className="flex flex-col divide-y rounded-lg border">
          <Line label="They can move it" text="To another time that is open."><Switch aria-label="They can move it" checked={b.allowReschedule} onCheckedChange={allowReschedule => set({ allowReschedule })} /></Line>
          <Line label="They can cancel it"><Switch aria-label="They can cancel it" checked={b.allowCancel} onCheckedChange={allowCancel => set({ allowCancel })} /></Line>
          <Line label="Confirm right away" text="When off, you say yes to each one first."><Switch aria-label="Confirm right away" checked={type.autoConfirm} onCheckedChange={autoConfirm => void save.type(type.id, { autoConfirm })} /></Line>
        </div>
        <Reminders type={type} />
        <InCrm b={b} set={set} />
        <Collapsible className="flex flex-col gap-4">
          <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="group -ml-2.5 self-start text-muted-foreground"><ChevronDown className="-rotate-90 transition-transform group-data-[state=open]:rotate-0" />More options</Button></CollapsibleTrigger>
          <CollapsibleContent><Address type={type} /></CollapsibleContent>
        </Collapsible>
      </div>
      <Preview type={type} />
      <SendLink type={type} open={sending} onOpenChange={setSending} />
    </div>
  )
}

const COLORS = [['light', 'Light'], ['dark', 'Dark'], ['auto', "Like the visitor's device"]] as const
function OnWebsite({ url, outdated }: { url: string; outdated: string | null }) {
  const [theme, setTheme] = useState<string>('light'), code = `<script src="${url}/embed.js${theme === 'light' ? '' : `?theme=${theme}`}" async></script>`
  return (
    <Dialog>
      <DialogTrigger asChild><Button variant="outline" size="sm"><CodeXml />Add to your website</Button></DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Add to your website</DialogTitle><DialogDescription>Paste this line where the calendar should show. Website builders have a block for it, often called "Embed" or "Custom code".</DialogDescription></DialogHeader>
        {outdated ? <><p className="text-pretty">{outdated} Until then the calendar would not show on your website.</p><Button asChild className="justify-self-start"><Link to="/settings/connections#cloud">Paste a new token</Link></Button></> : <><ToggleGroup type="single" variant="outline" size="sm" value={theme} onValueChange={v => { if (v) setTheme(v) }} aria-label="Colors of the calendar">{COLORS.map(([k, text]) => <ToggleGroupItem key={k} value={k} className="font-normal data-[state=on]:font-medium">{text}</ToggleGroupItem>)}</ToggleGroup>
        <pre className="rounded-lg border bg-muted/50 px-3.5 py-3 font-mono text-[13px] leading-relaxed whitespace-pre-wrap wrap-anywhere">{code}</pre>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><CopyText text={code} label="Copy code" variant="default" /><p className="min-w-48 flex-1 text-[13px] text-pretty text-muted-foreground">Changes you make to this page show up there without new code.</p></div></>}
      </DialogContent>
    </Dialog>
  )
}

/** A text that saves when you leave it. */
function Words({ label, value, placeholder, long, onSave }: { label: string; value: string; placeholder?: string; long?: boolean; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const props = { value: draft ?? value, placeholder, onBlur: () => { if (draft !== null && draft.trim() !== value) onSave(draft.trim()); setDraft(null) } }
  return <Stack label={label}>{id => (long ? <Textarea id={id} rows={3} maxLength={2000} {...props} onChange={e => setDraft(e.target.value)} /> : <Input id={id} maxLength={200} {...props} onChange={e => setDraft(e.target.value)} onKeyDown={blurOnEnter} />)}</Stack>
}
function Address({ type }: { type: Calendar }) {
  const save = useSave()
  const [draft, setDraft] = useState<string | null>(null)
  // The server tidies it up, so what it makes of it shows after saving.
  const commit = () => { if (draft !== null && draft.trim() && draft.trim() !== type.slug) void save.type(type.id, { slug: draft.trim() }); setDraft(null) }
  return <Stack label="Address of the page" help="Links you already sent and the code on your website stop working when you change this.">{id => <InputGroup><InputGroupAddon><InputGroupText>/b/</InputGroupText></InputGroupAddon><InputGroupInput id={id} maxLength={60} spellCheck={false} className="pl-0.5!" value={draft ?? type.slug} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={blurOnEnter} /></InputGroup>}</Stack>
}
function After({ b, set }: { b: BookingSettings; set: (patch: Partial<BookingSettings>) => void }) {
  const [site, setSite] = useState(!!b.redirectUrl)
  const [draft, setDraft] = useState<string | null>(null)
  const url = draft?.trim() && !/^https?:\/\//i.test(draft.trim()) ? `https://${draft.trim()}` : draft?.trim() ?? ''
  const [wrong, setWrong] = useState(false)
  const commit = () => { if (draft === null) return; if (url && !isWebLink(url)) return setWrong(true); if (url !== (b.redirectUrl ?? '')) set({ redirectUrl: url }); setDraft(null) }
  return (
    <div className="flex flex-col gap-2">
      <Stack label="Once it is booked">{id => (
        <Select value={site ? 'site' : 'text'} onValueChange={v => { setSite(v === 'site'); if (v === 'text' && b.redirectUrl) set({ redirectUrl: '' }) }}>
          <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="text">Show the time and a thank-you</SelectItem><SelectItem value="site">Go to a page of mine</SelectItem></SelectContent>
        </Select>
      )}</Stack>
      {site ? <><Input aria-label="Address to go to" aria-invalid={wrong} inputMode="url" placeholder="https://example.com/thanks" value={draft ?? b.redirectUrl ?? ''} onChange={e => { setDraft(e.target.value); setWrong(false) }} onBlur={commit} onKeyDown={blurOnEnter} />{wrong && <p role="alert" className="text-[13px] text-destructive">This does not look like a web address, so it is not saved.</p>}</> : <ThankYou value={b.thanks ?? ''} onSave={thanks => set({ thanks })} />}
    </div>
  )
}
function ThankYou({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <Textarea aria-label="Thank-you text" rows={2} maxLength={2000} placeholder="Looking forward to it. Bring your questions." value={draft ?? value} onChange={e => setDraft(e.target.value)} onBlur={() => { if (draft !== null && draft.trim() !== value) onSave(draft.trim()); setDraft(null) }} />
}

// ---- Questions ----

const KINDS: Record<BookingField['type'], string> = { text: 'Short answer', longtext: 'Long answer', phone: 'Phone number', select: 'Pick one', checkbox: 'Tick box' }
/** Which fields an answer of each kind fits in. */
const FITS: Record<BookingField['type'], FieldDef['kind'][]> = { text: ['text', 'longtext', 'url', 'number', 'money', 'date', 'email'], longtext: ['text', 'longtext'], phone: ['phone', 'text'], select: ['select', 'text'], checkbox: ['checkbox'] }
const NOT_HERE = ['contact.name', 'contact.first_name', 'contact.last_name', 'contact.email', 'contact.type', 'contact.timezone', 'contact.created_at', 'contact.last_activity_at']

const onHandle = (e: React.SyntheticEvent) => !!(e.target as HTMLElement).closest('[aria-roledescription=sortable]')
function Questions({ type, b, set }: { type: Calendar; b: BookingSettings; set: (patch: Partial<BookingSettings>) => void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const sources = useFieldSources()
  const places = useMemo(() => contactFields(sources).filter(f => !f.filterOnly && !f.mergeOnly && !NOT_HERE.includes(f.path)), [sources])
  const patch = (id: string, change: Partial<BookingField>) => set({ fields: b.fields.map(f => (f.id === id ? { ...f, ...change } : f)) })
  const remove = (field: BookingField) => {
    const before = b.fields
    set({ fields: before.filter(f => f.id !== field.id) })
    toast('Question removed', { description: field.label, action: { label: 'Undo', onClick: () => set({ fields: before }) } })
  }
  const add = () => {
    const id = `q${Math.random().toString(36).slice(2, 8)}`
    set({ fields: [...b.fields, { id, label: 'Your question', type: 'text', required: false }] })
    setOpenId(id)
  }
  // A phone call needs a number, whatever the questions are.
  const asked = bookingFields(b.fields, type.locationType), extra = asked.length > b.fields.length, must = type.locationType === 'phone' ? asked.find(f => f.type === 'phone')?.id : undefined
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-end justify-between gap-3"><div><h3 className="font-medium">Questions</h3><p className="text-[13px] text-muted-foreground">Name and email are always asked.</p></div><Button variant="outline" size="sm" onClick={add} disabled={b.fields.length >= 20}><Plus />Add question</Button></div>
      {extra && <p className="rounded-lg border border-dashed px-3.5 py-2 text-[13px] text-muted-foreground">A phone number is asked too, because this is a phone call.</p>}
      {b.fields.length > 0 && (
        <SortableList ids={b.fields.map(f => f.id)} onReorder={ids => set({ fields: ids.map(id => b.fields.find(f => f.id === id)!) })}>
          {/* Rows only find their new place when all of them are the same height. */}
          <div className="divide-y rounded-lg border" onPointerDownCapture={e => { if (onHandle(e)) setOpenId(null) }} onKeyDownCapture={e => { if (e.key === ' ' && onHandle(e)) setOpenId(null) }}>
            {b.fields.map(f => (
              <SortableRow key={f.id} id={f.id} label={f.label} className="items-start gap-1 px-1.5 py-1.5 [&>button]:mt-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <button type="button" aria-expanded={openId === f.id} onClick={() => setOpenId(openId === f.id ? null : f.id)} className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="truncate">{f.label}</span><span className="ml-auto shrink-0 text-[13px] text-muted-foreground">{KINDS[f.type]}{f.required || f.id === must ? ', required' : ''}</span><ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', openId === f.id && 'rotate-180')} />
                    </button>
                    <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Remove ${f.label}`} title="Remove" onClick={() => remove(f)}><Trash2 /></Button>
                  </div>
                  {openId === f.id && <Question f={f} places={places} forced={f.id === must} onChange={change => patch(f.id, change)} />}
                </div>
              </SortableRow>
            ))}
          </div>
        </SortableList>
      )}
      {phoneQuestion(asked) && <TextBoxes />}
    </div>
  )
}
/** The boxes come with the phone number by themselves, so there is only something to say about them. */
function TextBoxes() {
  const { data } = useWidget(), words = 'text-brand underline-offset-4 hover:underline'
  if (!data || data.onBooking === 'no_phone') return null
  return <p className="text-[13px] text-pretty text-muted-foreground">{data.onBooking === 'asks' ? <>With the phone number come two empty boxes to agree to texts. Reminders by text only go to people who tick one. <Link to="/settings/widget" className={words}>Change the words</Link></> : <>People cannot agree to texts here yet, so they get no reminders by text. Add <Link to="/settings/business#businessName" className={words}>the name of your business</Link> and <Link to="/settings/profile#ownerEmail" className={words}>your email</Link>.</>}</p>
}
function Question({ f, places, forced, onChange }: { f: BookingField; places: FieldDef[]; forced: boolean; onChange: (change: Partial<BookingField>) => void }) {
  const [label, setLabel] = useState(f.label)
  const [options, setOptions] = useState((f.options ?? []).join('\n'))
  useEffect(() => setOptions((f.options ?? []).join('\n')), [f.options])
  const place = places.find(p => p.path === f.saveTo)
  const fresh = useRef(f.label === 'Your question')
  return (
    <div className="flex flex-col gap-3 px-1.5 pt-1 pb-2.5">
      <Stack label="Question">{id => <Input id={id} autoFocus={fresh.current} onFocus={e => { if (fresh.current) { e.currentTarget.select(); fresh.current = false } }} maxLength={300} value={label} onChange={e => setLabel(e.target.value)} onKeyDown={blurOnEnter} onBlur={() => { if (!label.trim()) setLabel(f.label); else if (label.trim() !== f.label) onChange({ label: label.trim() }) }} />}</Stack>
      <Stack label="Answer">{id => (
        <Select value={f.type} onValueChange={v => { const type = v as BookingField['type']; onChange({ type, ...(type === 'select' && !f.options?.length && { options: ['Yes', 'No'] }), ...(place && !FITS[type].includes(place.kind) && { saveTo: undefined }) }) }}>
          <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(KINDS).map(([k, text]) => <SelectItem key={k} value={k}>{text}</SelectItem>)}</SelectContent>
        </Select>
      )}</Stack>
      {f.type === 'select' && <Stack label="Choices, one per line">{id => <Textarea id={id} rows={3} value={options} onChange={e => setOptions(e.target.value)} onBlur={() => { const list = [...new Set(options.split('\n').map(o => o.trim()).filter(Boolean))]; if (!list.length) setOptions((f.options ?? []).join('\n')); else if (list.join('\n') !== (f.options ?? []).join('\n')) onChange({ options: list }) }} />}</Stack>}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <label className="flex items-center gap-2.5"><Switch size="sm" checked={f.required || forced} disabled={forced} onCheckedChange={required => onChange({ required })} />They have to answer</label>
        <div className="flex items-center gap-1">
          <FieldSelect fields={places.filter(p => FITS[f.type].includes(p.kind))} onSelect={p => onChange({ saveTo: p.path, ...(f.type === 'select' && p.kind === 'select' && p.options && { options: p.options.map(o => o.label) }) })}>
            <Button variant="ghost" size="sm" className={cn('font-normal', !place && 'text-muted-foreground')}>{place ? `Saved to ${place.label}` : 'Also save to a field'}<ChevronDown /></Button>
          </FieldSelect>
          {f.saveTo && <Button variant="ghost" size="icon-xs" aria-label="Do not save to a field" title="Do not save to a field" onClick={() => onChange({ saveTo: undefined })}><X /></Button>}
        </div>
      </div>
    </div>
  )
}

// ---- What happens here ----

function InCrm({ b, set }: { b: BookingSettings; set: (patch: Partial<BookingSettings>) => void }) {
  const { data: tags = [] } = useTags()
  const { data: pipelines = [] } = usePipelines()
  const chosen = tags.filter(t => b.tagIds.includes(t.id)), stage = b.opportunity && pipelines.some(p => p.stages.some(s => s.id === b.opportunity!.stageId)) ? b.opportunity.stageId : 'none'
  return (
    <div className="flex flex-col gap-2">
      <div><h3 className="font-medium">When someone books</h3><p className="text-[13px] text-pretty text-muted-foreground">New people are added as leads. Automations that start with "Appointment booked" start too.</p></div>
      <div className="flex flex-col divide-y rounded-lg border">
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-2.5"><span className="mr-2 font-medium">Add tags</span>{chosen.map(t => <TagBadge key={t.id} tag={t} onRemove={() => set({ tagIds: b.tagIds.filter(x => x !== t.id) })} />)}<TagPicker value={b.tagIds} onChange={tagIds => set({ tagIds })} /></div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3.5 py-2.5">
          <span className="font-medium">Add an opportunity</span>
          <Select value={stage} onValueChange={v => { const p = pipelines.find(x => x.stages.some(s => s.id === v)); set({ opportunity: p ? { pipelineId: p.id, stageId: v } : null }) }}>
            <SelectTrigger aria-label="Add an opportunity" className="max-w-56"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="none">No</SelectItem>{pipelines.map(p => <SelectGroup key={p.id}><SelectLabel>{p.name}</SelectLabel>{p.stages.map(s => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectGroup>)}</SelectContent>
          </Select>
        </div>
      </div>
    </div>
  )
}

// ---- Preview ----

/** Part of the setup, so whoever only has a page of their own does not get it. */
export const useWidget = () => useQuery({ queryKey: ['settings', 'widget'], queryFn: () => api.get<WidgetView>('/widget'), enabled: useMe()?.rights.setup !== false })

const SHOW = [['pick', 'Times'], ['form', 'Questions'], ['done', 'Booked']] as const
/** The real page, next to its settings. A new version loads behind the one on screen, so it never goes blank. */
function Preview({ type }: { type: Calendar }) {
  const [show, setShow] = useState<string>('pick')
  const { data: rules } = useBookingRules()
  const { data: account } = useAccount(), { data: widget } = useWidget()
  const version = useMemo(() => JSON.stringify([type, rules, account?.businessName, account?.ownerName, account?.timezone, widget?.onBooking, widget?.texts]), [type, rules, account, widget])
  const src = at(`/api/calendars/${type.id}/preview?show=${show}`)
  const [frames, setFrames] = useState<{ key: number; src: string; loaded: boolean }[]>([])
  const last = useRef(0)
  useEffect(() => { setFrames(old => [...old.filter(f => f.loaded).slice(-1), { key: ++last.current, src: `${src}&v=${last.current}`, loaded: false }]) }, [src, version])
  const loaded = (key: number) => setFrames(old => old.filter(f => f.key >= key).map(f => (f.key === key ? { ...f, loaded: true } : f)))
  return (
    <div className="hidden min-w-0 border-l bg-muted/40 lg:block">
      <div className="sticky top-10 flex h-[calc(100dvh-6.5rem)] flex-col gap-3 p-4">
        <div className="flex items-center justify-between">
          <ToggleGroup type="single" variant="outline" size="sm" value={show} onValueChange={v => { if (v) setShow(v) }} aria-label="Show in the preview" className="bg-background">{SHOW.map(([k, text]) => <ToggleGroupItem key={k} value={k} className="font-normal data-[state=on]:font-medium">{text}</ToggleGroupItem>)}</ToggleGroup>
          <Button variant="ghost" size="icon-sm" aria-label="Open the preview in a new tab" title="See it large" asChild><a href={src} target="_blank" rel="noreferrer"><Monitor /></a></Button>
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border bg-background">
          {!frames.some(f => f.loaded) && <div className="flex flex-col gap-4 p-5"><Skeleton className="h-4 w-28" /><Skeleton className="h-6 w-44" /><Skeleton className="h-64" /></div>}
          {frames.map(f => <iframe key={f.key} title="Preview of the booking page" src={f.src} sandbox="allow-scripts allow-popups allow-forms" onLoad={() => loaded(f.key)} className={cn('absolute inset-0 size-full', !f.loaded && 'invisible')} />)}
        </div>
      </div>
    </div>
  )
}
