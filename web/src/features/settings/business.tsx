import { EditorContent } from '@tiptap/react'
import { Check, ChevronsUpDown, ImagePlus, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { FIRST_ID } from '@shared/team'
import type { AccountSettings } from '@shared/types'
import { FieldInput } from '@/components/app/field-input'
import { Mark } from '@/components/app/logo'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { FormatButtons, useEmailEditor } from '@/features/conversations/email-editor'
import { WriteAbout } from '@/features/ai/write-about'
import { useWanted } from '@/features/needs/ask'
import { api, showError } from '@/lib/api'
import { queryClient, useAccount, useMe, type Account } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { Group } from './group'

type Key = keyof AccountSettings | 'logo'
type Save = (key: Key, value: string) => void
/** Saves one detail at a time and says "Saved" next to it for a moment. */
function useSave() {
  const [saved, setSaved] = useState<Key | null>(null)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const save: Save = (key, value) => {
    const all = ['settings', 'account'], before = queryClient.getQueryData<Account>(all)
    queryClient.setQueryData<Account>(all, old => old && { ...old, [key]: value })
    api.patch('/account', { [key]: value }).then(() => {
      setSaved(key)
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setSaved(null), 2000)
    }, err => { if (before) queryClient.setQueryData<Account>(all, old => old && { ...old, [key]: before[key] }); showError(err) })
  }
  return { saved, save }
}

export function BusinessSettings() {
  const { data: account } = useAccount(), me = useMe()
  const { saved, save } = useSave(), [asked, setAsked] = useState(false)
  if (!account) return <div className="space-y-6"><Skeleton className="h-64" /><Skeleton className="h-48" /></div>
  const text = (key: Key, label: string, kind: 'text' | 'url' | 'longtext' = 'text', more: { hint?: ReactNode; placeholder?: string; className?: string } = {}) => (
    <Row key={key} name={key} label={label} saved={saved === key} hint={more.hint}>{id => <FieldInput id={id} kind={kind} value={account[key]} onChange={v => save(key, v ?? '')} placeholder={more.placeholder} className={more.className} />}</Row>
  )
  return (
    <div className="space-y-8">
      <Group title="Details" description={<>Your business shows up in messages, on calendar invites and on your website.{me?.id === FIRST_ID && <> Your phone number and email are under <Link to="/settings/profile#ownerPhone" className="text-foreground underline underline-offset-4">My profile</Link>.</>}</>}>
        <Row label="Logo" saved={saved === 'logo'} hint="Stands at the top left of the menu.">{id => <Logo id={id} value={account.logo} onChange={v => save('logo', v)} />}</Row>
        <div className="cols-72 mt-4 gap-4">
          {text('businessName', 'Business name')}{text('website', 'Website', 'url', { placeholder: 'https://', hint: asked && !account.website && <span role="alert">Add your website first. AI reads it and writes about your business from it.</span> })}{text('address', 'Address')}
          <Row label="Time zone" saved={saved === 'timezone'}>{id => <TimeZone id={id} value={account.timezone} onChange={v => save('timezone', v)} />}</Row>
          <Row label="Currency" saved={saved === 'currency'}>{id => <Currency id={id} value={account.currency} onChange={v => save('currency', v)} />}</Row>
        </div>
      </Group>
      <Group id="about" title="For AI" description="Read by AI before it writes anything for you. The more it knows, the less you fix.">
        <div className="cols-104 gap-4">
          <div className="min-w-0 space-y-2">
            {text('aboutBusiness', 'About your business', 'longtext', { className: 'min-h-32', placeholder: 'What you do, who you help, what it costs, what makes you different, and anything AI should never promise.' })}
            <WriteAbout website={account.website} value={account.aboutBusiness} onWrite={v => save('aboutBusiness', v)} onNoWebsite={() => { setAsked(true); document.querySelector<HTMLElement>('#website input')?.focus() }} />
          </div>
          {text('aiVoice', 'How you write', 'longtext', { className: 'min-h-32', placeholder: 'For example: short and friendly, first names, no exclamation marks. Paste a message you like as an example.' })}
        </div>
      </Group>
    </div>
  )
}

