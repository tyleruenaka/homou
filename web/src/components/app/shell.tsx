import { useQuery } from '@tanstack/react-query'
import { Bot, Building2, ScanSearch, CalendarDays, ChartNoAxesColumn, CircleCheckBig, ClipboardList, FolderClosed, FolderKanban, Globe, House, Inbox, KanbanSquare, MessagesSquare, Moon, Phone, Search, Settings, Sparkles, Sun, Target, Users, Zap, type LucideIcon } from 'lucide-react'
import { useTheme } from 'next-themes'
import { createContext, use, useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router'
import type { Right } from '@shared/team'
import { Letters, Mark } from '@/components/app/logo'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, useSidebar } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ResearchBanner } from '@/features/accounts/banner'
import { AskButton, AssistantPanel } from '@/features/ai/assistant-panel'
import { ask, chatModel, chatPath, currentThread, openThread, setDraft, useCurrentThread } from '@/features/chat/store'
import { CommandPalette } from '@/features/command/command-palette'
import { useAlerts } from '@/features/command/alerts'
import { NotificationsMenu } from '@/features/command/notifications'
import { useInboxOf } from '@/features/conversations/actions'
import { AppEvents } from '@/features/leads/app-events'
import { WayBack } from '@/features/needs/line'
import { Screens } from '@/features/needs/screens'
import { NeedWindow } from '@/features/needs/window'
import { usePhone } from '@/features/phone/phone-provider'
import { ProjectSwitcher } from '@/features/projects/project-switcher'
import { RecordSheets } from '@/features/records/record-sheets'
import { ConnectionBanner } from '@/features/settings/connection-banner'
import { HoldLine } from '@/features/settings/hold'
import { HostNext } from '@/features/settings/online-next'
import { SupabaseLine } from '@/features/settings/supabase-work'
import { SetupBar } from '@/features/setup/first-run'
import { LookingBar } from '@/features/team/door'
import { PersonMenu } from '@/features/team/menu'
import { ProveWindow } from '@/features/team/prove'
import { WorkspaceMenu } from '@/features/workspaces/menu'
import { api, qs } from '@/lib/api'
import { keys } from '@/lib/keys'
import { fade } from '@/lib/look'
import { here } from '@/lib/place'
import { useAccount, useLiveUpdates, useMe } from '@/lib/queries'
import { cn } from '@/lib/utils'

type ShellActions = {
  /** Opens Ask AI next to the screen, sending `question` straight away when there is one. */
  openAssistant: (question?: string) => void
  /** Leaves the chat page for another screen, by default the last one, and keeps the chat open next to it. */
  openBeside: (path?: string) => void
  openSearch: () => void
}
const ShellContext = createContext<ShellActions>({ openAssistant: () => {}, openBeside: () => {}, openSearch: () => {} })
export const useShell = () => use(ShellContext)

/** `root` is what lights it up, when that is more than the address it goes to. */
type Item = { to: string; root?: string; label: string; icon: LucideIcon; brand?: boolean; badge?: number; /** What a teammate needs to see it, one of them is enough. */ rights?: Right[] }
function NavItem({ to, root = to, label, icon: Icon, brand, badge }: Omit<Item, 'rights'>) {
  const { pathname } = useLocation()
  const { setOpenMobile } = useSidebar()
  const active = root === '/' ? pathname === '/' : isAt(pathname, root)
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={label}><NavLink to={to} onClick={() => setOpenMobile(false)}><Icon className={cn(brand && 'text-brand')} /><span>{label}</span></NavLink></SidebarMenuButton>
      {badge ? <SidebarMenuBadge className="text-xs">{badge}</SidebarMenuBadge> : null}
    </SidebarMenuItem>
  )
}
/** The chat on a page of its own, back at the one you last had open. */
function ChatItem() {
  const { pathname } = useLocation(), last = useCurrentThread()
  return <NavItem to={isAt(pathname, '/chat') ? pathname : chatPath(last)} root="/chat" label="Ask AI" icon={Sparkles} brand />
}
function IconAction({ label, icon: Icon, onClick }: { label: string; icon: LucideIcon; onClick: () => void }) {
  return <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick}><Icon /></Button></TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>
}
/** Opens something over the page, so on a small screen the menu gets out of the way. */
function TopAction({ onOpen, ...props }: { onOpen: () => void } & React.ComponentProps<typeof Button>) {
  const { setOpenMobile } = useSidebar()
  return <Button size="sm" {...props} onClick={() => { setOpenMobile(false); onOpen() }} />
}

const isAt = (pathname: string, root: string) => pathname === root || pathname.startsWith(`${root}/`)
/** On the chat page the address says which chat is open. Elsewhere it is the one in the panel. */
const threadInView = () => { const [, page, id] = here().split('/'); return page === 'chat' ? id ?? null : currentThread() }

