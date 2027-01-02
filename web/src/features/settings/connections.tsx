import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { useLocation } from 'react-router'
import { cardOf, CARDS, type ConnectionKey } from '@shared/connections'
import { Button } from '@/components/ui/button'
import { MailSettings } from '@/features/mailboxes/mail-settings'
import { at, here } from '@/lib/place'
import { useConnectionCards } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { AI_INSIDE } from './ai-models'
import { BlueboxSettings } from './bluebox'
import { CloudSettings } from './cloud'
import { ConnectionCard } from './connection-card'
import { ConnectionTopics } from './connection-topics'
import { GithubSettings } from './github'
import { GoogleSettings } from './google'
import { OnlineSettings } from './online'
import { PhoneSettings } from './phone'
import { SupabaseSettings } from './supabase'
import { DataPlace, StoredOnline } from './data-place'
import { PerplexitySettings } from './perplexity'
import { VercelSettings } from './vercel'

/** What is inside each card. The opening shows the same. */
export const INSIDE: Record<ConnectionKey, ComponentType> = { ...AI_INSIDE, supabase: SupabaseSettings, google: GoogleSettings, resend: () => <MailSettings provider="resend" />, smtp: () => <MailSettings provider="smtp" />, phone: PhoneSettings, bluebox: BlueboxSettings, cloud: CloudSettings, vercel: VercelSettings, github: GithubSettings, perplexity: PerplexitySettings, search: PerplexitySettings }
const SPLIT = '@2xl:grid-cols-[11rem_minmax(0,1fr)] @2xl:gap-x-6 @4xl:grid-cols-[14rem_minmax(0,1fr)] @4xl:gap-x-8'
const keyIn = (hash: string) => CARDS.find(c => c.key === hash.slice(1).replace(/^search$/, 'perplexity'))?.key

export function ConnectionSettings() {
  const { data: cards, error, refetch } = useConnectionCards(), location = useLocation()
  const [open, setOpen] = useState(() => keyIn(location.hash)), [linked, setLinked] = useState<ConnectionKey>()
  const all = useRef<HTMLDivElement>(null), clicked = useRef<{ key: ConnectionKey; top: number }>(undefined)
  const card = (key: ConnectionKey) => cardOf(cards, key), known = !!cards || !!error
  // A link to a card opens it, also when it is clicked a second time, and it lights up for a moment.
  useEffect(() => {
    const key = keyIn(location.hash)
    if (!known) return
    requestAnimationFrame(() => document.getElementById(key ?? location.hash.slice(1))?.scrollIntoView({ block: 'start' }))
    if (!key) return
    setOpen(key)
    setLinked(key)
    const timer = setTimeout(() => setLinked(undefined), 1_500)
    return () => clearTimeout(timer)
  }, [location, known])
  // The address follows without the router hearing of it, which would scroll the page under your hand.
  const toggle = (key: ConnectionKey) => {
    const next = open === key ? undefined : key
    clicked.current = { key, top: document.getElementById(key)!.getBoundingClientRect().top }
    setOpen(next)
    history.replaceState(history.state, '', `${at(here())}${next ? `#${next}` : ''}`)
  }
  // The one above may have closed, so what you clicked is put back under your hand. What came out of it is brought into view.
  useLayoutEffect(() => {
    const { key, top } = clicked.current ?? {}, el = key && document.getElementById(key)
    if (!el) return
    clicked.current = undefined
    const off = () => el.getBoundingClientRect().top - top!
    el.closest('.overflow-y-auto')?.scrollBy(0, off())
    const left = off()
    if (open === key) el.lastElementChild!.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // At the very top or bottom there is nothing left to scroll, so the rest of the way it glides.
    if (Math.abs(left) > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) all.current?.animate([{ transform: `translateY(${-left}px)` }, { transform: 'none' }], { duration: 200, easing: 'ease-out' })
  }, [open])
  return (
    <div ref={all}>
      {error && !cards && <div className="mb-6 flex items-center gap-3"><p className="flex-1 text-muted-foreground">{error.message}</p><Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button></div>}
      {/* All at once: connected ones come out of the fold and would push what is below them down. */}
      {known && <>
        <ConnectionTopics open={open} isOn={c => (card(c.key)?.state ?? 'off') !== 'off'} needsYou={c => !!card(c.key)?.problem} split={SPLIT} about={{ data: <DataPlace /> }} above={{ data: <StoredOnline className="border-b px-4 py-3" /> }}>
          {c => { const Inside = INSIDE[c.key]; return <ConnectionCard connection={c} card={card(c.key)} open={open === c.key} linked={linked === c.key} onToggle={() => toggle(c.key)}><Inside /></ConnectionCard> }}
        </ConnectionTopics>
        <div className="@container mt-7">
          <section aria-labelledby="online" className={cn('grid gap-y-2.5', SPLIT)}>
            <div className="pt-0.5"><h3 id="online" className="scroll-mt-6 font-medium">Run it online</h3><p className="text-[13px] text-pretty text-muted-foreground">Day and night, and for your team.</p></div>
            <div className="self-start overflow-clip rounded-lg border"><OnlineSettings /></div>
          </section>
        </div>
      </>}
    </div>
  )
}
