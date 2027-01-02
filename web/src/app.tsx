import { QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider, useTheme } from 'next-themes'
import { useEffect, useLayoutEffect } from 'react'
import { createBrowserRouter, isRouteErrorResponse, Link, Navigate, useLocation, useRouteError } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import type { Right } from '@shared/team'
import { ConfirmProvider } from '@/components/app/confirm'
import { Shell } from '@/components/app/shell'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PhoneProvider } from '@/features/phone/phone-provider'
import { FirstRun } from '@/features/setup/first-run'
import { Gate, guarded, joining } from '@/features/team/door'
import { AWAY } from '@/features/settings/online-away'
import { START_IT } from '@/lib/keys'
import { showLook } from '@/lib/look'
import { BASE } from '@/lib/place'
import { askForBasics, queryClient } from '@/lib/queries'
import { reload } from '@/lib/reload'

function RouteError() {
  const error = useRouteError()
  // The first picture of the opening would lie over it.
  useLayoutEffect(() => { delete document.documentElement.dataset.opening }, [])
  const missing = isRouteErrorResponse(error) && error.status === 404
  // Screens load when you first open them, which fails when the CRM is off or was updated since this tab was opened.
  const unreachable = error instanceof Error && /imported module|module script|preload CSS/i.test(error.message)
  return (
    <div className="glass-pane relative grid h-full place-items-center p-6 text-center">
      <div className="top-row absolute inset-x-0 top-0 h-(--top-h)" />
      <div className="space-y-3">
        <p className="text-lg font-semibold">{missing ? 'Page not found' : unreachable ? 'This screen could not be opened' : 'This screen hit a problem'}</p>
        {!missing && <p className="max-w-md text-muted-foreground">{unreachable ? `The CRM may have stopped. ${START_IT}, then reload.` : error instanceof Error ? error.message : 'Unknown error'}</p>}
        <div className="flex justify-center gap-2">{!missing && <Button variant={unreachable ? 'default' : 'outline'} onClick={() => void reload()}>Reload</Button>}{!unreachable && <Button asChild><Link to="/">Go home</Link></Button>}</div>
      </div>
    </div>
  )
}
type Load = () => Promise<{ default: React.ComponentType }>
const loads: Load[] = []
const lazy = (load: Load) => { loads.push(load); return load }
/** `rights`: what a teammate needs for it, one of them is enough. The router fetches a screen before it leaves the last one, so there is never an empty one or a spinner in between. Without the fallback, one that cannot be fetched stays blank instead of showing the error. */
const page = (path: string, load: Load, ...rights: Right[]) => ({ path, lazy: () => load().then(m => ({ Component: rights.length ? guarded(m.default, ...rights) : m.default })), hydrateFallbackElement: <></>, errorElement: <RouteError /> })
const Home = lazy(() => import('@/pages/home'))
const Chat = lazy(() => import('@/pages/chat'))
const FindLeads = lazy(() => import('@/pages/find-leads'))
const Conversations = lazy(() => import('@/pages/conversations'))
const Contacts = lazy(() => import('@/pages/contacts'))
const Contact = lazy(() => import('@/pages/contact'))
const Companies = lazy(() => import('@/pages/companies'))
const Company = lazy(() => import('@/pages/company'))
const Opportunities = lazy(() => import('@/pages/opportunities'))
const CalendarPage = lazy(() => import('@/pages/calendar'))
const Tasks = lazy(() => import('@/pages/tasks'))
const Workflows = lazy(() => import('@/pages/workflows'))
const WorkflowPage = lazy(() => import('@/pages/workflow'))
const NewAutomation = lazy(() => import('@/pages/new-automation'))
const Agents = lazy(() => import('@/pages/agents'))
const Agent = lazy(() => import('@/pages/agent'))
const Approvals = lazy(() => import('@/pages/approvals'))
const Reports = lazy(() => import('@/pages/reports'))
const Files = lazy(() => import('@/pages/files'))
const Registration = lazy(() => import('@/pages/registration'))
const Settings = lazy(() => import('@/pages/settings'))
const Sites = lazy(() => import('@/pages/sites'))
const NewSite = lazy(() => import('@/pages/new-site'))
const SitePage = lazy(() => import('@/pages/site'))
const Forms = lazy(() => import('@/pages/forms'))
const FormPage = lazy(() => import('@/pages/form'))
const Setup = lazy(() => import('@/pages/setup'))

