import { format } from 'date-fns'
import { Check, ChevronDown, ChevronsUpDown, Search, Split, UserRound, UsersRound, X } from 'lucide-react'
import { useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import type { MemberLite, Share, Shares, Whose } from '@shared/team'
import { byName, fold, hasWords } from '@shared/words'
import { Fit, waysToSay } from '@/components/app/multi-select'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { initials } from '@/lib/format'
import { at } from '@/lib/place'
import { useMe, usePref, useTeam, useTeamOrMe } from '@/lib/queries'
import { cn } from '@/lib/utils'

/** From nine on there is a search box, and the ones chosen last come first. */
const FEW = 8
const first = (name: string) => name.split(' ')[0]
const gone = (p: MemberLite) => p.status === 'left' || p.status === 'leaving'
/** How to call people. `callIt`: "You", or the first name, with a letter more when two share it. `nameOf`: the whole name. Who is gone from the team keeps theirs. */
export const usePeople = () => peopleOf(useTeam())
export const useAssignees = () => peopleOf(useTeamOrMe())
function peopleOf(team: MemberLite[]) {
  const me = team[0], by = (id: string | null | undefined) => team.find(p => p.id === id)
  const short = (p: MemberLite) => (team.filter(x => first(x.name) === first(p.name)).length > 1 && p.name.includes(' ') ? `${first(p.name)} ${p.name.split(' ').at(-1)![0]}.` : first(p.name))
  return { team, by, me, nameOf: (id: string | null | undefined) => by(id)?.name ?? '', callIt: (id: string | null | undefined) => { const p = by(id); return !p ? '' : p.id === me.id ? 'You' : short(p) } }
}

/** The circle itself. Without a person it is nobody, a dashed one. */
export function Face({ person: p, className, ...said }: { person: MemberLite | undefined } & ComponentProps<'span'>) {
  const [lost, setLost] = useState<string | null>(null)
  if (!p) return <span aria-hidden {...said} className={cn('grid size-5 shrink-0 place-items-center rounded-full border border-dashed border-muted-foreground/50 text-muted-foreground', className)}><UserRound className="size-[55%]" /></span>
  return (
    <span aria-hidden {...said} className={cn('@container grid size-5 shrink-0 place-items-center overflow-hidden rounded-full leading-none font-semibold tracking-tight text-white', gone(p) && 'grayscale', className)} style={{ background: gone(p) ? '#64748B' : p.color }}>
      {p.photoId && p.photoId !== lost ? <img src={at(`/api/files/${p.photoId}/content`)} alt="" onError={() => setLost(p.photoId)} className="size-full object-cover" /> : <span className="text-[45cqw]">{initials(p.name || 'You')}</span>}
    </span>
  )
}
/** `id` null: nobody. Without the name next to it, the name is said to a screen reader and on pointing (`alone`). 20 px in lists, `size-6` on cards, `size-8` on the Team page, `size-11` in a sheet. */
export function PersonAvatar({ id, alone, className }: { id: string | null | undefined; alone?: boolean; className?: string }) {
  const { team, by } = useAssignees(), p = by(id), said = p?.name ?? 'Unassigned'
  if (!team.length) return null
  return <Face person={p} className={className} {...(alone && { 'aria-hidden': undefined, role: 'img', 'aria-label': said, title: said })} />
}
/** Face and name, as they stand in a table or a line. `full` has the whole name. */
export function PersonName({ id, full, empty = null, className }: { id: string | null | undefined; full?: boolean; empty?: ReactNode; className?: string }) {
  const { team, by, callIt } = useAssignees(), p = by(id)
  if (!team.length) return null
  return p ? <span className={cn('flex min-w-0 items-center gap-2', className)}><PersonAvatar id={p.id} /><span className="truncate">{full && callIt(p.id) !== 'You' ? p.name : callIt(p.id)}</span></span> : <>{empty}</>
}

/** What stands behind a name, only when it matters for choosing somebody. */
const aside = (p: MemberLite) => (p.status === 'invited' ? 'Not joined yet' : p.status === 'paused' ? 'Paused' : gone(p) ? 'Left' : p.away ? (p.awayUntil ? `Away until ${format(p.awayUntil, 'MMM d')}` : 'Away') : null)
/** Whoever can be given something. Paused and gone are not in it, except for looking back (`past`). You first, then by name. */
export const choices = (team: MemberLite[], without?: string, past = false) => team.filter((p, i) => p.id !== without && (!i || past || p.status === 'active' || p.status === 'invited')).map((p, i) => ({ ...p, label: i ? p.name : 'You' })).sort((a, b) => Number(b.label === 'You') - Number(a.label === 'You') || byName(a.name, b.name))
type Choice = ReturnType<typeof choices>[number]

const pressed = (e: KeyboardEvent) => { if (e.key === 'Enter') e.stopPropagation() }
/** The one list of teammates. In a picker of its own, or inside something bigger. */
function PeopleList({ people, on, onPick, top, bottom, everybody }: { people: Choice[]; on: (id: string) => boolean; onPick: (id: string) => void; top?: ReactNode; bottom?: ReactNode; /** All of them are in it because everybody is. */ everybody?: boolean }) {
  const long = people.length > FEW, [last] = usePref<string[]>('last_people', []), recent = long ? last.map(id => people.find(p => p.id === id)).filter(p => p != null) : [], [active, setActive] = useState('')
  const row = (p: Choice, at = '') => (
    <CommandItem key={p.id + at} value={p.id + at} keywords={[p.name, p.label]} aria-checked={on(p.id)} className="max-sm:h-11" onSelect={() => onPick(p.id)}>
      <Face person={p} /><span className="min-w-0 truncate">{p.label}</span>{aside(p) && <span className="shrink-0 text-xs text-muted-foreground">{aside(p)}</span>}
      {on(p.id) && <Check className={cn('ml-auto text-foreground', everybody && 'opacity-40')} />}
    </CommandItem>
  )
  return (
    <Command
      value={active} onValueChange={setActive} className="min-h-0 outline-none" filter={(_, words, names) => Number(hasWords(names!.join(' '), words))}
      // A short list has no box to type in. A letter still jumps to a name.
      onKeyDown={e => { if (long || e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return; const hits = people.filter(p => fold(p.name).startsWith(fold(e.key))), next = hits[(hits.findIndex(p => p.id === active) + 1) % hits.length]; if (next) { e.preventDefault(); setActive(next.id) } }}
    >
      {long && <CommandInput autoFocus placeholder="Find a teammate" />}
      {top && <div onKeyDown={pressed}>{top}</div>}
      <CommandList className="min-h-0">
        <CommandEmpty>Nobody found</CommandEmpty>
        {long ? <><CommandGroup>{people.slice(0, 1).map(p => row(p))}</CommandGroup>{recent.length > 0 && <CommandGroup heading="Last chosen">{recent.map(p => row(p, ' last'))}</CommandGroup>}<CommandGroup heading="Everybody">{people.slice(1).map(p => row(p))}</CommandGroup></> : <CommandGroup>{people.map(p => row(p))}</CommandGroup>}
      </CommandList>
      {bottom && <div onKeyDown={pressed}>{bottom}</div>}
    </Command>
  )
}
/** Without a search box the list itself takes the keys. */
const focusList = (e: Event) => { const box = e.currentTarget as HTMLElement; if (!box.querySelector('[cmdk-input]')) { e.preventDefault(); box.querySelector<HTMLElement>('[cmdk-root]')?.focus() } }
/** The three chosen last, for the next time. */
function useLast() {
  const [last, save] = usePref<string[]>('last_people', [])
  return (id: string) => { if (last[0] !== id) save([id, ...last.filter(x => x !== id)].slice(0, 3)) }
}

type PickerProps = {
  value: string | null | undefined
  /** Null is nobody. It is saved and closed with one click. */
  onChange: (id: string | null) => void
  /** Offers "Share out between several" and opens whatever does that. */
  onShare?: () => void
  /** Whether nobody can be chosen, and what that is called here. */
  nobody?: string | false
  /** Whoever cannot be chosen, because it is about them. */
  without?: string
  /** It only looks back, so whoever is paused or left can be chosen too. */
  past?: boolean
  /** Below the names, such as "Also their opportunities and tasks". */
  foot?: ReactNode
  /** What opens it. Left out, it is a field like any other. */
  children?: ReactNode
  /** For a key that opens it, such as A. */
  open?: boolean; onOpenChange?: (open: boolean) => void
  placeholder?: string; className?: string; align?: 'start' | 'center' | 'end'; side?: 'top' | 'bottom'; 'aria-label'?: string
}
/** One list to choose somebody, everywhere the same. */
export function PersonPicker({ value, onChange, onShare, nobody = 'Nobody', without, past, foot, children, open: held, onOpenChange, placeholder = 'Choose a teammate', className, align = 'start', side, 'aria-label': label }: PickerProps) {
  const team = useTeamOrMe(), chosen = team.find(p => p.id === value), [free, setFree] = useState(false), open = held ?? free, setOpen = (o: boolean) => { setFree(o); onOpenChange?.(o) }, remember = useLast()
  if (!team.length) return null
  const pick = (id: string | null) => { setOpen(false); if (id && id !== team[0].id) remember(id); onChange(id) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {children ?? (
          <Button type="button" variant="outline" role="combobox" aria-label={label} className={cn('w-full justify-between font-normal', !chosen && 'text-muted-foreground', className)}>
            {chosen ? <span className="flex min-w-0 items-center gap-2"><Face person={chosen} /><span className="truncate">{chosen === team[0] ? 'You' : chosen.name}</span></span> : <span className="flex min-w-0 items-center gap-2">{value === null && nobody ? <Face person={undefined} /> : <UserRound />}<span className="truncate">{value === null && nobody ? nobody : placeholder}</span></span>}<ChevronsUpDown className="opacity-50" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align={align} side={side} collisionPadding={8} className="flex max-h-(--radix-popover-content-available-height) w-64 flex-col p-0" onOpenAutoFocus={focusList}>
        <PeopleList
          people={choices(team, without, past)} on={id => id === value} onPick={pick}
          // Outside what scrolls, so these two never go out of sight.
          bottom={(onShare || nobody || foot) && <>
            {(onShare || nobody) && <div className="border-t p-1">
              {onShare && <Button variant="ghost" size="sm" className="w-full justify-start gap-2 px-1.5 font-normal has-[>svg]:px-1.5 max-sm:h-11" onClick={() => { setOpen(false); onShare() }}><span className="grid size-5 shrink-0 place-items-center"><Split className="text-muted-foreground" /></span>Share out between several</Button>}
              {nobody && <Button variant="ghost" size="sm" className="w-full justify-start gap-2 px-1.5 font-normal has-[>svg]:px-1.5 max-sm:h-11" onClick={() => pick(null)}><Face person={undefined} />{nobody}{value === null && <Check className="ml-auto" />}</Button>}
            </div>}
            {foot && <div className="border-t p-3">{foot}</div>}
          </>}
        />
      </PopoverContent>
    </Popover>
  )
}

const EVERYBODY = 'Everybody in the team'
/** Several teammates in one field that says who. It stays open while you tick. `everyone` takes in who is new by itself. */
export function PeopleSelect({ value, onChange, everyone = true, without, placeholder = 'Choose teammates', className, 'aria-label': label = 'Teammates' }: { value: string[] | 'everyone'; onChange: (value: string[] | 'everyone') => void; /** Whether everybody can be chosen in one go. */ everyone?: boolean; without?: string; placeholder?: string; className?: string; 'aria-label'?: string }) {
  const { team, by, callIt } = usePeople(), all = value === 'everyone', chosen = all ? [] : value.filter(by)
  if (!team.length) return null
  const toggle = (id: string) => onChange(all ? choices(team, without).map(p => p.id).filter(x => x !== id) : chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id])
  return (
    <Popover modal>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" role="combobox" aria-label={label} className={cn('w-full justify-between font-normal', !all && !chosen.length && 'text-muted-foreground', className)}>
          <Fit ways={waysToSay(all ? [EVERYBODY] : chosen.length ? chosen.map(callIt) : [placeholder])} /><ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="flex max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) min-w-56 flex-col p-0" onOpenAutoFocus={focusList}>
        <PeopleList
          people={choices(team, without)} everybody={all} on={id => all || chosen.includes(id)} onPick={toggle}
          top={everyone && <div className="border-b p-1"><Button variant="ghost" size="sm" aria-pressed={all} className="w-full justify-start gap-2 px-1.5 font-normal has-[>svg]:px-1.5 max-sm:h-11" onClick={() => onChange(all ? [] : 'everyone')}><span className="grid size-5 shrink-0 place-items-center"><UsersRound className="text-muted-foreground" /></span>{EVERYBODY}{all && <Check className="ml-auto" />}</Button></div>}
        />
      </PopoverContent>
    </Popover>
  )
}

/** Whether these are shares in percent somebody set, and not all the same. */
const isSet = (people: Shares) => people !== 'everyone' && people.some(p => p.share !== 1)
/** Evenly, and the rest one each from the top, so they add up to a hundred. */
const even = (ids: string[]): Share[] => ids.map((id, i) => ({ id, share: Math.floor(100 / ids.length) + (i < 100 % ids.length ? 1 : 0) }))
export const sharesAddUp = (people: Shares) => !isSet(people) || (people as Share[]).reduce((n, p) => n + p.share, 0) === 100
/** Who takes part in something that is shared out, and how much each gets. `total`: how many things there are right now, so it says who gets how many. `extra`: what else each of them needs, such as a place. */
export function PeopleShare({ value, onChange, total, shares = true, without, extra, className }: { value: Shares; without?: string; onChange: (people: Shares) => void; total?: number; /** Whether shares can be set at all. */ shares?: boolean; extra?: (person: Share) => ReactNode; className?: string }) {
  const { team, by, callIt } = usePeople(), people = value === 'everyone' ? [] : value.filter(p => by(p.id)), set = isSet(value), sum = people.reduce((n, p) => n + p.share, 0)
  if (!team.length) return null
  const choose = (ids: string[] | 'everyone') => onChange(ids === 'everyone' ? ids : set ? even(ids) : ids.map(id => people.find(p => p.id === id) ?? { id, share: 1 }))
  const gets = (i: number) => Math.floor(total! / people.length) + (i < total! % people.length ? 1 : 0)
  return (
    <div className={cn('space-y-2', className)}>
      <PeopleSelect value={value === 'everyone' ? value : people.map(p => p.id)} without={without} onChange={choose} />
      {people.length > 0 && (set || total !== undefined || extra) && (
        <ul>{people.map((p, i) => (
          <li key={p.id} className="flex min-h-9 items-center gap-2.5">
            <PersonAvatar id={p.id} /><span className="min-w-0 truncate">{callIt(p.id) === 'You' ? 'You' : by(p.id)!.name}</span>
            <span className="ml-auto flex shrink-0 items-center gap-3 tabular-nums">
              {extra?.(p)}
              {set ? <span className="relative"><input type="text" inputMode="numeric" aria-label={`Share of ${by(p.id)!.name} in percent`} value={p.share} onChange={e => { const share = Math.min(100, Number(e.target.value.replace(/\D/g, ''))); onChange(people.map(x => (x.id === p.id ? { ...x, share } : x))) }} className="h-7 w-16 rounded-md border border-input bg-background pr-6 text-right outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-input/30" /><span aria-hidden className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-[13px] text-muted-foreground">%</span></span> : total !== undefined && gets(i)}
              <Button type="button" variant="ghost" size="icon-xs" aria-label={`Take ${by(p.id)!.name} out`} className="-mr-1 text-muted-foreground/70" onClick={() => choose(people.map(x => x.id).filter(id => id !== p.id))}><X /></Button>
            </span>
          </li>
        ))}</ul>
      )}
      {shares && people.length > 1 && (
        <div className="flex items-center justify-between gap-2 text-[13px] text-muted-foreground">
          <span role={set && sum !== 100 ? 'alert' : undefined} className={cn(set && sum !== 100 && 'text-destructive')}>{!set ? (total !== undefined ? 'Shared evenly' : 'They take turns') : sum === 100 ? 'Adds up to 100' : `Adds up to ${sum}, not 100`}</span>
          <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[13px] text-foreground" onClick={() => onChange(set ? people.map(p => ({ ...p, share: 1 })) : even(people.map(p => p.id)).map((s, i) => ({ ...people[i], ...s })))}>{set ? 'The same for everyone' : 'Set shares'}</Button>
        </div>
      )}
    </div>
  )
}

export const WHOSE = { both: 'Mine and unassigned', me: 'Mine', none: 'Unassigned', all: "Everyone's" } as const
/** One menu for whose things a screen shows, next to its title. Goes with `useWhose` in lib/queries.ts. Whoever only sees their own has none of it. */
export function PersonFilter({ value, onChange, title, className }: { value: Whose; onChange: (value: Whose) => void; /** It is the title of the screen itself, as in Conversations. */ title?: boolean; className?: string }) {
  const me = useMe(), { team, by, callIt } = useAssignees(), [finding, setFinding] = useState(false), find = useRef(false), [last] = usePref<string[]>('last_people', []), remember = useLast()
  if (!me || !team.length || me.sees === 'own') return null
  const others = choices(team).slice(1), long = team.length > FEW, person = by(value), limited = me.sees !== 'all'
  // Somebody who left is only here while the screen still shows theirs.
  const shown = limited ? [] : (long ? last.map(id => others.find(p => p.id === id)).filter(p => p != null) : others), rest = person && !limited && person.id !== me.id && !shown.some(p => p.id === value) ? [person] : []
  const choose = (v: string) => { if (by(v)) remember(v); onChange(v) }
  const face = person ? <PersonAvatar id={person.id} /> : value === 'all' ? <UsersRound className="sm:hidden" /> : <PersonAvatar id={value === 'none' ? null : me.id} className="sm:hidden" />
  return (
    <span className="relative inline-flex min-w-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" aria-label={`Whose: ${person ? person.name : WHOSE[value as keyof typeof WHOSE]}`} className={cn('min-w-0 shrink gap-1.5 px-2', title ? 'text-base font-semibold' : '-ml-1 h-7 font-normal text-muted-foreground', className)}>
            {(!title || person) && face}<span className={cn('truncate', !title && 'max-sm:hidden')}>{person ? callIt(person.id) : WHOSE[value as keyof typeof WHOSE]}</span><ChevronDown className={cn('size-3.5', !title && 'max-sm:hidden')} />
          </Button>
        </DropdownMenuTrigger>
        {/* Only once the menu is gone, because it gives the keys back to its button and that would close the search right away. */}
        <DropdownMenuContent align="start" className="w-56" onCloseAutoFocus={e => { if (find.current) { e.preventDefault(); find.current = false; setFinding(true) } }}>
          <DropdownMenuRadioGroup value={value} onValueChange={choose}>
            {Object.entries(WHOSE).filter(([k]) => (k !== 'all' || !limited) && (k !== 'both' || !me.alone)).map(([k, label]) => <DropdownMenuRadioItem key={k} value={k}>{label}</DropdownMenuRadioItem>)}
            {shown.length + rest.length > 0 && <DropdownMenuSeparator />}
            {[...rest, ...shown].map(p => <DropdownMenuRadioItem key={p.id} value={p.id}><PersonAvatar id={p.id} />{p.name}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
          {long && !limited && <><DropdownMenuSeparator /><DropdownMenuItem inset onSelect={() => { find.current = true }}><Search />Find a teammate</DropdownMenuItem></>}
        </DropdownMenuContent>
      </DropdownMenu>
      {long && <PersonPicker value={person?.id} nobody={false} open={finding} onOpenChange={setFinding} onChange={id => id && choose(id)}><span aria-hidden className="absolute bottom-0 left-0" /></PersonPicker>}
    </span>
  )
}
