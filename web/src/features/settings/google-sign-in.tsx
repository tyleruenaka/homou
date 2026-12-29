import { useQuery } from '@tanstack/react-query'
import { Check, ChevronRight, CircleAlert, Copy, ExternalLink, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import { FIRST_ID } from '@shared/team'
import type { GoogleStatus, SignInView } from '@shared/views'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { api, qs, showError } from '@/lib/api'
import { at, BASE } from '@/lib/place'
import { TEAM_DOOR, useMe, usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { consoleUrl, LINKS } from './google-steps'

export const useGoogle = () => useQuery({ queryKey: ['google', 'status'], queryFn: () => api.get<GoogleStatus>('/google/status') })
/** Opens a page at Google for the app that is here, with the account it was made in. Google would take the first one that signed in. */
export function useConsole() { const { data: google } = useGoogle(), [{ email }] = usePref<{ email?: string }>('google_steps', {}); return (path: string) => consoleUrl(path, google?.app.clientId, email) }
/** Who looks after the Google app. `owner`: that is you. */
export function useOwner() { const me = useMe(), { nameOf } = usePeople(); return { owner: !me || me.alone || me.role === 'owner', boss: nameOf(FIRST_ID) || 'the owner' } }
export const domainOf = (email: string) => email.split('@')[1] ?? ''
/** Addresses that belong to a person and not to a Workspace. */
export const isPersonal = (domain: string) => /^(gmail|googlemail)\.com$/.test(domain)

// ---- The Google window ----

/** `account` signs in again, `email` is picked at Google already, `calendar` asks for the calendar too, and `mine` is for yourself and not for the team. */
type Asked = { account?: string; email?: string; calendar?: boolean; mine?: boolean }
let asked: (Asked & { tag: string }) | null = null
const listeners = new Set<() => void>()
const setAsked = (next: typeof asked) => { asked = next; for (const fn of listeners) fn() }
/** The desktop app hands Google to the ordinary browser. With the CRM online nobody is signed in there, so it gets a link that is good once. */
export const FROM_APP = navigator.userAgent.includes('Electron') && TEAM_DOOR
/** Opens Google in a window of its own, so this page stays as it is. */
export async function openGoogle(input: Asked = {}) {
  // That window cannot ask for the password, so it is asked for here.
  if (TEAM_DOOR) try { await api.post('/me/prove') } catch (err) { return showError(err) }
  const tag = crypto.randomUUID(), [w, h] = [520, 700]
  let to = `/google/open${qs({ tag, account: input.account, email: input.email, calendar: input.calendar || null, mine: input.mine || null })}`
  if (FROM_APP) try { to = (await api.post<{ url: string }>(to)).url } catch (err) { return showError(err) } else to = at(`/api${to}`)
  const win = window.open(to, 'google-sign-in', `popup,width=${w},height=${h},left=${Math.round(screenX + (outerWidth - w) / 2)},top=${Math.round(screenY + (outerHeight - h) / 2)}`)
  // The desktop app hands it to the browser and has no window to give back.
  if (!win && !navigator.userAgent.includes('Electron')) return void toast.error('Your browser blocked the Google window. Allow pop-ups for this page, then try again.')
  win?.focus()
  setAsked({ ...input, tag })
}
/** The sign-in that is going on, or just ended. */
export function useSignIn() {
  const now = useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn) } }, () => asked)
  const { data } = useQuery({ queryKey: ['google', 'sign-in', now?.tag], queryFn: () => api.get<SignInView>(`/google/open/${now!.tag}`), enabled: !!now, refetchOnWindowFocus: 'always' })
  return now ? { ...now, view: data ?? { state: 'waiting', account: null, email: null, why: null } satisfies SignInView } : null
}
export const closeSignIn = () => setAsked(null)

