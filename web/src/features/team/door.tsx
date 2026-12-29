import { Eye, Lock } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router'
import { FIRST_ID, RIGHTS, type Right } from '@shared/team'
import { EmptyState, Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Away, AWAY } from '@/features/settings/online-away'
import { api, showError, SIGNED_OUT } from '@/lib/api'
import { at, here } from '@/lib/place'
import { useMe } from '@/lib/queries'
import { CodeNeeded } from './frame'

/** Heard from the start on, because the first answer can already say it. */
let out = false
const listeners = new Set<() => void>()
globalThis.window?.addEventListener(SIGNED_OUT, () => { out = true; for (const fn of listeners) fn() })
const useSignedOut = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, () => out)
const SignIn = lazy(() => import('@/pages/sign-in')), Join = lazy(() => import('@/pages/join'))
export const joining = () => here() === '/join'

/** In front of every screen: joining with a link, signing in, and the six digits where they are needed. Whoever sits at the computer itself sees none of it. */
export function Gate({ children }: { children: ReactNode }) {
  const signedOut = useSignedOut(), me = useMe(), was = useRef<string>(undefined)
  // What the browser holds was made for what they could see before.
  const now = me && JSON.stringify([me.id, me.role, me.sees, me.rights, me.lookingAs?.id])
  useEffect(() => { if (now && was.current && was.current !== now) location.reload(); if (now) was.current = now }, [now])
  if (joining()) return <Suspense><Join /></Suspense>
  if (signedOut) return <Suspense><SignIn /></Suspense>
  if (AWAY) return <Away />
  if (me?.online && !me.twoStep && !me.lookingAs) return <CodeNeeded />
  return children
}

// ---- See it as ----

/** Shows the CRM the way they see it. The page is loaded anew, because lists stay in the memory of the browser. */
export const seeAs = (id: string) => api.post(`/team/${id}/look`).then(() => location.assign(at('/')), showError)
export function LookingBar() {
  const as = useMe()?.lookingAs
  if (!as) return null
  return (
    <div role="status" className="top-row flex min-h-(--room-top) shrink-0 items-center gap-3 border-b bg-brand-soft py-2 pr-[calc(1rem+var(--room-right))] pl-(--top-start)">
      <Eye className="size-4 shrink-0 text-brand max-sm:hidden" />
      <p className="min-w-0 flex-1 text-[13px] text-pretty">You see what {as.name} sees. Nothing can be changed.</p>
      <Button size="sm" variant="outline" onClick={() => void api.del('/team/look').then(() => location.assign(at('/settings/team')), showError)}>Back to yourself</Button>
    </div>
  )
}

// ---- What somebody may not do ----

/** Whom to ask: whoever started this CRM is always an owner. */
export const useBoss = () => useMe()?.team.find(p => p.id === FIRST_ID)?.name || 'the owner'
/** A page that is not for them, in the usual frame, so on a phone the menu is there and there is a way out. */
export const Closed = ({ title = '', why, ask }: { title?: string; why: string; ask: string }) => <Page title={title}><EmptyState icon={Lock} title={why} description={ask}><Button asChild variant="outline"><Link to="/">Go to Home</Link></Button></EmptyState></Page>
export const NoRight = ({ right, title }: { right: Right; title?: string }) => <Closed title={title} why={`You need the right "${RIGHTS[right]}" for this`} ask={`Ask ${useBoss()} or another admin.`} />
/** A screen that needs a right. An old link to it says whom to ask. */
export const guarded = (Screen: ComponentType, ...rights: Right[]) => function Guarded() {
  const me = useMe()
  return me && !rights.some(r => me.rights[r]) ? <NoRight right={rights[0]} /> : <Screen />
}
