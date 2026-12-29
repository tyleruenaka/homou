import { useQuery } from '@tanstack/react-query'
import { Component, lazy, Suspense, useLayoutEffect, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { FIRST_ID } from '@shared/team'
import { Button } from '@/components/ui/button'
import { playOpening, useFilm } from '@/features/opening/play'
import { own } from '@/lib/place'
import { SETUP, useBasics, useMe } from '@/lib/queries'

export const useSetup = () => useQuery(SETUP)
/** Setting up a new copy is for whoever started it. A teammate who joins meanwhile sees the CRM. */
export function usePending() { const { data } = useSetup(), me = useMe(); return !!data?.pending && (!me || me.id === FIRST_ID) }
const Opening = lazy(() => import('@/features/opening/opening'))

/** A brand new copy starts with the opening, which lies over Home and turns into it. Any other one opens as always. */
export function FirstRun({ children }: { children: ReactNode }) {
  const pending = usePending(), { pathname } = useLocation(), ready = useBasics(), navigate = useNavigate()
  // It ends by itself, a while after there is nothing left to set up.
  const playing = useFilm(), film = playing ?? (pathname === '/' && pending ? 'first' : null)
  useLayoutEffect(() => {
    if (film && !playing) playOpening(film)
    // The server saw a new copy, and in the meantime somebody was added to it.
    if (ready && !film) delete document.documentElement.dataset.opening
  }, [film, playing, ready])
  // Known within a few milliseconds, so nothing shows up first and changes right after.
  if (!ready) return null
  return (
    <>
      <div className="contents" inert={!!film && film !== 'lights'}>{children}</div>
      {film && <Unless onError={() => { playOpening(null); if (pending) void navigate('/setup') }}><Suspense fallback={film === 'first' && <div className="fixed inset-0 z-45 bg-black" />}><Opening /></Suspense></Unless>}
    </>
  )
}
/** Whatever goes wrong with the pictures, the same questions are on a plain page. */
class Unless extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(err: Error) { console.error(err); const { dataset } = document.documentElement; for (const key of ['opening', 'lit', 'far']) delete dataset[key]; document.getElementById('first')?.remove(); this.props.onError() }
  render() { return this.state.failed ? null : this.props.children }
}

export const PLACE = own('setup-page')
/** The way back while you are off connecting something. */
export function SetupBar() {
  const film = useFilm()
  if (!usePending() || film) return null
  return (
    <div className="top-row flex min-h-(--room-top) shrink-0 items-center gap-3 border-b bg-brand-soft py-2 pr-[calc(1rem+var(--room-right))] pl-(--top-start)">
      <p className="min-w-0 flex-1 text-[13px]">You are setting up your CRM. Go back when you are done here.</p>
      <Button size="sm" variant="outline" asChild><Link to={sessionStorage.getItem(PLACE) ?? '/'}>Back to setup</Link></Button>
    </div>
  )
}
