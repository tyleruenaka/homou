import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { KNOWN_ACCOUNTS, newAccountId, onSite, PRIVATE_PATH, type Account } from '@shared/accounts'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { macApp, tellApp, useAppAbout } from '@/features/leads/app'
import { TheApp, useApp } from '@/features/leads/browser-view'
import { nameOfSite } from '@/features/leads/data'
import { PlatformView } from '@/features/leads/platform-view'
import { SiteBar } from '@/features/leads/site-bar'
import { useWhomToAsk } from '@/features/needs/use-need'
import { own } from '@/lib/place'
import { useTeam } from '@/lib/queries'
import { signedInTo } from './data'

type Props = { open: boolean; site: Account | null; accounts: Account[]; onPick: (site: Account) => void; onClose: () => void; onReady: (id: string) => void }
export function AccountDialog({ open, site, accounts, onPick, onClose, onReady }: Props) {
  const whom = useWhomToAsk('/settings/connections'), here = !whom && !!macApp?.accounts
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      {here && site ? (
        <DialogContent className="flex h-[calc(100svh-3rem-var(--room-top))] max-h-208 flex-col gap-3 p-4 sm:max-w-4xl" onInteractOutside={e => e.preventDefault()}><SignIn open={open} site={site} known={accounts.some(a => a.id === site.id)} onReady={onReady} /></DialogContent>
      ) : <DialogContent className="sm:max-w-md">{whom ? <AskOwner whom={whom} /> : here ? <PickSite accounts={accounts} onPick={onPick} /> : macApp ? <OldApp /> : <InBrowser />}</DialogContent>}
    </Dialog>
  )
}

const AskOwner = ({ whom }: { whom: string }) => <DialogHeader><DialogTitle>Ask {whom} to add an account</DialogTitle><DialogDescription>An owner signs in to it in the Homou app, and turns on the automation that uses it.</DialogDescription></DialogHeader>
function InBrowser() {
  const app = useApp()
  return (
    <>
      <DialogHeader><DialogTitle>You need the Homou desktop app for this</DialogTitle><DialogDescription>You sign in on the site's own page inside the app, and AI reads the site from there. Your sign-in never leaves that computer. {app?.says}</DialogDescription></DialogHeader>
      {app?.button && <DialogFooter><TheApp info={app.button} quiet={false} /></DialogFooter>}
    </>
  )
}
function OldApp() {
  const downloaded = !!useAppAbout()
  return (
    <>
      <DialogHeader><DialogTitle>Update the app first</DialogTitle><DialogDescription>This version of the Homou app cannot sign in to accounts yet. {!downloaded && 'Open Terminal in the folder of the CRM, run "npm run app" again, and then open the new Homou.'}</DialogDescription></DialogHeader>
      {downloaded && <DialogFooter><Button asChild><Link to="/settings/data">See updates</Link></Button></DialogFooter>}
    </>
  )
}

function PickSite({ accounts, onPick }: Pick<Props, 'accounts' | 'onPick'>) {
  const [typed, setTyped] = useState(''), text = typed.trim(), left = KNOWN_ACCOUNTS.filter(k => !accounts.some(a => onSite(k.url, a.url)))
  const pick = (name: string, url: string) => onPick(accounts.find(a => onSite(url, a.url)) ?? { id: newAccountId(own('account')), name, url, signedOut: false })
  const go = () => {
    const url = /\s/.test(text) ? null : URL.parse(`https://${text.replace(/^https?:\/\//i, '')}`)
    if (!url?.hostname.includes('.')) return void toast.error('That is not a web address. It should look like app.example.com')
    pick(nameOfSite(url.href) || url.hostname, PRIVATE_PATH.test(url.pathname) ? url.origin : url.href)
  }
  return (
    <>
      <DialogHeader><DialogTitle>Add an account</DialogTitle><DialogDescription>You sign in on the site's own page, once. Homou never sees your password. AI only reads there, and never clicks or posts anything.</DialogDescription></DialogHeader>
      {left.length > 0 && (
        <>
          <ul className="grid grid-cols-2 gap-2">{left.map(k => <li key={k.name}><Button variant="outline" className="w-full justify-start font-normal" onClick={() => pick(k.name, k.url)}>{k.name}</Button></li>)}</ul>
          <div className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">or any other</div>
        </>
      )}
      <form className="grid gap-1.5" onSubmit={e => { e.preventDefault(); if (text) go() }}>
        <Label htmlFor="account-url">Address</Label>
        <div className="flex gap-2"><Input id="account-url" spellCheck={false} autoComplete="off" placeholder="app.example.com" value={typed} onChange={e => setTyped(e.target.value)} /><Button type="submit" variant={text ? 'default' : 'outline'} disabled={!text}>Open</Button></div>
      </form>
    </>
  )
}

function SignIn({ open, site, known, onReady }: { open: boolean; site: Account; known: boolean; onReady: (id: string) => void }) {
  const [unsure, setUnsure] = useState(false), team = useTeam().length > 0
  const kept = useRef(Promise.resolve(known))
  const done = useMutation({
    mutationFn: async (anyway: boolean) => {
      const now = await tellApp({ do: 'signed-in', id: site.id }) as { in: boolean; url: string } | undefined
      if (!now?.in && !anyway) return false
      const url = now?.url ?? site.url
      await signedInTo({ ...site, url }, known && onSite(url, site.url))
      return true
    },
    onSuccess: sure => { if (sure) onReady(site.id); else setUnsure(true) },
  })
  const finish = (anyway: boolean) => { const saving = done.mutateAsync(anyway).catch(() => false); if (!known) kept.current = saving }
  return (
    <>
      <DialogHeader><DialogTitle>Sign in to {site.name}</DialogTitle><DialogDescription>Sign in like you normally do, then click Done.</DialogDescription></DialogHeader>
      <div className="flex min-h-0 flex-1 flex-col border pb-px">{open && <SignInPage site={site} kept={kept} />}</div>
      <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-3">
        <p role="status" className="min-w-52 flex-1 text-[13px] text-pretty text-muted-foreground">{unsure ? <span className="text-foreground">This still looks like a sign-in page. Finish signing in, then click Done again.</span> : team && 'Other owners can use it too.'}</p>
        {unsure && <Button variant="ghost" disabled={done.isPending} onClick={() => finish(true)}>Use it anyway</Button>}
        <Button disabled={done.isPending} onClick={() => finish(false)}>{done.isPending && <Spinner />}Done</Button>
      </div>
    </>
  )
}
function SignInPage({ site, kept }: { site: Account; kept: RefObject<Promise<boolean>> }) {
  useEffect(() => {
    const leave = () => {
      void tellApp({ do: 'close', id: site.id })
      void kept.current.then(saved => { if (!saved) void tellApp({ do: 'forget', id: site.id }) })
    }
    addEventListener('pagehide', leave)
    return () => { removeEventListener('pagehide', leave); leave() }
  }, [site.id])
  return <><div className="flex shrink-0 border-b"><SiteBar site={site} /></div><PlatformView site={site} /></>
}
