import { ChevronDown } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { DEFAULT_EMAIL, DEFAULT_SENDING, type Protection as Rules } from '@shared/campaigns'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { windowsText } from '@/features/workflows/email-text'
import { SendTimes } from '@/features/workflows/settings-tab'
import { cn } from '@/lib/utils'
import { Amount, patchProtection, useProtection } from './mailbox-parts'
import { sayBlock, useNeverEmail } from './never-email'

/** What counts for every automation and every mailbox. */
export function Protection() {
  const { data: rules } = useProtection(), { data: blocked } = useNeverEmail(), [more, setMore] = useState(false), [round, setRound] = useState(0)
  const set = (patch: Partial<Rules>) => void patchProtection(patch), usual = { ...DEFAULT_SENDING, trackOpens: DEFAULT_EMAIL.trackOpens, trackClicks: DEFAULT_EMAIL.trackClicks, ...rules?.defaults }
  const start = (patch: Rules['defaults']) => rules && set({ defaults: { ...rules.defaults, ...patch } })
  return (
    <section id="protection" aria-labelledby="protection-title" className="scroll-mt-6 space-y-3 pt-5">
      <div><h2 id="protection-title" className="font-medium">Protection</h2><p className="text-[13px] text-pretty text-muted-foreground">Counts for every automation and every mailbox.</p></div>
      {!rules ? <Skeleton className="h-64" /> : (
        <>
          <Rows>
            <Row label="Pause when too many emails bounce" hint="An automation or a mailbox that goes over this stops by itself, and you are told.">{id => <Amount id={id} value={rules.bounceLimit} min={1} max={50} unit="%" className="w-24" onSave={bounceLimit => set({ bounceLimit })} />}</Row>
            <Row label="Most people per company a day" hint="The others there get theirs on another day. Empty means no limit.">{id => <Amount id={id} value={rules.perCompany} min={1} max={1000} unit="people" placeholder="Any" className="w-32" onSave={perCompany => set({ perCompany })} onEmpty={() => set({ perCompany: null })} />}</Row>
            <Row label="Never email" hint={!blocked ? 'Addresses and whole companies that no automation writes to.' : blocked.length ? `${sayBlock(blocked.map(b => b.value))}. No automation writes to them.` : 'Nobody yet. Add addresses or whole companies, or import a list.'}>{() => <Button asChild variant="outline" size="sm"><Link to="/workflows?tab=never-email">Open the list</Link></Button>}</Row>
            <Row label="First email always as plain text" hint="Also in automations that keep their formatting. Plain text lands in the inbox more often.">{id => <Switch id={id} checked={rules.firstPlain} onCheckedChange={firstPlain => set({ firstPlain })} />}</Row>
          </Rows>
          <Collapsible open={more} onOpenChange={setMore}>
            <CollapsibleTrigger asChild><Button variant="ghost" size="sm" className="-ml-2.5 text-muted-foreground"><ChevronDown className={cn('transition-transform', more && 'rotate-180')} />More options</Button></CollapsibleTrigger>
            <CollapsibleContent className="space-y-5 pt-3">
              <Rows><Row label="Emails that have to be out first" hint="Before that, bounces pause nothing. One bad address out of five says little.">{id => <Amount id={id} value={rules.bounceAfter} min={10} max={1000} unit="emails" className="w-32" onSave={bounceAfter => set({ bounceAfter })} />}</Row></Rows>
              <div className="space-y-3">
                <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><h3 className="text-[13px] font-medium">A new list of people starts with</h3><p className="text-[13px] text-pretty text-muted-foreground">Each one can be changed on its own afterwards. The ones you have stay as they are.</p></div>{Object.keys(rules.defaults).length > 0 && <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => void patchProtection({ defaults: {} }).then(() => setRound(n => n + 1))}>Back to the usual</Button>}</div>
                <Rows>
                  <div className="space-y-2.5 px-4 py-3"><div><p className="text-sm">When it sends</p><p className="text-[13px] text-pretty text-muted-foreground">{windowsText(usual.windows)}.</p></div><SendTimes key={round} windows={usual.windows} onChange={windows => start({ windows })} /></div>
                  <Row label="Most emails a day">{id => <Amount id={id} value={usual.dailyLimit} min={1} max={10_000} unit="emails" className="w-32" onSave={dailyLimit => start({ dailyLimit })} />}</Row>
                  <Row label="Most new people a day" hint="Empty means no limit of its own.">{id => <Amount id={id} value={usual.newPerDay} min={1} max={10_000} unit="people" placeholder="Any" className="w-32" onSave={newPerDay => start({ newPerDay })} onEmpty={() => start({ newPerDay: null })} />}</Row>
                  <Row label="Track opens" hint="Adds a small picture to emails with formatting. Needs Cloudflare.">{id => <Switch id={id} checked={usual.trackOpens} onCheckedChange={trackOpens => start({ trackOpens })} />}</Row>
                  <Row label="Track clicks on links" hint="Changes the links in your emails. Needs Cloudflare.">{id => <Switch id={id} checked={usual.trackClicks} onCheckedChange={trackClicks => start({ trackClicks })} />}</Row>
                </Rows>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </>
      )}
    </section>
  )
}
const Rows = ({ children }: { children: ReactNode }) => <div className="grid overflow-hidden rounded-lg border *:-mr-px *:-mb-px *:border-r *:border-b @5xl:grid-cols-2">{children}</div>
function Row({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return <div className="flex min-h-14 items-center gap-x-6 gap-y-2 px-4 py-2.5"><div className="min-w-0 flex-1"><label htmlFor={id} className="text-sm">{label}</label>{hint && <p className="text-[13px] text-pretty text-muted-foreground">{hint}</p>}</div><div className="shrink-0">{children(id)}</div></div>
}