function Row({ name, label, hint, saved, children }: { /** For links that lead to this one. */ name?: Key; label: string; hint?: ReactNode; saved: boolean; children: (id: string) => ReactNode }) {
  const id = useId(), box = useRef<HTMLDivElement>(null), wanted = useWanted(), { hash } = useLocation(), here = !!name && (wanted === name || hash === `#${name}`)
  useEffect(() => { if (here) box.current?.querySelector<HTMLElement>('input, textarea')?.focus() }, [here])
  return (
    <div ref={box} id={name} className="min-w-0 scroll-mt-28">
      <div className="mb-1.5 flex h-5 items-center gap-2">
        <label htmlFor={id} className="text-[13px] font-medium">{label}</label>
        <span role="status" className={cn('ml-auto flex items-center gap-1 text-xs text-muted-foreground transition-opacity', saved ? 'opacity-100' : 'opacity-0')}>{saved && <><Check className="size-3 text-success" />Saved</>}</span>
      </div>
      {children(id)}
      {hint && <p className="mt-1.5 text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

const opened = (file: File) => createImageBitmap(file).catch(() => { throw new Error('This picture could not be read. Try a JPG or a PNG.') })
async function smallLogo(file: File) {
  const image = await opened(file), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
  for (let scale = Math.min(1, 320 / image.width, 96 / image.height); ; scale *= 0.8) {
    const w = canvas.width = Math.max(1, Math.round(image.width * scale)), h = canvas.height = Math.max(1, Math.round(image.height * scale))
    ctx.drawImage(image, 0, 0, w, h)
    const src = canvas.toDataURL('image/png')
    if (src.length <= 60_000) return src
  }
}
function Logo({ id, value, onChange }: { id: string; value: string; onChange: (src: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="flex items-center gap-3">
      <span className="grid h-14 min-w-14 shrink-0 place-items-center rounded-lg border p-2">{value ? <img src={value} alt="Your logo" className="max-h-9 max-w-36 object-contain" /> : <Mark className="size-7 text-muted-foreground" />}</span>
      <input ref={input} type="file" accept="image/*" hidden aria-label="Logo" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void smallLogo(file).then(onChange, showError) }} />
      <Button id={id} variant="outline" size="sm" onClick={() => input.current?.click()}><ImagePlus />{value ? 'Change logo' : 'Add a logo'}</Button>
      {value && <Button variant="ghost" size="icon-sm" aria-label="Remove the logo" title="Remove the logo" className="-ml-2 text-muted-foreground" onClick={() => onChange('')}><Trash2 /></Button>}
    </div>
  )
}

/** What fits under every email without anybody noticing, also in letters. */
const LIGHT = 12_000
/** A picture as part of the text: at most 160 wide and 80 high, with twice as many dots, so it is sharp on every screen. */
async function smallPicture(file: File) {
  const image = await opened(file), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')!
  for (let scale = Math.min(1, 320 / image.width, 160 / image.height); ; scale *= 0.8) {
    const w = canvas.width = Math.max(1, Math.round(image.width * scale)), h = canvas.height = Math.max(1, Math.round(image.height * scale))
    ctx.drawImage(image, 0, 0, w, h)
    let src = canvas.toDataURL('image/png')
    // A photo is much lighter as a JPG, which has nothing to see through.
    if (src.length > LIGHT) { ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); src = canvas.toDataURL('image/jpeg', 0.85) }
    if (src.length <= LIGHT) return { src, alt: file.name.replace(/\.\w+$/, ''), width: Math.round(Math.min(w, 160, 80 * w / h)) }
  }
}
/** Saves a moment after typing stops, and when leaving the box. */
export function Signature({ value, onSave }: { value: string; onSave: (html: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const latest = useRef({ draft, onSave })
  latest.current = { draft, onSave }
  const commit = () => { if (latest.current.draft !== null) { latest.current.onSave(latest.current.draft); setDraft(null) } }
  useEffect(() => {
    if (draft === null) return
    const t = setTimeout(commit, 1200)
    return () => clearTimeout(t)
  }, [draft])
  useEffect(() => () => { if (latest.current.draft !== null) latest.current.onSave(latest.current.draft) }, [])
  const editor = useEmailEditor({ value: draft ?? value, onChange: setDraft, placeholder: 'Your name, role and phone number', className: 'min-h-28', pictures: true }), file = useRef<HTMLInputElement>(null)
  const add = (picture: File) => void smallPicture(picture).then(attrs => editor.chain().focus().insertContent({ type: 'picture', attrs }).run(), showError)
  return (
    <div onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) commit() }} className="max-w-2xl rounded-md border border-input shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
      <div className="flex items-center gap-0.5 border-b px-1.5 py-1"><FormatButtons editor={editor} /><Button type="button" variant="ghost" size="icon-xs" aria-label="Picture" title="Add a picture, such as your logo" className="text-muted-foreground" onMouseDown={e => e.preventDefault()} onClick={() => file.current?.click()}><ImagePlus className="size-3.5" /></Button></div>
      <input ref={file} type="file" accept="image/*" hidden aria-label="Picture for the signature" onChange={e => { const picture = e.target.files?.[0]; e.target.value = ''; if (picture) add(picture) }} />
      <EditorContent editor={editor} />
    </div>
  )
}