/** Campaigns and workflows became automations. Old bookmarks and links still arrive. */
const TABS: Record<string, string> = { results: 'email-stats', mailboxes: 'mailboxes', blocklist: 'never-email' }
function Moved() {
  const { pathname, search } = useLocation(), params = new URLSearchParams(search), tab = TABS[params.get('tab') ?? '']
  if (pathname.startsWith('/automations')) return <Navigate replace to={`/workflows${pathname.slice('/automations'.length)}${search}`} />
  if (/^\/(segments|projects)/.test(pathname)) return <Navigate replace to={`/settings${pathname}${search}`} />
  const [, id] = /^\/campaigns\/([\w-]{20,})/.exec(pathname) ?? []
  if (id) return <Navigate replace to={`/workflows/${id}`} />
  if (tab) params.set('tab', tab); else params.delete('tab')
  return <Navigate replace to={params.has('new') ? '/workflows/new' : `/workflows${params.size ? `?${params}` : ''}`} />
}

// Whoever comes with a link is nobody yet.
if (!joining() && !AWAY) askForBasics()
/** One by one while nothing else is going on. After that every screen opens at once, also when the CRM stops meanwhile. */
async function fetchAhead() { for (const load of loads) { await new Promise(done => setTimeout(done, 50)); await load().catch(() => { /* tried again when it is opened */ }) } }
setTimeout(fetchAhead, 1500)

export const router = createBrowserRouter([{
  element: <FirstRun><PhoneProvider><Shell /></PhoneProvider></FirstRun>, errorElement: <RouteError />,
  children: [
    page('/', Home), page('/chat/:id?', Chat, 'ai'), page('/leads', FindLeads, 'leads'), page('/conversations/:id?', Conversations), page('/contacts', Contacts), page('/contacts/:id', Contact), page('/companies', Companies), page('/companies/:id', Company),
    page('/opportunities', Opportunities), page('/calendar', CalendarPage), page('/tasks', Tasks), page('/workflows', Workflows, 'automations', 'bulk'), page('/workflows/new', NewAutomation, 'automations'), page('/workflows/:id', WorkflowPage, 'automations'), page('/agents', Agents, 'automations'), page('/agents/:id', Agent, 'automations'),
    page('/review', Approvals), page('/reports/:id?', Reports, 'reports'), page('/files', Files), page('/sites', Sites), page('/sites/new', NewSite, 'setup'), page('/sites/:id', SitePage), page('/forms', Forms), page('/forms/:id', FormPage), page('/settings', Settings), page('/settings/phone/registration', Registration), page('/settings/:section', Settings),
    { path: '/segments', element: <Moved /> }, { path: '/projects', element: <Moved /> }, { path: '/campaigns/*', element: <Moved /> }, { path: '/automations/*', element: <Moved /> },
    // Inside the frame, so the menu stays.
    { path: '*', loader: () => { throw new Response(null, { status: 404 }) }, errorElement: <RouteError /> },
  ],
}, page('/setup', Setup)], { basename: BASE })

/** What lies behind the glass goes with light and dark. */
function KeepLook() {
  const { theme, resolvedTheme } = useTheme()
  useEffect(showLook, [theme, resolvedTheme])
  return null
}

export function App() {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange scriptProps={{ type: 'application/json' }}>
      <KeepLook />
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={300}>
          <ConfirmProvider><Gate><RouterProvider router={router} /></Gate></ConfirmProvider>
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  )
}
