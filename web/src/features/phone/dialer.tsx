import { useQuery } from '@tanstack/react-query'
import { Grid3x3, Phone } from 'lucide-react'
import parsePhoneNumber from 'libphonenumber-js'
import { useDeferredValue, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { cardLink } from '@shared/connections'
import { ContactAvatar } from '@/components/app/contact'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { NeedsLine } from '@/features/needs/line'
import { phoneText } from '@/lib/format'
import { BLUEBOX, useConnections, useContactSearch } from '@/lib/queries'
import { CallLine, LogFilters, useCallLog } from './call-log'
import { Keypad } from './keypad'
import { FromMenu, useFromNumber, useNumberName } from './numbers'
import { usePhone, type DialTarget } from './phone-provider'

/** So many people at most, so that the calls below them can be seen. */
const FEW = 6
/** Whom to call, and every call there was. `refused` says why the last number could not be called. `onLeave`: something else needs the room, which this would lie on top of. */
export function Dialer({ online, refused, onType, onLeave }: { online: boolean; refused: string | null; onType: () => void; onLeave: () => void }) {
  const { call } = usePhone()
  const line = useConnections().data?.phone, { data: bluebox } = useQuery(BLUEBOX), hasBluebox = !!bluebox?.on && bluebox.here, both = hasBluebox && !!line?.connected, [chosen, setChosen] = useState<boolean>(), throughBluebox = hasBluebox && (!line?.connected || (chosen ?? !!line.bluebox))
  const [text, setRaw] = useState('')
  const setText = (next: string) => { setRaw(next); onType() }
  const [keypad, setKeypad] = useState(false)
  const typed = /^[\d\s()+.*#-]+$/.test(text.trim()) ? parsePhoneNumber(text, 'US') : undefined
  const number = typed?.isPossible() || /^(911|112|988)$/.test(text.trim()) ? typed?.number ?? text.trim() : null
  const people = useContactSearch(text.trim()).data?.rows.filter(c => c.phone) ?? []
  const { me } = usePeople(), name = useNumberName(), log = useCallLog(useDeferredValue(text.trim()))
  const found: { id: string; target: DialTarget }[] = text.trim() ? [...(number && !people.some(p => p.phone === number) ? [{ id: 'number', target: { phone: number } }] : []), ...people.slice(0, FEW).map(p => ({ id: p.id, target: { phone: p.phone!, contactId: p.id, name: p.name } }))] : []
  const options = [...found, ...log.calls.map(c => ({ id: c.id, target: { phone: c.phone, contactId: c.contactId || null } as DialTarget }))]
  // Results arrive after typing, so point Enter at the first one each time.
  const [active, setActive] = useState('')
  const ids = options.map(o => o.id).join()
  useEffect(() => setActive(ids.split(',')[0]), [ids])
  const input = useRef<HTMLInputElement>(null)
  // The number the highlighted person would see, until another one is picked.
  const [picked, setPicked] = useState<string>()
  const { number: from, choices } = useFromNumber(options.find(o => o.id === active)?.target.contactId ?? null, 'voice', picked), dial = (target: DialTarget) => call({ ...target, from: throughBluebox ? undefined : picked, provider: throughBluebox ? 'bluebox' : line?.connected ? 'twilio' : undefined })
  return (
    <Command shouldFilter={false} value={active} onValueChange={setActive} className="h-auto bg-transparent">
      <CommandInput ref={input} autoFocus placeholder="Name or number" value={text} onValueChange={setText} />
      {refused && <p role="alert" className="border-b px-4 py-2.5 text-[13px] text-pretty text-destructive">{refused}</p>}
      {keypad && <div className="border-b p-3"><Keypad onPress={d => setText(text + d)} /></div>}
      <LogFilters filters={log.filters} onClosed={() => input.current?.focus()} />
      <CommandList className="h-96 max-h-[50svh]">
        {!options.length && !log.isPending && <p className="px-6 py-10 text-center text-pretty text-muted-foreground">{text.trim() ? 'Nobody and no call matches.' : log.narrowed ? 'No calls here.' : 'Type a name or a number to call. Every call shows up here afterwards.'}</p>}
        {found.length > 0 && (
          <CommandGroup heading="Call">
            {found.map(({ id, target }) => (
              <CommandItem key={id} value={id} className="group/row" onSelect={() => dial(target)}>
                {target.name ? <ContactAvatar name={target.name} className="size-7" /> : <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted"><Phone /></span>}
                <span className="min-w-0 flex-1"><span className="block truncate">{target.name ?? `Call ${phoneText(target.phone)}`}</span>{target.name && <span className="block truncate text-xs text-muted-foreground">{target.name === phoneText(target.phone) ? 'Not named yet' : phoneText(target.phone)}</span>}</span>
                <Phone className="hidden text-foreground group-data-[selected=true]/row:block" />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {log.calls.length > 0 && <CommandGroup heading={text.trim() ? 'Calls' : undefined}>{log.calls.map(c => <CallLine key={c.id} call={c} onCall={dial} />)}</CommandGroup>}
        {log.more && <div className="flex justify-center pb-2"><Button type="button" variant="ghost" size="xs" onClick={log.more}>Show older calls</Button></div>}
      </CommandList>
      <div className="flex items-center gap-2 border-t py-1.5 pr-1.5 pl-4">
        <div className="flex min-w-0 flex-1 items-center text-[13px] text-muted-foreground">
          {throughBluebox ? <span className="py-1">{bluebox.problem ? <>{bluebox.problem} <Link to={cardLink('bluebox')} onClick={onLeave} className="text-foreground underline underline-offset-4">See what to do</Link></> : bluebox.mode === 'Rehearsal' ? 'Bluebox is ready to practice. Nobody is really called.' : 'Bluebox is ready. One click starts the AI call.'}</span> : !line ? null : !line.connected ? <span className="flex flex-wrap items-center gap-x-1.5">No phone line yet. <span className="flex" onClick={onLeave}><NeedsLine name="calls" /></span></span> : !online ? 'Reconnecting. Calls do not ring here right now.' : choices.length ? <><span className="shrink-0 pr-0.5">Calling from</span><FromMenu prefix="Calling from" side="top" number={from} choices={choices} onChange={setPicked} onClosed={() => input.current?.focus()} className="px-1.5 text-[13px] text-foreground" /></> : !me ? `Calling from ${phoneText(line.number)}` : from ? `Calling from ${name(from).replace(/^Your/, 'your')}` : 'You have no number to call from. Ask an admin.'}
        </div>
        {both && <Button variant="ghost" size="xs" onClick={() => { setChosen(!throughBluebox); input.current?.focus() }}>{throughBluebox ? 'Use your number' : 'Use Bluebox'}</Button>}
        <Button variant={keypad ? 'secondary' : 'ghost'} size="icon-sm" aria-label="Keypad" aria-expanded={keypad} onClick={() => setKeypad(!keypad)}><Grid3x3 /></Button>
      </div>
    </Command>
  )
}
