import { Link, useLocation } from 'react-router'
import { toast } from 'sonner'
import type { ResearchWaiting, WaitingAt } from '@shared/accounts'
import { Bar, useBusy } from '@/components/app/bar'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useIsOwner } from '@/features/settings/sections'
import { useNow } from '@/hooks/use-now'
import { plural } from '@/lib/format'
import { usePref } from '@/lib/queries'
import { useResearchWaiting, useResume } from './data'

const HOUR = 3_600_000, stepOf = (at: WaitingAt) => `/workflows/${at.workflowId}?step=${at.stepId}`
function says(w: ResearchWaiting) {
  const people = plural(w.people, 'person', 'people'), wait = `${people} ${w.people === 1 ? 'is' : 'are'} waiting at AI research`, waited = `Your computer was off, so ${people} waited at AI research.`
  if (w.why === 'signed_out') return `${w.account.name} is signed out, so ${wait}.`
  return { away: `${wait}. Your computer has to be on with Homou open.`, resume: waited, going: `${waited} ${w.people === 1 ? 'That person is' : 'They are'} going again now.` }[w.why]
}

export function ResearchBanner() {
  const owner = useIsOwner(), waiting = useResearchWaiting(owner), resume = useResume(), busy = useBusy(), now = useNow(), { pathname, search } = useLocation()
  const [hidden, setHidden] = usePref<{ what: string; until: number } | null>('research_banner', null)
  if (!owner || busy || !waiting) return null
  const { why, at } = waiting, what = why === 'signed_out' ? waiting.account.id : why, going = why === 'going'
  if ((hidden?.what === what && hidden.until > now) || (why === 'signed_out' && at.some(a => stepOf(a) === pathname + search))) return null
  const hide = () => {
    setHidden({ what, until: Date.now() + (going ? 1 : 24) * HOUR })
    if (!going) toast('Hidden until tomorrow', { description: 'It comes back if people are still waiting.', action: { label: 'Undo', onClick: () => setHidden(hidden) } })
  }
  return (
    <Bar calm={going} slides hide={going ? 'Close' : 'Hide until tomorrow'} onHide={hide} actions={<><ToStep at={at} signIn={why === 'signed_out'} />{why === 'resume' && <Button size="sm" variant="outline" onClick={() => resume()}>Resume</Button>}</>}>{says(waiting)}</Bar>
  )
}
function ToStep({ at, signIn }: { at: WaitingAt[]; signIn: boolean }) {
  if (at.length < 2 || signIn) return at[0] && <Button asChild size="sm" variant="outline"><Link to={stepOf(at[0])}>{signIn ? 'Sign in' : 'View'}</Link></Button>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="sm" variant="outline">View</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-80">{at.map(a => <DropdownMenuItem key={stepOf(a)} asChild><Link to={stepOf(a)}><span className="truncate">{a.name}</span><span className="ml-auto pl-4 text-muted-foreground tabular-nums">{a.people}</span></Link></DropdownMenuItem>)}</DropdownMenuContent>
    </DropdownMenu>
  )
}
