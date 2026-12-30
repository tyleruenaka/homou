import { ArrowUpRight, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Facts } from '@shared/sites'
import { slug } from '@shared/slug'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { useForms } from '@/features/forms/data'
import { showError } from '@/lib/api'
import { useCalendars } from '@/lib/queries'
import { toSite } from '../data'
import { useCanvas, useEditor } from './context'
import { FormChoice } from './form-choice'
import { nameOf } from './names'
import { uploadPicture } from './pictures'

const WAYS = [['none', 'Nothing'], ['page', 'A page of this website'], ['section', 'A section on this page'], ['call', 'Call you'], ['email', 'Email you'], ['form', 'Open a form'], ['book', 'Book a time'], ['chat', 'Open the chat'], ['web', 'A web address'], ['file', 'A file']] as const
type Way = (typeof WAYS)[number][0]
const wayOf = (href: string, here: string, paths: string[], files: string[]): Way => (!href ? 'none' : href === '#chat' ? 'chat' : href.startsWith('#form-') ? 'form' : href.startsWith('#') || href.startsWith(`${here}#`) ? 'section' : href.startsWith('tel:') ? 'call' : href.startsWith('mailto:') ? 'email' : href.startsWith('/_homou/b/') ? 'book' : files.includes(href) ? 'file' : paths.includes(href.split('#')[0]) || href.startsWith('/') ? 'page' : 'web')
const idFor = (text: string) => slug(text).split('-').slice(0, 4).join('-') || 'section'

const dial = (phone: string) => `tel:${phone.replace(/[^+\d]/g, '')}`
export const linkTo = (href: string, { phone, email }: Facts): Record<string, string | null> => ({ href: href || null, 'data-fact': phone && href === dial(phone) ? 'phone' : email && href === `mailto:${email}` ? 'email' : null })

export function LinkFields({ value, onChange }: { value: string; onChange: (href: string) => void }) {
  const { site, canvas, page } = useEditor(), { selected } = useCanvas(canvas), everywhere = !!selected && ['header', 'footer'].includes(canvas.numberOf(selected)), { data: forms } = useForms(), { data: calendars } = useCalendars(), files = site.files.filter(f => f.path.startsWith('/media/')).map(f => f.path)
  const [way, setWay] = useState<Way>(() => wayOf(value, page.path, site.pages.map(p => p.path), files)), [text, setText] = useState(value === dial(site.facts.phone) ? site.facts.phone : value.replace(/^(tel|mailto):/, '')), pick = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false)
  const sections = canvas.sections().filter(c => canvas.attr(c, 'data-code') === undefined)
  const choose = (next: Way) => {
    setWay(next)
    if (next === 'none') onChange('')
    if (next === 'chat') onChange('#chat')
    if (next === 'call') { setText(site.facts.phone); if (site.facts.phone) onChange(dial(site.facts.phone)) }
    if (next === 'email') { setText(site.facts.email); if (site.facts.email) onChange(`mailto:${site.facts.email}`) }
    if (next === 'web') setText(value.startsWith('http') ? value : '')
    if (next === 'form' && forms?.length === 1) onChange(`#form-${forms[0].id}`)
    if (next === 'book' && calendars?.length === 1) onChange(`/_homou/b/${calendars[0].slug}`)
  }
  const save = () => {
    const typed = text.trim()
    if (!typed) return
    if (way === 'call') onChange(dial(typed))
    if (way === 'email') onChange(`mailto:${typed}`)
    if (way === 'web') onChange(/^[a-z]+:|^[/#]/i.test(typed) ? typed : `https://${typed}`)
  }
  const list = (label: string, now: string, options: { value: string; label: string }[], onPick: (value: string) => void) => (
    <Select value={options.some(o => o.value === now) ? now : ''} onValueChange={onPick}><SelectTrigger size="sm" aria-label={label} className="w-full"><SelectValue placeholder={label} /></SelectTrigger><SelectContent position="popper">{options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent></Select>
  )
  const toSection = (cid: string) => {
    const c = sections.find(s => s.cid === cid)
    if (!c) return
    let id = canvas.attr(c, 'id')
    if (!id) { const wanted = idFor(nameOf(c).title || nameOf(c).name), taken = sections.map(s => canvas.attr(s, 'id')); id = wanted; for (let n = 2; taken.includes(id); n++) id = `${wanted}-${n}`; canvas.setAttrs(c, { id }) }
    onChange(`${everywhere ? page.path : ''}#${id}`)
  }
  const upload = async (file: File | undefined) => { if (!file) return; setBusy(true); try { onChange((await uploadPicture(site.id, file)).path) } catch (err) { showError(err) } finally { setBusy(false) } }
  return (
    <div className="space-y-2">
      <Select value={way} onValueChange={v => choose(v as Way)}><SelectTrigger size="sm" aria-label="What a click does" className="w-full"><SelectValue /></SelectTrigger><SelectContent position="popper">{WAYS.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent></Select>
      {way === 'page' && list('Choose a page', value.split('#')[0], site.pages.map(p => ({ value: p.path, label: p.name })), onChange)}
      {way === 'section' && list('Choose a section', sections.find(c => value.endsWith(`#${canvas.attr(c, 'id')}`))?.cid ?? '', sections.map(c => ({ value: c.cid, label: nameOf(c).title || nameOf(c).name })), toSection)}
      {way === 'form' && <FormChoice value={value.slice(6)} onPick={id => onChange(`#form-${id}`)} />}
      {way === 'book' && (calendars?.length ? list('Choose a calendar', value.slice(11), calendars.map(c => ({ value: c.slug, label: c.name })), key => onChange(`/_homou/b/${key}`)) : <None to="/settings/calendars" action="Make a calendar">You have no calendar yet.</None>)}
      {way === 'chat' && (site.settings.chat ? <p className="text-xs text-pretty text-muted-foreground">Opens the chat of your website, so people can write to you.</p> : <None to={toSite(site.id, { view: 'settings' })} action="Turn it on">The chat is off for this website.</None>)}
      {way === 'file' && <>
        {files.length > 0 && list('Choose a file', value, files.map(f => ({ value: f, label: f.slice(7) })), onChange)}
        <input ref={pick} type="file" hidden onChange={e => { void upload(e.target.files?.[0]); e.target.value = '' }} />
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => pick.current?.click()}>{busy ? <Spinner /> : <Upload />}Upload a file</Button>
      </>}
      {(way === 'call' || way === 'email' || way === 'web') && <Input aria-label={way === 'call' ? 'Phone number' : way === 'email' ? 'Email address' : 'Web address'} type={way === 'call' ? 'tel' : way === 'email' ? 'email' : 'text'} placeholder={way === 'call' ? '(415) 555-0123' : way === 'email' ? 'name@example.com' : 'https://'} value={text} onChange={e => setText(e.target.value)} onBlur={save} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); save() } }} className="h-8" />}
    </div>
  )
}
const None = ({ to, action, children }: { to: string; action: string; children: string }) => <p className="text-xs text-muted-foreground">{children} <Link to={to} className="inline-flex items-center gap-0.5 text-foreground underline underline-offset-4">{action}<ArrowUpRight className="size-3" /></Link></p>
