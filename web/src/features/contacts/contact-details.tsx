import { Ellipsis, Plus, Star, Trash2, UserRound } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { ContactView, Dnd } from '@shared/types'
import { ContactAvatar } from '@/components/app/contact'
import { TagBadge, TagPicker } from '@/components/app/tags'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { CompanyPicker } from '@/features/opportunities/inputs'
import { GroupRows } from '@/features/projects/groups'
import { ContactLockRow } from './contact-lock'
import { AssignedRow, useFollowersRow, useMay } from '@/features/records/assign'
import { useSheet } from '@/features/records/sheets'
import { phoneText } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useUpdateContact, type ContactPatch } from './data'
import { CopyButton, DetailField, DetailList, DetailRow, FieldFolders, TimezoneRow, useCustomRows } from './detail-fields'
import { AiCallConsent, TextConsent } from './text-consent'

type Save = (patch: ContactPatch) => void
/** `draft` gets every change instead of the server, for someone who is not saved yet. Everything stays where it is once they are. */
type Props = { contact: ContactView; draft?: Save }
const TYPES = { lead: 'Lead', customer: 'Customer', cold: 'Cold lead', other: 'Other' }

/** Avatar, name and what they do. Click the name to change it. `link` makes the name open their page instead. */
export function ContactHead({ contact: c, link, draft, onEnter }: Props & { link?: boolean; onEnter?: () => void }) {
  const { mutate: save } = useUpdateContact(c.id)
  const [editing, setEditing] = useState(false)
  const [first, setFirst] = useState(''), [last, setLast] = useState('')
  const name = useRef<HTMLButtonElement>(null), byKey = useRef(false)
  const start = () => { setFirst(c.firstName); setLast(c.lastName); setEditing(true) }
  const finish = () => { setEditing(false); if (first.trim() !== c.firstName || last.trim() !== c.lastName) save({ firstName: first.trim(), lastName: last.trim() }) }
  // Or the button that comes back would take the same Enter as a click.
  const keys = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); byKey.current = true; finish() } if (e.key === 'Escape') { e.stopPropagation(); byKey.current = true; setEditing(false) } }
  // The boxes are gone after Enter, so the cursor goes back to where it came from.
  useEffect(() => { if (!editing && byKey.current) { byKey.current = false; name.current?.focus() } }, [editing])
  const about = [c.jobTitle, c.companyName].filter(Boolean).join(' at '), line = [c.type === 'cold' && about && 'Cold lead', about].filter(Boolean).join(' · ') || (draft ? 'A name, phone or email is enough' : TYPES[c.type])
  return (
    <div className="flex items-center gap-3">
      {draft && !c.name ? <span className="grid size-11 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground"><UserRound className="size-5" /></span> : <ContactAvatar name={c.name} className="size-11 text-base" />}
      <div className="min-w-0 flex-1">
        {draft ? (
          <input autoFocus data-new-name aria-label="Name" placeholder="Name" autoComplete="off" value={c.name} onChange={e => draft({ name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); onEnter?.() } }}
            className="-mx-1 block w-full rounded bg-transparent px-1 text-[15px] leading-snug font-semibold outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50" />
        ) : editing ? (
          <div className="flex gap-1.5" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) finish() }}>
            <Input autoFocus aria-label="First name" placeholder="First" value={first} onChange={e => setFirst(e.target.value)} onKeyDown={keys} className="h-8 px-2" /><Input aria-label="Last name" placeholder="Last" value={last} onChange={e => setLast(e.target.value)} onKeyDown={keys} className="h-8 px-2" />
          </div>
        ) : link ? <Link to={`/contacts/${c.id}`} className="line-clamp-3 font-semibold underline-offset-4 [overflow-wrap:anywhere] hover:underline">{c.name}</Link> : (
          <button ref={name} type="button" onClick={start} title="Change the name" className="-mx-1 block max-w-full rounded px-1 text-left text-[15px] leading-snug font-semibold [overflow-wrap:anywhere] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50">{c.name}</button>
        )}
        {link && !editing && !c.firstName && !c.lastName && <button type="button" onClick={start} className="block rounded-sm text-[13px] text-brand outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">Add a name</button>}
        {!editing && <p className="line-clamp-2 text-[13px] text-muted-foreground">{line}</p>}
      </div>
    </div>
  )
}
export function ContactTags({ contact: c, draft }: Props) {
  const { mutate } = useUpdateContact(c.id), save = draft ?? mutate, write = useMay()('write')
  const ids = c.tags.map(t => t.id)
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {c.tags.map(t => <TagBadge key={t.id} tag={t} onRemove={write ? () => save({ tags: ids.filter(id => id !== t.id) }) : undefined} />)}
      {write && <TagPicker value={ids} onChange={tags => save({ tags })} onCreate={draft && (name => draft({ tags: [...ids, name] }))}><Button variant="ghost" size="xs" className="text-muted-foreground"><Plus />{c.tags.length ? 'Tag' : 'Add tags'}</Button></TagPicker>}
    </div>
  )
}

