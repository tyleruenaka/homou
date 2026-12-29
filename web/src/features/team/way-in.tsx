import { useQuery } from '@tanstack/react-query'
import type { HostView } from '@shared/host'
import type { TeamSettings } from '@shared/team'
import { Button } from '@/components/ui/button'
import { useGo, useNeed, useWhomToAsk } from '@/features/needs/use-need'
import { Away, CopyLine } from '@/features/settings/google-sign-in'
import { api } from '@/lib/api'
import { BASE } from '@/lib/place'
import { useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'

const BOX = 'flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-lg'

/** How teammates get in from their own computers: the address of the CRM once it is online, and before that the way there. */
export function WayIn() {
  const me = useMe(), { data: team } = useQuery({ queryKey: ['team', 'settings'], queryFn: () => api.get<TeamSettings>('/team/settings') })
  // Only owners decide where it runs, so nobody else may ask.
  const { data: host } = useQuery({ queryKey: ['host'], queryFn: () => api.get<HostView>('/host'), enabled: me?.role === 'owner' })
  const whom = useWhomToAsk(useNeed('online').to), go = useGo()
  if (!team) return null
  if (team.address) {
    // This page came from that address, so it works. Otherwise only the host knows, and nothing is claimed while it has not said.
    const works = team.address === location.origin + BASE || (host?.phase === 'away' ? host.up : null)
    return (
      <div className={cn(BOX, 'border px-4 py-3')}>
        <div className="min-w-52 flex-1"><p className="font-medium">Your team signs in here</p><CopyLine text={team.address} label="Copy the address" /></div>
        {works !== null && <p role="status" className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', works ? 'bg-success' : 'bg-warning')} />{works ? 'Works right now' : 'Does not answer right now'}</p>}
        <Away href={team.address}>Open</Away>
      </div>
    )
  }
  const moving = !!host && host.phase !== 'here', stopped = moving && !!host.problem
  return (
    <div className={cn(BOX, 'bg-muted px-3.5 py-3')}>
      <p className="min-w-52 flex-1 text-[13px] text-pretty">
        {stopped ? 'Putting your CRM online has stopped.' : moving ? 'Your CRM is being put online. Your teammates can sign in as soon as that is done.' : 'Your teammates can sign in from their own computers once your CRM is online.'}
        {whom && <span className="block text-muted-foreground">Ask {whom} to put it online.</span>}
      </p>
      {!whom && <Button type="button" size="sm" variant="outline" onClick={() => go('online')}>{stopped ? 'See why' : moving ? 'See how it is going' : 'Put it online'}</Button>}
    </div>
  )
}
