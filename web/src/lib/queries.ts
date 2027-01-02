import { QueryClient, queryOptions, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { toast } from 'sonner'
import type { KnowledgeView } from '@shared/ai'
import type { BlueboxStatus } from '@shared/calls'
import type { MailboxView } from '@shared/campaigns'
import type { ConnectionCard } from '@shared/connections'
import type { Me, MemberLite, Whose } from '@shared/team'
import type { AccountSettings, Calendar, ContactView, CustomField, CustomValue, PipelineView, ProjectView, SegmentView, Tag } from '@shared/types'
import type { FieldSources } from '@shared/fields'
import type { NeedStates } from '@shared/needs'
import { NO_PROJECT } from '@shared/projects'
import type { PhoneChoice, SetupView } from '@shared/views'
import { api, qs, showError, stopped } from './api'
import { START_IT, TEAM_DOOR } from './keys'
import { withChanges } from './on-the-way'
import { own as usual } from './format'
import { at, keepLine, own } from './place'

export const queryClient = new QueryClient({
  defaultOptions: {
    // The server pushes changes, so data never goes stale by itself.
    queries: { staleTime: Infinity, retry: (n, err) => (err as { code?: string }).code === 'offline' && n < 3, refetchOnWindowFocus: false },
    mutations: { onError: showError },
  },
})

/** For a change that was on screen before the server agreed to it: says why it was refused and brings back what is saved. */
export const putBack = (topic: string) => (err: unknown) => { showError(err); void queryClient.invalidateQueries({ queryKey: [topic] }) }

/** What was changed, that the connection is back after a gap, or that it has been gone for a while. */
type News = string[] | 'back' | 'away'
/** After an update the server has new files while this tab still runs the old ones. Loads the new ones by itself, unless something is being typed or open. */
async function showNewVersion() {
  const src = document.querySelector('script[type=module][src]')?.getAttribute('src'), page = await fetch(at('/'), { cache: 'no-store' }).then(r => r.text(), () => '')
  if (!src || !page.includes('type="module"') || page.includes(src)) return
  if (!document.querySelector('[role=dialog], input:focus, textarea:focus, [contenteditable=true]:focus')) return location.reload()
  toast('The CRM was updated', { id: 'updated', duration: Infinity, action: { label: 'Show it', onClick: () => location.reload() } })
}
/**
 * Listens for changes made anywhere (this tab, automations, sync) and refetches what they touch. Query keys start with the topic.
 * A browser only keeps six connections to one place, and this one stays open. So one tab listens and tells the others, or the sixth tab would never load.
 */
export function useLiveUpdates() {
  const qc = useQueryClient()
  useEffect(() => {
    const tabs = new BroadcastChannel(own('crm-live')), since = Date.now()
    const hear = (news: News) => {
      if (news === 'away') {
        if (stopped.forToday) return
        toast.error(TEAM_DOOR ? 'The CRM does not answer' : 'The CRM has stopped', { id: 'away', duration: Infinity, description: `Nothing new comes in. ${START_IT}, and this page carries on by itself.` })
        return void api.get('/health').catch(err => { if ((err as { code?: string }).code === 'not_found') location.reload() })
      }
      if (news === 'back') { toast.dismiss('away'); void showNewVersion(); return void qc.invalidateQueries() }
      // It goes online, or is stopped for a moment there. The same address says so, loaded anew.
      if (news.includes('moved')) return location.reload()
      for (const topic of news) void qc.invalidateQueries({ queryKey: [topic] })
    }
    const tell = (news: News) => { hear(news); tabs.postMessage(news) }
    tabs.onmessage = e => hear(e.data)
    const listen = (until: AbortSignal) => new Promise<void>(done => {
      let source: EventSource, opened = false, away = 0, again = 0, said = false
      const connect = () => {
        source = new EventSource(at('/api/events'))
        source.onopen = () => { clearTimeout(away); away = 0 }
        // Taking over from a tab that was closed leaves a gap too.
        source.addEventListener('anew', () => { if (opened || Date.now() - since > 2000) tell('back'); opened = true; said = false })
        // Only cut for a moment, and this is what was missed.
        source.addEventListener('on', e => { tell(said ? 'back' : JSON.parse(e.data)); said = false })
        source.onmessage = e => tell(JSON.parse(e.data))
        source.onerror = () => {
          // A restart takes a moment. Only a longer silence is worth saying.
          away ||= window.setTimeout(() => { said = true; tell('away') }, 5000)
          if (source.readyState === EventSource.CLOSED) again = window.setTimeout(connect, stopped.forToday ? 60_000 : 3000)
        }
      }
      connect()
      until.addEventListener('abort', () => { clearTimeout(away); clearTimeout(again); source.close(); done() })
    })
    // Whoever holds this lock listens. The browser hands it to another tab when that one closes.
    const leave = keepLine(listen)
    return () => { leave(); tabs.close() }
  }, [qc])
}

/** For what every screen asks for. One that failed is asked for again when something changes or the CRM is back, and not by each part that shows up: with nothing to show, those come and go forever. */
const ONCE = { retryOnMount: false }
export const ME = queryOptions({ ...ONCE, queryKey: ['me'], queryFn: () => api.get<Me>('/me') })
/** Who you are, what you may do and who else is here. There before the first screen, so no name or menu comes in later. */
export const useMe = () => useQuery(ME).data
const NOBODY: MemberLite[] = []
export const useTeam = () => useMe()?.team ?? NOBODY
export const useTeamOrMe = (): MemberLite[] => { const me = useMe(); return useMemo(() => (me?.alone ? [{ ...me, name: me.name || 'You' }] : me?.team ?? NOBODY), [me]) }
export { TEAM_DOOR }

export type Account = AccountSettings & { logo: string; practiceMode: boolean; sampleLoaded: boolean; primaryCalendarId: string | null; dataDir: string }
const ACCOUNT = queryOptions({ ...ONCE, queryKey: ['settings', 'account'], queryFn: () => api.get<Account>('/account').then(a => { usual.currency = a.currency; return a }) })
export const useAccount = () => useQuery(ACCOUNT)
export const useTags = () => useQuery({ queryKey: ['tags'], queryFn: () => api.get<(Tag & { contactCount: number })[]>('/tags') })
export const useFields = () => useQuery({ queryKey: ['fields'], queryFn: () => api.get<CustomField[]>('/fields') })
export const KNOWLEDGE = ['knowledge', 'list']
export const useKnowledgeList = () => useQuery({ queryKey: KNOWLEDGE, queryFn: () => api.get<KnowledgeView[]>('/knowledge') })
export const useValues = () => useQuery({ queryKey: ['values'], queryFn: () => api.get<CustomValue[]>('/values') })
export const usePipelines = () => useQuery({ queryKey: ['pipelines'], queryFn: () => api.get<PipelineView[]>('/pipelines') })
export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectView[]>('/projects') })
export const useSegments = () => { const some = !!useMe()?.groups?.segments; return useQuery({ queryKey: ['segments'], queryFn: () => api.get<SegmentView[]>('/segments?includeIgnored=true'), enabled: some }) }
export const useCalendars = () => useQuery({ queryKey: ['calendars'], queryFn: () => api.get<Calendar[]>('/calendars') })
/** The same record in a list that is loaded already, so opening it shows it at once while the rest comes in. */
export function known<T extends { id: string }>(topic: string, id: string | null | undefined): T | undefined {
  if (id) for (const [, data] of queryClient.getQueriesData<T[] | { rows?: T[] }>({ queryKey: [topic] })) { const rows = Array.isArray(data) ? data : data?.rows, row = Array.isArray(rows) && rows.find(r => r?.id === id); if (row) return row }
}
export const useContact = (id: string | null | undefined) => useQuery({ queryKey: ['contacts', 'one', id], queryFn: () => api.get<ContactView>(`/contacts/${id}`).then(withChanges), enabled: !!id, placeholderData: () => known<ContactView>('contacts', id) })
export const useMailboxes = (enabled = true) => useQuery({ queryKey: ['mailboxes', 'list'], queryFn: () => api.get<MailboxView[]>('/mailboxes'), enabled })
/** The automation an opportunity or an appointment came from, by the same rule as its own numbers. */
export const useCameFrom = (recordId: string) => useQuery({ queryKey: ['workflows', 'source', recordId], queryFn: () => api.get<{ id: string; name: string } | null>(`/workflows/source/${recordId}`) }).data
const contactSearch = (search: string, project?: 'all') => ({ queryKey: ['contacts', 'search', search, ...(project ? [project] : [])], queryFn: () => api.get<{ rows: ContactView[]; total: number }>(`/contacts${qs({ search, limit: 20, project })}`) })
export function useContactSearch(search: string, beyond = false) {
  const here = useQuery({ ...contactSearch(search), placeholderData: prev => prev }), { chosen } = useActiveProject(), asks = beyond && !!chosen && !!search.trim() && !here.isPlaceholderData && here.data?.rows.length === 0
  const all = useQuery({ ...contactSearch(search, 'all'), enabled: asks })
  return asks ? { data: all.data ?? here.data, isPlaceholderData: !all.data && !all.isError, elsewhere: !!all.data?.rows.length } : { data: here.data, isPlaceholderData: here.isPlaceholderData, elsewhere: false }
}