export function Shell() {
  useLiveUpdates()
  const [searchOpen, setSearchOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const { pathname, search } = useLocation(), navigate = useNavigate()
  // The chat has a page of its own, so there the panel stays away.
  const chatting = isAt(pathname, '/chat')
  const work = useRef('/'), mayAsk = useRef(true)
  useEffect(() => { if (!chatting) work.current = pathname + search }, [chatting, pathname, search])
  const openAssistant = (text?: string) => {
    if (!mayAsk.current) return
    const open = threadInView()
    if (!chatting) setAssistantOpen(true)
    // When it is open already, the cursor is all that shows the click did something.
    if (!text) return document.querySelector<HTMLElement>('[data-ask-box]')?.focus()
    const id = ask(open, { text, model: chatModel(open), path: chatting ? undefined : (pathname + search).slice(0, 4000) })
    // One question at a time. The next one waits in the box.
    if (!id) return setDraft(open, d => ({ text: d.text.trim() ? `${d.text.trimEnd()}\n${text}` : text }))
    openThread(id)
    if (chatting) void navigate(`/chat/${id}`)
  }
  const openBeside = useCallback((path?: string) => { openThread(threadInView()); if (innerWidth >= 1024) setAssistantOpen(true); void navigate(path ?? work.current) }, [navigate])
  const toggle = useRef(() => {})
  toggle.current = () => { if (chatting) openAssistant(); else if (mayAsk.current) setAssistantOpen(o => !o) }
  // Questions can also come from anywhere through the "crm:ask" event, and AI can take you to a screen.
  const latest = useRef(openAssistant)
  latest.current = openAssistant
  useEffect(() => {
    const onAsk = (e: Event) => latest.current((e as CustomEvent<{ message?: string }>).detail?.message)
    const onOpen = (e: Event) => {
      const { threadId, path } = (e as CustomEvent<{ threadId: string; path: string }>).detail
      // Only while that chat is in view. Nobody wants to be taken away from what they do meanwhile.
      if (threadId !== threadInView() || !document.querySelector('[data-ask-box]')) return
      if (here().startsWith('/chat')) return openBeside(path)
      // Where the panel lies over the screen, it makes way for what it opened.
      if (innerWidth < 1024) setAssistantOpen(false)
      void navigate(path)
    }
    window.addEventListener('crm:ask', onAsk)
    window.addEventListener('crm:open', onOpen)
    return () => { window.removeEventListener('crm:ask', onAsk); window.removeEventListener('crm:open', onOpen) }
  }, [navigate, openBeside])
  const { resolvedTheme, setTheme } = useTheme()
  const { openDialer, dialing } = usePhone()
  const { data: account } = useAccount()
  // Alone, and for owners and admins, everything is there. Looking at it as somebody else, nobody asks AI or calls in their name.
  const me = useMe(), may = (right: Right) => !me || (me.rights[right] && !(me.lookingAs && (right === 'ai' || right === 'calls')))
  mayAsk.current = may('ai')
  const calls = may('calls'), asks = !chatting && may('ai')
  // As many as the list there shows, which goes by whose it is set to.
  const { who } = useInboxOf(), { data: unread } = useQuery({ queryKey: ['conversations', 'unread', who], queryFn: () => api.get<{ count: number }>(`/conversations/unread${qs({ who })}`) })
  const { data: review } = useQuery({ queryKey: ['approvals', 'count'], queryFn: () => api.get<{ count: number }>('/ai/approvals/count') })
  useAlerts()
  // Seen in the browser's tab bar while you are on another page.
  useEffect(() => { document.title = unread?.count ? `(${unread.count}) Homou` : 'Homou' }, [unread?.count])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return
      if (e.key === 'k') { e.preventDefault(); setSearchOpen(o => !o) }
      if (e.key === 'j') {
        e.preventDefault()
        // What you are typing in an open sheet is saved when you leave it.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        toggle.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const main: Item[] = [
    { to: '/', label: 'Home', icon: House },
    { to: '/conversations', label: 'Conversations', icon: MessagesSquare, badge: unread?.count },
    { to: '/contacts', label: 'Contacts', icon: Users },
    { to: '/companies', label: 'Companies', icon: Building2 },
    { to: '/opportunities', label: 'Opportunities', icon: KanbanSquare },
    { to: '/calendar', label: 'Calendar', icon: CalendarDays },
    { to: '/tasks', label: 'Tasks', icon: CircleCheckBig },
  ]
  const outreach: Item[] = [
    { to: '/segments', label: 'Segments', icon: Target, rights: me?.groups?.segments ? undefined : ['setup'] },
    { to: '/projects', label: 'Projects', icon: FolderKanban, rights: me?.groups?.projects.length ? undefined : ['setup'] },
    { to: '/leads', label: 'Find leads', icon: ScanSearch, rights: ['leads'] },
    { to: '/sites', label: 'Websites', icon: Globe },
    { to: '/forms', label: 'Forms', icon: ClipboardList },
  ]
  const automate: Item[] = [
    { to: '/workflows', label: 'Automations', icon: Zap, rights: ['automations', 'bulk'] },
    { to: '/agents', label: 'AI Agents', icon: Bot, rights: ['automations'] },
    { to: '/review', label: 'For review', icon: Inbox, badge: review?.count },
    { to: '/reports', label: 'Reports', icon: ChartNoAxesColumn, rights: ['reports'] },
    { to: '/files', label: 'Files', icon: FolderClosed },
  ]
  return (
    <ShellContext value={{ openAssistant, openBeside, openSearch: () => setSearchOpen(true) }}>
      <SidebarProvider className="h-svh overflow-hidden" style={{ '--sidebar-width': '14rem' } as React.CSSProperties}>
        <Sidebar>
          <SidebarHeader className="top-row relative gap-1.5 p-2">
            {/* On a Mac the window's buttons have the first row, with nothing of ours but the bell at its other end. It is gone before it would pass behind them as the menu folds away. */}
            <div className="mt-[max(0px,calc(var(--room-top-left)-0.75rem))] flex h-7 items-center gap-2 pr-10 pl-2">
              <WorkspaceMenu>
                {account?.logo ? <img data-film="logo" src={account.logo} alt={account.businessName ? '' : 'Logo'} className="h-6 max-w-24 shrink-0 object-contain" /> : <span data-film="mark" className="size-5 shrink-0"><Mark ofWord={account?.businessName === ''} /></span>}
                <span data-film="name" className={cn('h-5 font-semibold tracking-tight', account?.businessName && 'truncate')}>{account && (account.businessName || (!account.logo && <Letters />))}</span>
              </WorkspaceMenu>
            </div>
            <NotificationsMenu className="absolute top-[max(0.5rem,calc((var(--room-top-left)-1.75rem)/2))] right-4 in-[.app]:transition-opacity in-[.app]:delay-100 in-[.app]:duration-75 in-[.app]:group-data-[state=collapsed]:opacity-0 in-[.app]:group-data-[state=collapsed]:delay-0" />
            <ProjectSwitcher />
            <TopAction variant="outline" className="justify-start gap-2 px-2 font-normal text-muted-foreground shadow-none" onOpen={() => setSearchOpen(true)}><Search />Search<Kbd className="ml-auto">{keys('⌘K')}</Kbd></TopAction>
            {may('ai') && <SidebarMenu><ChatItem /></SidebarMenu>}
          </SidebarHeader>
          <SidebarContent>
            {[main, outreach, automate].map(items => items.filter(({ rights }) => !rights || rights.some(may))).map((items, i) => items.length > 0 && (
              <SidebarGroup key={i} className="py-1"><SidebarGroupContent><SidebarMenu className="gap-0.5">{items.map(({ rights: _, ...item }) => <NavItem key={item.to} {...item} />)}</SidebarMenu></SidebarGroupContent></SidebarGroup>
            ))}
          </SidebarContent>
          <SidebarFooter className="border-t p-2">
            <HoldLine />
            <SupabaseLine />
            <PersonMenu />
            <SidebarMenu><NavItem to="/settings" label="Settings" icon={Settings} /></SidebarMenu>
          </SidebarFooter>
        </Sidebar>
        {/* With the menu folded away or out of sight, top bars make room for the window's buttons on a Mac. */}
        <div data-frame className="flex min-w-0 flex-1 flex-col peer-data-[state=expanded]:[--menu-beside:1]">
          <LookingBar />
          <SetupBar />
          <WayBack />
          <ConnectionBanner />
          <ResearchBanner />
          {/* The room top bars leave at their right end, for these buttons and for the window's own on Windows and Linux. With the panel beside the screen, they are above the panel instead. */}
          <div data-frame style={{ '--top-buttons': 1 + Number(calls) + Number(asks) } as React.CSSProperties} className={cn('relative flex min-h-0 flex-1 [--top-end:calc(0.75rem+var(--top-buttons)*2rem+var(--room-right))] sm:[--top-end:calc(1.5rem+var(--top-buttons)*2rem+var(--room-right))]', asks && assistantOpen && 'lg:[--top-end:1rem]')}>
            <SidebarInset className="min-w-0 overflow-clip"><Screens /></SidebarInset>
            {/* Part of the frame and not of a screen, so they stay put wherever you go, and the panel opens underneath them. */}
            <div data-top-buttons className="absolute top-1.5 right-[calc(0.5rem+var(--room-right))] z-41 flex sm:right-[calc(0.75rem+var(--room-right))] print:hidden">
              {calls && <IconAction label={dialing ? 'Close dialer' : 'Open dialer'} icon={Phone} onClick={openDialer} />}
              <IconAction label={resolvedTheme === 'dark' ? 'Light mode' : 'Dark mode'} icon={resolvedTheme === 'dark' ? Sun : Moon} onClick={() => void fade(() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'))} />
              {asks && <AskButton open={assistantOpen} onClick={() => setAssistantOpen(o => !o)} />}
            </div>
            <AssistantPanel open={asks && assistantOpen} onOpenChange={setAssistantOpen} />
          </div>
        </div>
      </SidebarProvider>
      <CommandPalette open={searchOpen} onOpenChange={setSearchOpen} />
      <RecordSheets />
      <AppEvents />
      <NeedWindow />
      <HostNext />
      <ProveWindow />
    </ShellContext>
  )
}
