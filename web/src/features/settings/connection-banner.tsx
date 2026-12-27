import { useQuery } from '@tanstack/react-query'
import { CircleAlert, X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router'
import { toast } from 'sonner'
import { CARDS, cardLink, MY_ACCOUNT, type Fix } from '@shared/connections'
import { Button } from '@/components/ui/button'
import { trip } from '@/features/needs/ask'
import { useOnline } from '@/features/needs/sleep'
import { useFilm } from '@/features/opening/play'
import { usePending } from '@/features/setup/first-run'
import { useNow } from '@/hooks/use-now'
import { CONNECTION_CARDS, ME, usePref } from '@/lib/queries'
import { Solve } from './connection-card'
import { useIsOwner } from './sections'

type Trouble = { key: string; text: string; fix: Fix }
const ALL = '/settings/connections', DAY = 86_400_000
const same = (key: string, a: string, b: string) => a === b || (key !== 'phone' && a.replace(/\b\d+\b/g, '') === b.replace(/\b\d+\b/g, ''))

export function ConnectionBanner() {
  const { data: me, isFetchedAfterMount: meAgain } = useQuery(ME), owner = useIsOwner(), online = useOnline(), { pathname, search } = useLocation(), now = useNow(), busy = [usePending(), useFilm(), trip.use(), me?.lookingAs].some(Boolean)
  const { data: cards = [], isFetchedAfterMount: cardsAgain } = useQuery({ ...CONNECTION_CARDS, enabled: owner, ...(online && { refetchInterval: false as const }) })
  const [hidden, setHidden] = usePref<Record<string, { text: string; until: number }>>('connection_banner', {})
  const all = cards.flatMap<Trouble>(({ key, problem: p }, i) => {
    if (!p || p.quiet || cards.findIndex(c => c.problem?.text === p.text) < i) return []
    const name = CARDS.find(c => c.key === key)!.name
    return [{ key, text: p.text.includes(name) || p.text.startsWith('AI ') ? p.text : `${name}: ${p.text}`, fix: p.fix?.url || p.fix?.account ? p.fix : { label: p.fix?.label ?? 'See what to do', url: cardLink(key) } }]
  })
  if (me?.todo?.includes('sign_in') && !all.some(t => t.key === 'google')) all.unshift({ key: 'mailbox', text: 'Your mailbox is signed out. Its email waits until you sign in again.', fix: { label: 'Sign in again', url: MY_ACCOUNT } })
  const shown = all.filter(t => !(t.fix.url && (pathname + search).startsWith(t.fix.url.split('#')[0])) && !(hidden[t.key]?.until > now && same(t.key, hidden[t.key].text, t.text))), [first] = shown
  const bar = useRef<HTMLDivElement>(null), there = !busy && pathname !== ALL && !!first
  useLayoutEffect(() => {
    if (there && (cardsAgain || meAgain) && !matchMedia('(prefers-reduced-motion: reduce)').matches) bar.current!.animate([{ marginTop: `${-bar.current!.offsetHeight}px` }, { marginTop: 0 }], { duration: 200, easing: 'ease-out' })
  }, [there])
  if (!there) return null
  const hide = () => {
    setHidden({ ...hidden, ...Object.fromEntries(shown.map(({ key, text }) => [key, { text, until: Date.now() + DAY }])) })
    toast('Hidden until tomorrow', { description: 'It comes back if it is still not solved.', action: { label: 'Undo', onClick: () => setHidden(hidden) } })
  }
  return (
    <div ref={bar} role="status" className="top-row flex min-h-(--room-top) shrink-0 items-center gap-x-3 gap-y-2 border-b bg-warning/10 py-2 pr-[calc(1rem+var(--room-right))] pl-(--top-start) max-sm:flex-wrap print:hidden">
      <CircleAlert className="size-4 shrink-0 text-warning max-sm:hidden" />
      <p className="min-w-0 flex-1 text-[13px] text-pretty wrap-anywhere max-sm:basis-2/3">{first.text}{shown.length > 1 && <> <Link to={ALL} className="rounded-sm whitespace-nowrap underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">And {shown.length - 1} more</Link></>}</p>
      <div className="max-sm:order-last"><Solve fix={first.fix} /></div>
      <Button size="icon-sm" variant="ghost" aria-label="Hide until tomorrow" title="Hide until tomorrow" className="-mr-1.5" onClick={hide}><X /></Button>
    </div>
  )
}
