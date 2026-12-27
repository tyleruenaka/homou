import { Monitor } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { HostKey } from '@shared/host'
import { BrandLogo } from '@/components/app/brand-logo'
import { shared } from '@/features/needs/ask'
import { useNeed } from '@/features/needs/use-need'
import { useHost } from './online-going'

const HostWindow = lazy(() => import('./online').then(m => ({ default: m.HostWindow })))

export function usePlaces() {
  const { data: view } = useHost(), price = (key: HostKey) => { const card = view?.cards.find(c => c.key === key); return card ? ` ${card.price}.` : '' }
  return [
    { key: 'here', icon: <Monitor className="size-1/2" />, label: 'On this computer', about: 'Free. It works while this computer is on.' },
    { key: 'cloudflare', icon: <BrandLogo brand="cloudflare" className="size-1/2" />, label: 'Online, at Cloudflare', about: `Day and night, also with this computer off, and your team signs in from anywhere.${price('cloudflare')}` },
    { key: 'vercel', icon: <BrandLogo brand="vercel" className="size-1/2" />, label: 'Online, at Vercel', about: `The same, with your data in your own Supabase.${price('vercel')}` },
  ] as const
}

export const hostNext = shared<HostKey | null>(null)
export function HostNext() { const host = hostNext.use(); return host && <Next host={host} /> }
function Next({ host }: { host: HostKey }) {
  const { data: view, isFetchedAfterMount: known } = useHost(), store = useNeed('vercel_store'), { pathname } = useLocation(), navigate = useNavigate(), from = useRef(pathname)
  const card = known && view?.phase === 'here' && !view.leftover && view.connected[host] && !(host === 'vercel' && store.missing) ? view.cards.find(c => c.key === host) : undefined, over = (known && !card) || pathname !== from.current
  useEffect(() => { if (over) hostNext.set(null) }, [over])
  return card && !over && <Suspense><HostWindow card={card} open setOpen={() => hostNext.set(null)} onBegun={() => void navigate('/settings/connections#online')} /></Suspense>
}