const strong = 'font-medium text-foreground'
/** How the sign-in is going. `next` is what to do once it worked. */
export function SignInStatus({ next, className }: { next?: ReactNode; className?: string }) {
  const now = useSignIn(), [stuck, setStuck] = useState(false), waiting = now?.view.state === 'waiting'
  useEffect(() => { setStuck(false) }, [now?.tag])
  // Google keeps what went wrong to itself. Whoever comes back before it is done probably got stuck there.
  useEffect(() => {
    if (!waiting) return
    let timer = 0
    const back = () => { timer = window.setTimeout(() => setStuck(true), 1200) }
    window.addEventListener('focus', back)
    return () => { window.removeEventListener('focus', back); clearTimeout(timer) }
  }, [waiting, now?.tag])
  // How it ended has been read once this screen is left.
  const over = useRef(false)
  useEffect(() => { over.current = !!now && !waiting })
  useEffect(() => () => { if (over.current) closeSignIn() }, [])
  const { owner, boss } = useOwner()
  if (!now) return null
  const { view } = now, why = WHY[view.why ?? '']?.(view.email ?? now.email) ?? 'Google did not finish connecting. Try again in a minute.', again = () => openGoogle(now), email = view.email ?? now.email
  return (
    <div role="status" className={cn('rounded-lg border bg-muted/40', view.state === 'failed' && 'border-destructive/30 bg-destructive/5', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 pr-2 pl-3.5">
        {view.state === 'waiting' ? <Spinner className="text-muted-foreground" /> : view.state === 'connected' ? <Check className="size-4 shrink-0 text-success" /> : <CircleAlert className="size-4 shrink-0 text-destructive" />}
        <p className="min-w-44 flex-1 text-pretty">
          {view.state === 'waiting' ? (now.email ? <>Sign in as <b className="font-medium">{now.email}</b> in the Google window.</> : 'Sign in with the account you want in the Google window.')
            : view.state === 'connected' ? <><b className="font-medium">{view.email}</b> is connected.{now.email && now.email !== view.email && ` You picked it at Google instead of ${now.email}.`}</>
            : owner ? why : why.replace(/\byour (Google )?(app|project)\b/gi, (_, google, what) => `the ${google || what === 'project' ? 'Google ' : ''}${what} of this CRM`).replace(/^./, c => c.toUpperCase())}
        </p>
        <div className="flex items-center gap-1.5">
          {view.state === 'waiting' && <Button size="sm" variant="ghost" onClick={again}>Open it again</Button>}
          {view.state === 'failed' && <Button size="sm" variant="outline" onClick={again}>Try again</Button>}
          {view.state === 'connected' && next}
          <Button size="icon-sm" variant="ghost" className="text-muted-foreground" aria-label={waiting ? 'Cancel' : 'Close'} title={waiting ? 'Cancel' : 'Close'} onClick={closeSignIn}><X /></Button>
        </div>
      </div>
      {waiting && <div className="border-t px-3.5 py-2">
        <button type="button" aria-expanded={stuck} onClick={() => setStuck(!stuck)} className="group flex items-center gap-1 rounded-sm text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"><ChevronRight className={cn('size-3.5 transition-transform', stuck && 'rotate-90')} />Did Google stop you?</button>
        {stuck && <Stops email={now.email} onAgain={again} />}
      </div>}
      {view.state === 'failed' && <WhatNext code={view.why ?? ''} email={email ?? undefined} className="border-t px-3.5 py-3" />}
    </div>
  )
}

/** Why Google sent the browser back without a sign-in. */
const WHY: Record<string, (email?: string | null) => string> = {
  denied: () => 'Google was not given permission. Try again and choose Allow.',
  admin: () => 'This Workspace does not allow your app yet.',
  internal: () => 'Your app only lets in the Workspace it was made in.',
  personal: () => 'Your app only lets in the account that made it.',
  address: () => 'Your app does not know the address of the CRM yet.',
  browser: () => 'Google only lets people sign in from an ordinary browser window.',
  expired: () => 'That sign-in took too long or was already used. Try again.',
  unticked: () => 'A permission box was left unticked. Try again and tick every box.',
  wrong_secret: () => 'Google does not accept the secret of your app any more. Make a new one and paste it here.',
  wrong_account: email => `That was another account. Sign in as ${email}. Nothing has changed.`,
  gmail_off: () => 'Gmail is still turned off in your Google project. Turn it on, wait a minute, then try again.',
  calendar_off: () => 'Google Calendar is still turned off in your Google project. Turn it on, wait a minute, then try again.',
  taken: email => `${email ?? 'That mailbox'} is connected here already, for the team or for somebody else in it. Pick another account.`,
  elsewhere: () => 'This sign-in was started in another browser. Start it again in this one.',
  offline: () => 'Could not reach Google. Check your internet, then try again.',
  busy: () => 'Google is busy. Try again in a minute.',
}

/** What fixes it, for everything that is fixed on a page at Google. */
function WhatNext({ code, email, className }: { code: string; email?: string; className?: string }) {
  const { data: google } = useGoogle(), id = google?.app.clientId, at = useConsole(), domain = domainOf(email ?? ''), { owner, boss } = useOwner()
  const body = (() => {
    // The app belongs to the owner, so a teammate cannot open its pages at Google.
    if (!owner && code === 'address') return <><p>Google does not know the address of this CRM yet. Send it to {boss}, who adds it to the Google app once, for the whole team.</p>{google && <CopyLine text={google.app.redirectUri} label="Copy the address" />}</>
    if (!owner && ['testing', 'internal', 'personal', 'full', 'gone', 'gmail_off', 'calendar_off'].includes(code)) return <p>Only {boss} can change that, at Google. Show them what it says.</p>
    switch (code) {
      case 'admin': return isPersonal(domain) ? null : <WorkspaceSteps domain={domain} />
      case 'unverified': return <p>That is normal, because it is your own app. Choose <b className={strong}>Advanced</b>, then <b className={strong}>Go to</b> and the name of your app.{!isPersonal(domain) && ' Allowing the app in the Workspace can take this page away.'}</p>
      case 'testing': return <><p>Your app is not published yet. On the Audience page choose <b className={strong}>Publish app</b>, then try again. Is it grey? The Branding page there first needs a home page, a privacy policy and their domain. You can use {LINKS.home}, {LINKS.privacy} and {LINKS.domain}.</p><Away href={at('auth/audience')}>Open Audience</Away></>
      case 'blocked': return <>
        <p>{isPersonal(domain) ? 'Accounts with Advanced Protection block most apps from outside. Turn that off for this account, or use another one.' : <>Most often the Workspace does not allow the app yet. Its administrator can change that. A personal Gmail address with Advanced Protection blocks most apps too.</>}</p>
        {!isPersonal(domain) && <WorkspaceSteps domain={domain} />}
      </>
      case 'internal': return <><p>On the Audience page choose <b className={strong}>Make external</b>, then <b className={strong}>Publish app</b>, and try again.</p><Away href={at('auth/audience')}>Open Audience</Away></>
      case 'address': return <><p>Open your client, add this under <b className={strong}>Authorized redirect URIs</b> and save. Google can take a few minutes to notice.</p>{google && <CopyLine text={google.app.redirectUri} label="Copy the address" />}<Away href={at(`auth/clients/${id ?? ''}`)}>Open client</Away></>
      case 'personal': return <p>It was made in Personal mode, which cannot be changed later. Make another app that is open to everyone. Settings, Connections, Google shows how.</p>
      case 'browser': return <><p>Open the CRM in Chrome, Safari or another browser, and sign in from there.</p><CopyLine text={location.origin + BASE} label="Copy the address of the CRM" /></>
      case 'full': return <p>An app that Google has not checked itself takes 100 accounts in total, and that number never goes back down. Make a second app in a new project and paste it under Settings, Connections, Google.</p>
      case 'gone': return <><p>Google does not know your app any more. Restore it within 30 days, or make a new one and paste it under Settings, Connections, Google.</p><Away href={at('auth/clients')}>Open clients</Away></>
      case 'gmail_off': case 'calendar_off': return <Away href={at(`apis/library/${code === 'gmail_off' ? 'gmail' : 'calendar-json'}.googleapis.com`)}>{code === 'gmail_off' ? 'Turn on Gmail' : 'Turn on Calendar'}</Away>
      default: return null
    }
  })()
  return body && <div className={cn('space-y-2.5 text-[13px] text-pretty text-muted-foreground', className)}>{body}</div>
}

/** What Google's own page says, word for word where it can be, and what to do then. */
const STOPS: { code: string; says: string; more: string }[] = [
  { code: 'admin', says: 'Access blocked', more: 'admin_policy_enforced, or your administrator needs to review the app' },
  { code: 'unverified', says: 'Google hasn’t verified this app', more: '' },
  { code: 'testing', says: 'The app has not completed verification', more: 'Error 403: access_denied' },
  { code: 'blocked', says: 'This app is blocked', more: '' },
  { code: 'address', says: 'The request is invalid', more: 'Error 400: redirect_uri_mismatch' },
  { code: 'internal', says: 'Can only be used within its organization', more: 'Error 403: org_internal' },
  { code: 'personal', says: 'This account cannot use the app', more: 'client_user_mismatch' },
  { code: 'full', says: 'Sign-in is temporarily disabled for this app', more: '' },
  { code: 'browser', says: 'The request does not comply with Google’s policies', more: 'Error 403: disallowed_useragent' },
  { code: 'gone', says: 'The client was not found, or deleted', more: 'invalid_client or deleted_client' },
]
function Stops({ email, onAgain }: { email?: string; onAgain: () => void }) {
  const [all, setAll] = useState(false), [open, setOpen] = useState<string | null>(null)
  return (
    <div className="pt-2 pb-1.5">
      <p className="mb-1.5 text-[13px] text-muted-foreground">What does its page say?</p>
      <ul className="divide-y rounded-md border bg-background">
        {(all ? STOPS : STOPS.slice(0, 4)).map(s => (
          <li key={s.code}>
            <button type="button" aria-expanded={open === s.code} onClick={() => setOpen(open === s.code ? null : s.code)} className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-[13px] outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
              <span className="min-w-0 flex-1"><span className="font-medium">{s.says}</span>{s.more && <span className="text-muted-foreground"> · {s.more}</span>}</span>
              <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open === s.code && 'rotate-90')} />
            </button>
            {open === s.code && <div className="space-y-3 px-3 pt-1 pb-3"><WhatNext code={s.code} email={email} /><Button size="sm" variant="outline" onClick={onAgain}>Try again</Button></div>}
          </li>
        ))}
      </ul>
      {!all && <button type="button" onClick={() => setAll(true)} className="mt-2 rounded-sm text-[13px] text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">Something else</button>}
    </div>
  )
}

