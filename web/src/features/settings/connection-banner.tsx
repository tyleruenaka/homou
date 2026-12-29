import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'
import { toast } from 'sonner'
import { CARDS, cardLink, MY_ACCOUNT, type Fix } from '@shared/connections'
import { Bar, useBusy } from '@/components/app/bar'
import { useOnline } from '@/features/needs/sleep'
import { useNow } from '@/hooks/use-now'
import { CONNECTION_CARDS, ME, usePref } from '@/lib/queries'
import { Solve } from './connection-card'
import { useIsOwner } from './sections'

type Trouble = { key: string; text: string; fix: Fix }
const ALL = '/settings/connections', DAY = 86_400_000
const same = (key: string, a: string, b: string) => a === b || (key !== 'phone' && a.replace(/\b\d+\b/g, '') === b.replace(/\b\d+\b/g, ''))

export function ConnectionBanner() {
  const { data: me, isFetchedAfterMount: meAgain } = useQuery(ME), owner = useIsOwner(), online = useOnline(), { pathname, search } = useLocation(), now = useNow(), busy = useBusy()
  const { data: cards = [], isFetchedAfterMount: cardsAgain } = useQuery({ ...CONNECTION_CARDS, enabled: owner, ...(online && { refetchInterval: false as const }) })
  const [hidden, setHidden] = usePref<Record<string, { text: string; until: number }>>('connection_banner', {})
  const all = cards.flatMap<Trouble>(({ key, problem: p }, i) => {
    if (!p || p.quiet || cards.findIndex(c => c.problem?.text === p.text) < i) return []
    const name = CARDS.find(c => c.key === key)?.name
    return [{ key, text: !name || p.text.includes(name) || p.text.startsWith('AI ') ? p.text : `${name}: ${p.text}`, fix: p.fix?.url || p.fix?.account ? p.fix : { label: p.fix?.label ?? 'See what to do', url: cardLink(key) } }]
  })
  if (me?.todo?.includes('sign_in') && !all.some(t => t.key === 'google')) all.unshift({ key: 'mailbox', text: 'Your mailbox is signed out. Its email waits until you sign in again.', fix: { label: 'Sign in again', url: MY_ACCOUNT } })
  const shown = all.filter(t => !(t.fix.url && (pathname + search).startsWith(t.fix.url.split('#')[0])) && !(hidden[t.key]?.until > now && same(t.key, hidden[t.key].text, t.text))), [first] = shown
  if (busy || pathname === ALL || !first) return null
  const hide = () => {
    setHidden({ ...hidden, ...Object.fromEntries(shown.map(({ key, text }) => [key, { text, until: Date.now() + DAY }])) })
    toast('Hidden until tomorrow', { description: 'It comes back if it is still not solved.', action: { label: 'Undo', onClick: () => setHidden(hidden) } })
  }
  return (
    <Bar slides={cardsAgain || meAgain} hide="Hide until tomorrow" onHide={hide} actions={<Solve fix={first.fix} />}>{first.text}{shown.length > 1 && <> <Link to={ALL} className="rounded-sm whitespace-nowrap underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">And {shown.length - 1} more</Link></>}</Bar>
  )
}