/** Everything the filter builder and merge tag menu need to list fields. */
export function useFieldSources(): FieldSources {
  const fields = useFields(), tags = useTags(), pipelines = usePipelines(), calendars = useCalendars(), team = useTeamOrMe(), projects = useMe()?.groups?.projects, segments = useSegments()
  return { customFields: fields.data ?? [], tags: tags.data ?? [], pipelines: pipelines.data ?? [], calendars: calendars.data ?? [], team, projects, segments: segments.data }
}

export type Connections = {
  /** `numbers`: every one there is, the default first. */
  phone: { connected: boolean; bluebox?: boolean; number: string | null; numbers: PhoneChoice[] }
  /** `email` is where everyday email goes out from. `calendar`: the calendar of at least one account counts. */
  google: { connected: boolean; email: string | null; calendar: boolean }
  /** Any AI, whichever company it is from. */
  ai: { connected: boolean }
}
const CONNECTIONS = queryOptions({ ...ONCE, queryKey: ['connections'], queryFn: () => api.get<Connections>('/connections') })
export const useConnections = () => useQuery(CONNECTIONS)
/** How every connection is doing, from what the CRM knows already. */
export const CONNECTION_CARDS = queryOptions({ queryKey: ['connections', 'cards'], queryFn: () => api.get<ConnectionCard[]>('/connections/cards'), refetchInterval: q => (q.state.data?.some(c => c.test?.state === 'running') ? 1_000 : 60_000) })
export const useConnectionCards = () => useQuery(CONNECTION_CARDS)
export const BLUEBOX = queryOptions({ queryKey: ['connections', 'bluebox'], queryFn: () => api.get<BlueboxStatus>('/phone/bluebox'), staleTime: 0 })