type Option = { value: string; label: string; note?: string }
/** Only what has every typed word in it. Looking for single letters finds Dublin and Lisbon for "berlin". */
const hasWords = (_: string, typed: string, names: string[] = []) => Number(typed.toLowerCase().split(/\s+/).every(w => names.join(' ').toLowerCase().includes(w)))
function PickOne({ id, value, label, options, onChange, search }: { id: string; value: string; label: string; options: Option[]; onChange: (value: string) => void; search: string }) {
  const [open, setOpen] = useState(false), list = useRef<HTMLDivElement>(null)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button id={id} variant="outline" role="combobox" aria-expanded={open} className="w-full justify-between font-normal"><span className="truncate">{label}</span><ChevronsUpDown className="text-muted-foreground" /></Button></PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
        <Command defaultValue={value} filter={hasWords}>
          <CommandInput placeholder={search} onValueChange={() => list.current?.scrollTo({ top: 0 })} />
          <CommandList ref={list}>
            <CommandEmpty>Nothing matches</CommandEmpty>
            <CommandGroup>{options.map(o => <CommandItem key={o.value} value={o.value} keywords={[o.label, o.note ?? '']} onSelect={() => { setOpen(false); if (o.value !== value) onChange(o.value) }}><span className="truncate">{o.label}</span>{o.note && <span className="ml-auto text-xs text-muted-foreground tabular-nums">{o.note}</span>}{o.value === value && <Check className={o.note ? undefined : 'ml-auto'} />}</CommandItem>)}</CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
const zoneName = (zone: string) => zone.replaceAll('_', ' ').replace(/^.*\//, (area: string) => `${area.slice(0, -1).replaceAll('/', ', ')}: `)
const offset = (zone: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts().find(p => p.type === 'timeZoneName')?.value ?? ''
let zones: Option[] | undefined
export function TimeZone({ id, value, onChange }: { id: string; value: string; onChange: (zone: string) => void }) {
  zones ??= Intl.supportedValuesOf('timeZone').map(z => ({ value: z, label: zoneName(z), note: offset(z) }))
  return <PickOne id={id} value={value} label={`${zoneName(value)} (${offset(value)})`} options={zones} onChange={onChange} search="City or region" />
}
const currencyName = new Intl.DisplayNames('en', { type: 'currency' })
const CURRENCIES: Option[] = Intl.supportedValuesOf('currency').map(c => ({ value: c, label: currencyName.of(c) ?? c, note: c }))
export function Currency({ id, value, onChange }: { id: string; value: string; onChange: (currency: string) => void }) {
  return <PickOne id={id} value={value} label={`${currencyName.of(value)} (${value})`} options={CURRENCIES} onChange={onChange} search="Currency" />
}