/** Main address plus any extra ones. Extra ones still match incoming messages. */
function Addresses({ contact: c, kind, save, draft }: { contact: ContactView; kind: 'email' | 'phone'; save: Save; draft: boolean }) {
  const [adding, setAdding] = useState(false)
  const label = kind === 'email' ? 'Email' : 'Phone', extraKey = kind === 'email' ? 'additionalEmails' : 'additionalPhones'
  const main = c[kind], extras = c[extraKey], text = (v: string | null) => (kind === 'phone' && !draft ? phoneText(v) : v ?? '')
  return (
    <>
      <DetailRow label={label} htmlFor={`detail-${kind}`} action={main && !draft && <><CopyButton text={text(main)} label={`Copy ${kind}`} /><Button type="button" variant="ghost" size="icon-xs" aria-label={`Add another ${kind}`} title={`Add another ${kind}`} className="text-muted-foreground" onClick={() => setAdding(true)}><Plus /></Button></>}>
        <AddressInput id={`detail-${kind}`} kind={kind} value={text(main)} live={draft} onSave={v => save({ [kind]: v || null })} />
      </DetailRow>
      {extras.map(v => (
        <DetailRow key={v} label="" action={
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Options for ${text(v)}`} className="text-muted-foreground"><Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => save({ [kind]: v, [extraKey]: [...extras.filter(x => x !== v), ...(main ? [main] : [])] })}><Star />Make this the main one</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => save({ [extraKey]: extras.filter(x => x !== v) })}><Trash2 />Remove</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }><p className="truncate px-2 py-1.5 text-muted-foreground">{text(v)}</p></DetailRow>
      ))}
      {adding && <DetailRow label=""><AddressInput autoFocus kind={kind} value="" onSave={v => { setAdding(false); if (v) save({ [extraKey]: [...extras, v] }) }} onLeave={() => setAdding(false)} /></DetailRow>}
    </>
  )
}
/** `live` hands on every letter, so someone who is here already is noticed while you type. */
function AddressInput({ id, kind, value, onSave, onLeave, autoFocus, live }: { id?: string; kind: 'email' | 'phone'; value: string; onSave: (v: string) => void; onLeave?: () => void; autoFocus?: boolean; live?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  return <Input id={id} autoFocus={autoFocus} autoComplete="off" aria-label={id ? undefined : `Another ${kind}`} type={kind === 'phone' ? 'tel' : 'email'} placeholder={`Add ${id ? kind : `another ${kind}`}`} value={live ? value : draft ?? value} onChange={e => (live ? onSave(e.target.value) : setDraft(e.target.value))}
    onBlur={() => { const next = draft?.trim(); setDraft(null); if (next !== undefined && next !== value) onSave(next); else onLeave?.() }}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); onLeave?.() } }} />
}

const AI = { suggest: 'Allowed', off: 'Off' }
function Pick<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: Record<T, string>; onChange: (v: T) => void }) {
  return <DetailRow label={label}><Select value={value} onValueChange={v => onChange(v as T)}><SelectTrigger aria-label={label} className="w-full"><SelectValue /></SelectTrigger><SelectContent>{Object.entries<string>(choices).map(([k, text]) => <SelectItem key={k} value={k}>{text}</SelectItem>)}</SelectContent></Select></DetailRow>
}
const BLOCKS = [['sms', 'texts'], ['email', 'emails'], ['call', 'calls']] as const
export const blockedText = (dnd: Dnd) => {
  const on = BLOCKS.filter(([k]) => dnd.all || dnd[k]).map(([, text]) => text)
  return on.length === 3 ? 'Do not contact' : on.length ? `No ${on.join(' or ')}` : null
}

/** Everything known about one person, edited in place. Used on their page, beside conversations and in side sheets. */
export function ContactDetails({ contact: c, draft }: Props) {
  const { mutate } = useUpdateContact(c.id), save = draft ?? mutate, { open } = useSheet(), followers = useFollowersRow(c, !draft)
  const text = (key: 'jobTitle' | 'source' | 'website' | 'address1' | 'city' | 'state' | 'postalCode' | 'country', label: string, kind: 'text' | 'url' = 'text') => ({ id: `detail-${key}`, label, kind, value: c[key], onSave: (v: string | null) => save({ [key]: v }) })
  const custom = useCustomRows('contact', c.custom, v => save({ custom: v }))
  const block = (key: (typeof BLOCKS)[number][0], on: boolean) => { const now = Object.fromEntries(BLOCKS.map(([k]) => [k, k === key ? on : !!(c.dnd.all || c.dnd[k])])); save({ dnd: { all: false, ...now } }) }
  return (
    <div className="space-y-5">
      <div className="space-y-0.5">
        <AssignedRow things={{ what: 'contacts', ids: [c.id], name: c.name }} value={c.assignedId} draft={draft && (assignedId => draft({ assignedId }))} name={`contact:${c.id}`} />
        {followers.row}
        <Addresses contact={c} kind="phone" save={save} draft={!!draft} />
        {!draft && <TextConsent contactId={c.id} known={c.custom.text_consent} name={c.firstName || c.name} phone={c.sample ? null : c.phone} />}
        {!draft && <AiCallConsent contactId={c.id} known={c.custom.ai_call_consent} name={c.firstName || c.name} phone={c.sample ? null : c.phone} />}
        <Addresses contact={c} kind="email" save={save} draft={!!draft} />
        <DetailRow label="Company" action={c.companyId && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => open('company', c.companyId!)}>Open</Button>}><CompanyPicker value={c.companyId} name={c.companyName} onChange={(companyId, companyName) => save({ companyId, companyName })} later={!!draft} /></DetailRow>
        <GroupRows id="detail" projectId={c.projectId} segmentId={c.segmentId} onChange={patch => save(patch)} />
        <Pick label="Type" value={c.type} choices={TYPES} onChange={type => save({ type })} />
        {/* Remounts when the custom fields arrive, so the filled ones show. */}
        <DetailList key={custom.length} open={!!draft} rows={[
          text('jobTitle', 'Job title'), ...custom.filter(r => !r.folder), text('source', 'Source'), text('website', 'Website', 'url'), text('address1', 'Address'), text('city', 'City'), text('state', 'State'), text('postalCode', 'Postal code'), text('country', 'Country'),
          { id: 'detail-dateOfBirth', label: 'Birthday', kind: 'date', value: c.dateOfBirth, onSave: v => save({ dateOfBirth: v }) },
        ]} extra={[...(followers.empty ? [{ id: 'followers', value: null, node: followers.empty }] : []), { id: 'timezone', value: c.timezone, node: <TimezoneRow key="timezone" value={c.timezone} onSave={timezone => save({ timezone })} /> }]} />
        <FieldFolders object="contact" rows={custom} open={!!draft} />
      </div>
      <div className="space-y-1">
        <h3 className="text-xs font-medium text-muted-foreground">Do not contact by</h3>
        <div className="flex gap-4 py-1">
          {BLOCKS.map(([k, label]) => { const on = !!(c.dnd.all || c.dnd[k]); return <label key={k} className={cn('flex items-center gap-1.5 text-[13px] capitalize', on && 'text-destructive')}><Switch size="sm" checked={on} onCheckedChange={v => block(k, v)} className="data-[state=checked]:bg-destructive" />{{ sms: 'Text', email: 'Email', call: 'Call' }[k]}<span className="sr-only">: no {label}</span></label> })}
        </div>
        <Pick label="AI replies" value={c.aiMode} choices={AI} onChange={aiMode => save({ aiMode })} />
        {!draft && <ContactLockRow contactId={c.id} />}
      </div>
    </div>
  )
}