const PREFS = queryOptions({ ...ONCE, queryKey: ['prefs'], queryFn: () => api.get<Record<string, unknown>>('/prefs') })
/** A saved per-screen choice (columns, last pipeline, view). Stored in the CRM, not the browser. All of them come at once, so a screen opens the way you left it instead of changing in front of you. */
export function usePref<T>(key: string, fallback: T): [T, (value: T) => void, boolean] {
  const qc = useQueryClient()
  const { data, isPending } = useQuery(PREFS)
  const save = useMutation({ mutationFn: (value: T) => api.put(`/prefs/${key}`, { value }), onMutate: value => { qc.setQueryData(PREFS.queryKey, old => ({ ...old, [key]: value })) }, onError: putBack('prefs') })
  return [(data?.[key] as T | null | undefined) ?? fallback, save.mutate, isPending]
}

const NO_PROJECTS: NonNullable<Me['groups']>['projects'] = []
const chooseProject = (id: string | null) => void api.put('/prefs/active_project', { value: id }).then(() => queryClient.setQueryData(PREFS.queryKey, old => ({ ...old, active_project: id })), showError)
export function useActiveProject() {
  const me = useMe(), projects = me?.groups?.projects ?? NO_PROJECTS, [saved, , loading] = usePref<string | null>('active_project', null), open = projects.filter(p => !p.archived), project = open.find(p => p.id === saved) ?? null, none = saved === NO_PROJECT && open.length > 0
  return { projects, project, projectId: project?.id ?? null, none, chosen: none ? NO_PROJECT : project?.id ?? null, ready: !!me && !loading, setProjectId: chooseProject }
}
export function useWhose(screen: string, preset: Whose) {
  const me = useMe(), alone = me?.alone !== false, usual = alone ? 'all' : preset, [saved, setValue] = usePref<Whose>(`whose_${alone ? 'alone_' : ''}${screen}`, usual), team = me?.team ?? NOBODY
  // Somebody who left has nothing any more, so it is back to how it was before anybody chose.
  const value: Whose = !me ? 'all' : me.sees === 'own' ? preset : ['me', 'none', 'both', 'all'].includes(saved) || team.some(p => p.id === saved && p.status !== 'left' && p.status !== 'leaving') ? saved : usual
  return { value, setValue, who: value === 'all' ? undefined : value }
}

export const SETUP = queryOptions({ ...ONCE, queryKey: ['settings', 'setup'], queryFn: () => api.get<SetupView>('/setup') })
/** What is there of everything in shared/needs.ts. Screens ask through useNeed. */
export const NEED_STATES = queryOptions({ ...ONCE, queryKey: ['needs'], queryFn: () => api.get<NeedStates>('/connections/needs') })
/** What the frame and nearly every screen need to look right the first time. Asked for while the screen itself is still loading. */
const BASICS = [ME, SETUP, ACCOUNT, CONNECTIONS, PREFS, NEED_STATES]
const FOR_OWNERS = [...BASICS, { ...CONNECTION_CARDS, refetchInterval: false as const }]
export const askForBasics = () => {
  const all = (me?: Me) => { for (const q of me && me.role !== 'owner' ? BASICS : FOR_OWNERS) void queryClient.prefetchQuery(q as typeof SETUP) }
  // Whoever has to sign in first would only get an error from each of them.
  if (TEAM_DOOR) void queryClient.fetchQuery(ME).then(all, () => { /* the page to sign in is there then */ }); else all()
}
/** One that failed before does not count when it is tried again, or the whole page would go blank for that. */
export const useBasics = () => useQueries({ queries: useMe()?.role === 'owner' ? FOR_OWNERS : BASICS, combine: all => all.every(q => !q.isPending || q.failureCount > 0 || q.errorUpdateCount > 0) })
