import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { lookUp, needOfTag, NEEDS, tagsIn, wayTo, type NeedKey, type UseKey } from '@shared/needs'
import { FIRST_ID } from '@shared/team'
import { SETTINGS_SECTIONS } from '@/features/settings/sections'
import { here } from '@/lib/place'
import { NEED_STATES, queryClient, useMe } from '@/lib/queries'
import { askFor, pageNumber, pathOf, setTrip } from './ask'

/**
 * Whether something can be used yet. Wrap what a click does in `or`: it runs when nothing is missing, and opens the window
 * that says what is missing otherwise. While it is not known yet, the click runs, and the server says no if it has to.
 */
export function useNeed(name: UseKey | NeedKey) {
  const { data } = useQuery(NEED_STATES), need = lookUp(name)!, state = data?.[need.key], missing = !!state && state !== 'on', ask = () => askFor(name)
  return { ...need, ...wayTo(need, state), state, missing, ask, or: (go: () => void) => () => { if (missing) ask(); else go() } }
}
/** What {{tags}} that come out blank are waiting for. Those about the person they are for are not in it. */
export const needsOfTags = (paths: string[]) => { const states = queryClient.getQueryData(NEED_STATES.queryKey); return [...new Set(paths.map(needOfTag).filter(n => n !== null).filter(n => states && states[lookUp(n)!.key] !== 'on'))] }
const ORDER = Object.keys(NEEDS), place = (name: UseKey | NeedKey) => ORDER.indexOf(lookUp(name)!.key)
/** The same for a text while it is being written. What takes longest comes first, details about you in the order of their boxes. */
export function useWaiting(text: string) { useQuery(NEED_STATES); return needsOfTags(tagsIn(text)).sort((a, b) => place(a) - place(b)) }

/** Leads to where something is set up. The screen you leave waits as it is, and you come back to it. */
export function useGo() {
  const navigate = useNavigate()
  return (name: UseKey | NeedKey, there?: string) => {
    // Half set up, it leads to what is left to do.
    const need = lookUp(name)!, state = queryClient.getQueryData(NEED_STATES.queryKey)?.[need.key], had = state === 'on', to = there ?? wayTo(need, state).to!
    // The setup has a way back of its own.
    if (![to.split(/[?#]/)[0], '/setup'].includes(here())) setTrip({ name, from: pathOf({ pathname: here(), search: location.search, hash: location.hash }), to, at: pageNumber(), had })
    void navigate(to)
  }
}

/** Whom to ask when setting this up is not for you, such as an account only owners connect. Null: you can. */
export function useWhomToAsk(to: string | null | undefined): string | null {
  const me = useMe(), [path = '', hash = ''] = to?.split('#') ?? [], section = path.split(/[/?]/)[2]
  if (!me || me.alone || !path.startsWith('/settings/') || me.role === 'owner' || hash.startsWith('owner')) return null
  // Admins see the numbers and say whose they are. Getting one costs money.
  const who = section === 'phone' ? 'owner' : SETTINGS_SECTIONS.find(s => s.key === section)?.for
  return !who || (who === 'admin' ? me.role !== 'member' : who !== 'owner' && me.rights[who]) ? null : me.team.find(p => p.id === FIRST_ID)?.name || 'the owner'
}
