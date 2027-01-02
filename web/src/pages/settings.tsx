import { useEffect, useRef, type ComponentType } from 'react'
import { Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router'
import { Page } from '@/components/app/page'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AiSettings } from '@/features/settings/ai'
import { ApiMcpSettings } from '@/features/settings/api-mcp'
import { AppearanceSettings } from '@/features/settings/appearance'
import { BusinessSettings } from '@/features/settings/business'
import { CalendarSettings } from '@/features/settings/calendars'
import { ConnectionSettings } from '@/features/settings/connections'
import { DataSettings } from '@/features/settings/data'
import { FieldSettings } from '@/features/settings/fields'
import { KnowledgeSettings } from '@/features/settings/knowledge'
import { NotificationSettings } from '@/features/settings/notifications'
import { PhoneNumbers } from '@/features/settings/phone-numbers'
import { PipelineSettings } from '@/features/settings/pipelines'
import { ProfileSettings } from '@/features/settings/profile'
import { sectionsFor, SETTINGS_SECTIONS } from '@/features/settings/sections'
import { ProjectSettings, SegmentSettings } from '@/features/settings/segments'
import { TagSettings } from '@/features/settings/tags'
import { TeamSettings } from '@/features/settings/team'
import { TemplateSettings } from '@/features/settings/templates'
import { ValueSettings } from '@/features/settings/values'
import { WidgetSettings } from '@/features/settings/widget'
import { Closed, NoRight, useBoss } from '@/features/team/door'
import { useAccount, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'

const SCREENS: Record<string, ComponentType> = {
  profile: ProfileSettings, notifications: NotificationSettings, business: BusinessSettings, team: TeamSettings, connections: ConnectionSettings, phone: PhoneNumbers, appearance: AppearanceSettings, tags: TagSettings, segments: SegmentSettings, projects: ProjectSettings, fields: FieldSettings, values: ValueSettings, pipelines: PipelineSettings, calendars: CalendarSettings, templates: TemplateSettings, widget: WidgetSettings, ai: AiSettings, knowledge: KnowledgeSettings, 'api-mcp': ApiMcpSettings, data: DataSettings,
}
/** Details about yourself stood under Your business once. Links from before still arrive. */
const MOVED = ['#ownerName', '#ownerEmail', '#ownerPhone', '#signature']

export default function SettingsPage() {
  const me = useMe(), all = sectionsFor(me), { section = me?.role === 'member' ? 'profile' : 'business' } = useParams()
  const { hash } = useLocation(), boss = useBoss()
  const navigate = useNavigate()
  const ready = !!useAccount().data
  // Links such as "#phone" jump to that card once it is on screen.
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!hash || !ready || !content.current) return
    // The cards above it are still filling in, which would push it away again. So it is followed for a moment, until you do something.
    const grows = new ResizeObserver(() => document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' })), stop = () => grows.disconnect(), acts = ['wheel', 'touchstart', 'pointerdown', 'keydown']
    grows.observe(content.current)
    const timer = setTimeout(stop, 2_000)
    for (const act of acts) addEventListener(act, stop, { once: true, passive: true })
    return () => { stop(); clearTimeout(timer); for (const act of acts) removeEventListener(act, stop) }
  }, [hash, ready, section])
  const current = all.find(s => s.key === section), closed = SETTINGS_SECTIONS.find(s => s.key === section)
  if (section === 'business' && MOVED.includes(hash)) return <Navigate to={`/settings/profile${hash}`} replace />
  if (!current && closed) return closed.for === 'admin' || closed.for === 'owner' ? <Closed title="Settings" why={`Only ${closed.for === 'owner' ? 'an owner' : 'an admin'} can change this`} ask={`Ask ${boss}.`} /> : <NoRight title="Settings" right={closed.for!} />
  if (!current) return <Navigate to="/settings" replace />
  const Screen = SCREENS[current.key], groups = [...new Set(all.map(s => s.group))].map(group => ({ group, items: all.filter(s => s.group === group) }))
  return (
    <Page title="Settings" flush columns>
      <div className="flex h-full min-h-0">
        <nav aria-label="Settings" className="glass-pane hidden w-52 shrink-0 overflow-y-auto border-r p-3 md:block">
          {groups.map(({ group, items }) => (
            <div key={group} className="mb-4">
              <p className="px-2 pb-1 text-xs text-muted-foreground">{group}</p>
              {items.map(({ key, label, icon: Icon }) => (
                <NavLink key={key} to={`/settings/${key}`} aria-current={key === current.key ? 'page' : undefined} className={cn('flex h-8 items-center gap-2 rounded-md px-2 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50', key === current.key && 'bg-accent font-medium')}><Icon className="size-4 text-muted-foreground" />{label}</NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="glass-work min-w-0 flex-1 overflow-y-auto">
          <div ref={content} key={current.key} className="@container p-4 pb-16 md:p-8 md:pb-16 [&_p.flex-1]:mr-auto [&_p.text-pretty]:max-w-2xl">
            <Select value={current.key} onValueChange={key => navigate(`/settings/${key}`)}>
              <SelectTrigger aria-label="Settings section" className="mb-6 w-full md:hidden"><SelectValue /></SelectTrigger>
              <SelectContent>{groups.map(({ group, items }) => <SelectGroup key={group}><SelectLabel>{group}</SelectLabel>{items.map(s => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}</SelectGroup>)}</SelectContent>
            </Select>
            <header className="mb-6"><h2 className="text-lg font-semibold tracking-tight">{current.label}</h2><p className="text-muted-foreground">{current.description}</p></header>
            <Screen />
          </div>
        </div>
      </div>
    </Page>
  )
}
