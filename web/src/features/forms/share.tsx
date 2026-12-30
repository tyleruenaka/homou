import { CodeXml, ExternalLink, Globe, SquareMousePointer } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import type { FormView } from '@shared/forms'
import { QrPicture } from '@/components/app/qr-picture'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CopyLink, shortUrl } from '@/features/calendar/booking-links'
import { NeedNote } from '@/features/needs/line'
import { Group } from '@/features/settings/group'
import { CopyText } from '@/features/settings/widget-install'
import { useSites } from '@/features/sites/data'
import { siteLabel } from '@/features/sites/domain-parts'
import { kindOf } from './new-form'

const WAYS = [['inline', 'In the page', CodeXml], ['popup', 'Button with a popup', SquareMousePointer]] as const
function Embed({ form }: { form: FormView }) {
  const [way, setWay] = useState<string>('inline'), code = way === 'inline' ? form.embed : form.popup
  if (!code) return null
  return (
    <div className="flex flex-col gap-3">
      <ToggleGroup type="single" variant="outline" size="sm" value={way} onValueChange={v => { if (v) setWay(v) }} aria-label="How it shows">{WAYS.map(([k, text]) => <ToggleGroupItem key={k} value={k} className="px-2.5 font-normal data-[state=on]:font-medium">{text}</ToggleGroupItem>)}</ToggleGroup>
      <p className="text-pretty text-muted-foreground">{way === 'inline' ? 'Paste this where the form should show. Website builders have a block for it, often called "Embed" or "Custom code".' : 'Paste this where the button should be. The form opens over the page when somebody clicks it.'}</p>
      <pre className="rounded-lg border bg-muted/50 px-3.5 py-3 font-mono text-[13px] leading-relaxed whitespace-pre-wrap wrap-anywhere">{code}</pre>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><CopyText text={code} label="Copy code" /><p className="min-w-48 flex-1 text-[13px] text-pretty text-muted-foreground">Changes you publish show up there without new code.</p></div>
    </div>
  )
}

function OnSites({ form }: { form: FormView }) {
  const { data: sites } = useSites(), on = new Set(form.sites.map(s => s.id))
  if (!sites) return null
  if (!sites.length) return <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed px-3.5 py-3"><p className="min-w-48 flex-1 text-[13px] text-pretty text-muted-foreground">You have no website here yet. Once you do, the form is one click in its editor.</p><Button variant="outline" size="sm" asChild><Link to="/sites/new">Make a website</Link></Button></div>
  return (
    <ul className="divide-y rounded-lg border">
      {sites.map(s => (
        <li key={s.id} className="flex items-center gap-3 py-2 pr-2 pl-3.5"><Globe className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate">{siteLabel(s, sites)}</span>{on.has(s.id) && <span className="shrink-0 text-[13px] text-muted-foreground">The form is on it</span>}<Button variant="ghost" size="sm" asChild><Link to={`/sites/${s.id}${on.has(s.id) ? '' : `?add=form:${form.id}`}`}>{on.has(s.id) ? 'Open' : 'Add it there'}</Link></Button></li>
      ))}
    </ul>
  )
}

export function Share({ form }: { form: FormView }) {
  const one = kindOf(form.kind).name.toLowerCase()
  return (
    <div className="@container flex flex-col gap-10">
      <Group title="Link" description="A page of its own, for messages, emails and social media.">
        <div className="flex flex-col gap-4">
          {!form.live && <p className="rounded-lg border border-dashed px-3.5 py-3 text-[13px] text-pretty text-muted-foreground">Nobody can open this {one} yet. Publish it, and its link is here.</p>}
          <NeedNote name="form_links" />
          {form.live && form.url && (
            <>
              <div className="flex items-center gap-1 rounded-lg border py-1.5 pr-1.5 pl-3.5"><a href={form.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate text-brand hover:underline">{shortUrl(form.url)}</a><Button variant="ghost" size="icon-sm" aria-label="Open the form" title="Open" asChild><a href={form.url} target="_blank" rel="noreferrer"><ExternalLink /></a></Button><CopyLink url={form.url} /></div>
              <QrPicture url={form.url} name={form.name} opens={one}>Print it on a flyer, a card or a sign. A phone camera opens it from there.</QrPicture>
            </>
          )}
        </div>
      </Group>
      <Group title="On a website you made here" description={`Goes to the end of the home page, and you move it where you want. Any button there can open this ${one} too.`}><OnSites form={form} /></Group>
      {form.live && form.embed && <Group title="On any other website" description="One piece of code, for a website made somewhere else."><Embed form={form} /></Group>}
    </div>
  )
}