// ---- Allowing the app in a Workspace ----

/** What the administrator of a Workspace does once, so that all its mailboxes can sign in. */
export function WorkspaceSteps({ domain }: { domain?: string }) {
  const { data: google } = useGoogle()
  return (
    <div className="space-y-3 text-[13px] text-pretty text-muted-foreground">
      <p>Sign in to Google Admin as an administrator{domain && <> of <b className={strong}>{domain}</b></>}. Once is enough for all its mailboxes.</p>
      <Away href="https://admin.google.com/ac/owl">Open Google Admin</Away>
      <ol className="list-decimal space-y-1.5 pl-4.5 marker:tabular-nums">
        <li>Choose <b className={strong}>Manage app access</b>, then <b className={strong}>Configure new app</b>.</li>
        <li>Paste this client ID, choose <b className={strong}>Search</b> and pick your app.{google?.app.clientId && <CopyLine text={google.app.clientId} label="Copy the client ID" />}</li>
        <li>Leave everyone selected and choose <b className={strong}>Continue</b>.</li>
        <li>Pick <b className={strong}>Trusted</b>, then <b className={strong}>Continue</b> and <b className={strong}>Finish</b>.</li>
      </ol>
      <p>It usually works within minutes. Google says it can take up to 24 hours.</p>
    </div>
  )
}
export function WorkspaceDialog({ domain, open, onOpenChange }: { domain?: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader><DialogTitle>Allow your app in {domain || 'a Workspace'}</DialogTitle><DialogDescription>Only needed when Google shows “Access blocked” or “This app is blocked” for an address there.</DialogDescription></DialogHeader>
        <WorkspaceSteps domain={domain} />
      </DialogContent>
    </Dialog>
  )
}

/** `about` is for screen readers, when several of these say the same. */
export const Away = ({ href, about, children }: { href: string; about?: string; children: ReactNode }) => <Button asChild variant="outline" size="sm" className="shrink-0 text-foreground"><a href={href} target="_blank" rel="noreferrer" aria-label={about}>{children}<ExternalLink /></a></Button>
export function CopyLine({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t) }, [copied])
  return (
    <span className="mt-1.5 flex w-fit max-w-full items-center gap-1 rounded-md border bg-muted/40 py-0.5 pr-0.5 pl-2 text-foreground">
      <code className="min-w-0 text-xs wrap-anywhere">{text}</code>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={copied ? 'Copied' : label} title={copied ? 'Copied' : label} onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => toast.error('Your browser did not let the CRM copy it. Select the text and copy it yourself.'))}>{copied ? <Check className="text-success" /> : <Copy />}</Button>
    </span>
  )
}
