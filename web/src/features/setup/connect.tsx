import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Check } from 'lucide-react'
import { Link } from 'react-router'
import { cardLink, type ConnectionKey } from '@shared/connections'
import { isCompany } from '@shared/models'
import { lookUp, wayTo } from '@shared/needs'
import type { SetupView } from '@shared/views'
import { ConnectionFace, ConnectionTopics, WHOLE } from '@/features/settings/connection-topics'
import { NEED_STATES } from '@/lib/queries'

export function ConnectCards({ connected }: { connected: SetupView['connected'] }) {
  // Twilio is connected before there is a number.
  const { data: states } = useQuery(NEED_STATES), phone = states?.phone === 'soon', isOn = (key: ConnectionKey) => connected[key] || (key === 'phone' && phone) || (key === 'perplexity' && connected.search)
  return (
    <ConnectionTopics isOn={c => isOn(c.key)} split="sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-x-5">
      {c => (
        <ConnectionFace connection={c} says={c.key === 'phone' && phone ? 'It only needs a number of yours now.' : undefined} costs={[c.costs, !isOn(c.key) && !isCompany(c.key) && lookUp(c.key)?.takes].filter(Boolean).join(' · ')} title={<Link to={(!isCompany(c.key) && wayTo(lookUp(c.key)!, states?.[c.key]).to) || cardLink(c.key)} data-connection={c.key} className={WHOLE}>{c.name}</Link>}>
          {isOn(c.key) ? <span className="flex items-center gap-1 text-success"><Check className="size-3.5" />Connected</span> : <ArrowRight aria-hidden className="size-4 opacity-60 transition-opacity group-hover:opacity-100" />}
        </ConnectionFace>
      )}
    </ConnectionTopics>
  )
}
