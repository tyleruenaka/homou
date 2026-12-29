import { useMutation } from '@tanstack/react-query'
import { Check, Copy, ExternalLink, PanelRight } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { AppInfo, LeadSite } from '@shared/leads'
import { BrandLogo, brandAt } from '@/components/app/brand-logo'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { api, showError } from '@/lib/api'
import { at } from '@/lib/place'
import { TEAM_DOOR, useMe } from '@/lib/queries'
import { hostOf, useAppInfo, useSiteCheck } from './data'
import { PickFile, WatchSwitch } from './exports'

/** Windows that were opened next to the CRM, so a second click brings the same one back. */
const windows = new Map<string, Window>()
function openBeside(site: LeadSite) {
  const known = windows.get(site.id)
  if (known && !known.closed) return known.focus()
  // Next to this window when there is room for it, or else over its right half.
  const { availWidth, availHeight, availLeft = 0, availTop = 0 } = screen as Screen & { availLeft?: number; availTop?: number }, right = availLeft + availWidth - (screenX + outerWidth)
  const width = Math.round(right > 600 ? right : Math.max(480, availWidth / 2)), made = open('about:blank', '_blank', `popup,width=${width},height=${availHeight},left=${availLeft + availWidth - width},top=${availTop}`)
  if (!made) return void toast.error('Your browser blocked the window. Allow pop-ups for the CRM, then try again.')
  // It may not know who opened it, or it could send the CRM somewhere else.
  made.opener = null
  made.location.href = site.url
  windows.set(site.id, made)
}

/** A platform in an ordinary browser tab: right here when it allows that, and otherwise the ways there are. */
export function BrowserView({ site, quiet }: { site: LeadSite; /** Something else on the page asks for attention. */ quiet: boolean }) {
  const { data } = useSiteCheck(site.url), app = useApp()
  if (!data) return <div role="status" className="grid min-h-0 flex-1 place-items-center text-[13px] text-muted-foreground"><span className="flex items-center gap-2"><Spinner />Opening {hostOf(site.url)}</span></div>
  if (data.embeddable) return <iframe key={`${site.id} ${site.url}`} src={at(`/api/leads/frame/${site.id}`)} title={site.name} className="min-h-0 w-full flex-1 border-0 bg-white" />
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="cols-96 max-w-5xl items-start gap-8 p-4 md:p-6">
        <section className="flex flex-col items-start gap-4">
          <BrandLogo brand={brandAt(site.url)} name={site.name} className="size-10" />
          <div className="space-y-1.5">
            <h2 className="text-lg font-medium tracking-tight text-balance">{app ? `${site.name} opens right here in the Homou app` : `${site.name} needs a window of its own`}</h2>
            <p className="text-sm text-pretty text-muted-foreground">{app ? `In a browser it needs a window of its own, because ${data.reason}. ${app.says}` : `${data.reason}. It works next to the CRM.`}</p>
          </div>
          <div className="flex flex-wrap gap-2">{app?.button && <TheApp info={app.button} quiet={quiet} />}<Button variant={quiet || app?.button ? 'outline' : 'default'} onClick={() => openBeside(site)}><PanelRight />Open beside the CRM</Button></div>
        </section>
        <section aria-label="Bring in your exports" className="space-y-4 rounded-lg border p-4">
          <div><h3 className="text-[13px] font-medium">Then export your list as a CSV file</h3><p className="text-xs text-pretty text-muted-foreground">Drop it anywhere on this page, or let it come in by itself.</p></div>
          <WatchSwitch />
          <PickFile variant="outline" size="sm">Choose a file</PickFile>
        </section>
      </div>
    </div>
  )
}
/** For a platform that is shown right here, and would be easier to use with more room. */
export function BesideButton({ site }: { site: LeadSite }) {
  const { data } = useSiteCheck(site.url)
  return data?.embeddable ? <Button variant="ghost" size="sm" className="mr-2 ml-auto shrink-0 text-muted-foreground" onClick={() => openBeside(site)}><PanelRight /><span className="max-sm:sr-only">Open beside the CRM</span></Button> : null
}
/** What the desktop app would do here. Null for a teammate: theirs would be a CRM of its own. */
export function useApp(): { says: string; button: AppInfo | null } | null {
  const { data } = useAppInfo(), me = useMe()
  if (TEAM_DOOR) return me?.role === 'owner' ? { says: 'Use the app on the computer you put your CRM online from.', button: null } : null
  return { says: data?.inApp ? 'You have it already: open Homou on this computer.' : '', button: data && !data.inApp ? data : null }
}
const LINE = 'npm run app'
/** Opens the app when it was made in this folder already, says how to make it, or leads to the download. */
export function TheApp({ info, quiet }: { info: AppInfo; quiet: boolean }) {
  const open = useMutation({ mutationFn: () => api.post('/leads/app/open'), onSuccess: () => toast.success('The app is opening'), onError: showError }), [copied, setCopied] = useState(false), variant = quiet ? 'outline' : 'default'
  if (!info.mac) return <Button asChild variant={variant}><a href="https://homou.io/#download" target="_blank" rel="noreferrer">Get the app<ExternalLink /></a></Button>
  if (info.built) return <Button variant={variant} disabled={open.isPending} onClick={() => open.mutate()}>{open.isPending ? <Spinner /> : <ExternalLink />}Open the app</Button>
  return (
    <Popover onOpenChange={() => setCopied(false)}>
      <PopoverTrigger asChild><Button variant={variant}>Get the app</Button></PopoverTrigger>
      <PopoverContent className="w-80 space-y-3 text-[13px]" align="center">
        <p className="text-pretty text-muted-foreground">It is the same CRM in a window of its own, made on this Mac in a minute or two.</p>
        <ol className="list-decimal space-y-2 pl-4 marker:text-muted-foreground">
          <li>Open Terminal in the folder of the CRM.</li>
          <li>Type this line and press Return.
            <span className="mt-1.5 flex items-center gap-1 rounded-md bg-muted py-0.5 pr-0.5 pl-2.5 font-mono text-xs"><span className="flex-1 select-all">{LINE}</span><Button variant="ghost" size="icon-xs" aria-label="Copy the line" onClick={() => void navigator.clipboard.writeText(LINE).then(() => setCopied(true), () => {})}>{copied ? <Check className="text-success" /> : <Copy />}</Button></span></li>
          <li>Open Homou, which is now in that folder. You can drag it to your Dock.</li>
        </ol>
      </PopoverContent>
    </Popover>
  )
}
