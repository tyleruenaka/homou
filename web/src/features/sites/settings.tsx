import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ChevronDown, ExternalLink, ImagePlus, Plus, Power, Trash2, X } from 'lucide-react'
import { useId, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'
import type { SiteFile, SiteRedirect, SiteSettings, SiteView } from '@shared/sites'
import { needsNotice } from '@shared/site-kit/script'
import { inkOn, type WidgetView } from '@shared/widget'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { shortUrl } from '@/features/calendar/booking-links'
import { useMay } from '@/features/records/assign'
import { blurOnEnter, Line } from '@/features/settings/calendar-rows'
import { Group } from '@/features/settings/group'
import { api, showError } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { mediaUrl, patchSite, saveSite, useDomains, type SitePatch } from './data'
import { domainAdd, DomainState, useDomainRoles } from './domain-parts'
import { uploadPicture } from './editor/pictures'
import { useSiteActs } from './list'

type Save = (settings: Partial<SiteSettings>) => Promise<string | null>
const trying = (id: string, patch: SitePatch) => patchSite(id, patch).then(() => null, err => { void queryClient.invalidateQueries({ queryKey: ['sites'] }); return err instanceof Error ? err.message : 'This was not saved. Try again.' })

export default function SiteSettingsView({ site }: { site: SiteView }) {
  const may = useMay()('setup'), save: Save = settings => trying(site.id, { settings }), set = (settings: Partial<SiteSettings>) => void saveSite(site.id, { settings })
  return (
    <div className="h-full overflow-y-auto">
      <fieldset disabled={!may} className="@container flex min-w-0 flex-col gap-10 p-4 pb-16 md:p-8 md:pb-16">
        <Basics site={site} />
        <Google site={site} save={save} set={set} />
        <Pictures site={site} set={set} />
        <Visitors site={site} set={set} />
        <Tracking site={site} save={save} set={set} />
        <Old site={site} save={save} />
        <Code site={site} save={save} />
        <End site={site} />
      </fieldset>
    </div>
  )
}

function Words({ label, help, value, placeholder, max = 300, long, code, onSave, onType }: { label: string; help?: ReactNode; value: string; placeholder?: string; max?: number; long?: number; code?: boolean; onSave: (value: string) => Promise<string | null>; onType?: (value: string | null) => void }) {
  const [draft, setDraft] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null), id = useId(), type = (text: string | null) => { setDraft(text); onType?.(text) }
  const commit = async () => { if (draft === null) return; const next = code ? draft : draft.trim(); if (next === value) { setProblem(null); return type(null) } const wrong = await onSave(next); setProblem(wrong); if (!wrong) type(null) }
  const shared = { id, value: draft ?? value, placeholder, maxLength: max, 'aria-invalid': !!problem, autoComplete: 'off', onBlur: () => void commit() }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {long ? <Textarea {...shared} rows={long} spellCheck={!code} className={cn(code && 'max-h-96 font-mono text-[13px]')} onChange={e => type(e.target.value)} /> : <Input {...shared} spellCheck={!code} className={cn(code && 'font-mono text-[13px]')} onChange={e => type(e.target.value)} onKeyDown={blurOnEnter} />}
      {problem ? <p role="alert" className="text-[13px] text-pretty text-destructive">{problem}</p> : help && <p className="text-[13px] text-pretty text-muted-foreground">{help}</p>}
    </div>
  )
}
const Box = ({ children }: { children: ReactNode }) => <div className="flex flex-col divide-y rounded-lg border">{children}</div>

function Basics({ site }: { site: SiteView }) {
  const { data } = useDomains(), { admin, owner } = useDomainRoles(), mine = data?.domains.filter(d => d.use.kind === 'site' && d.use.siteId === site.id) ?? []
  return (
    <Group title="General" description={site.live ? 'Changes here go live the next time you publish.' : undefined}>
      <div className="flex max-w-2xl flex-col gap-5">
        <Words label="Site name" help="Only shown in your list of websites. Visitors don't see it." value={site.name} onSave={async name => (name ? trying(site.id, { name }) : 'Give your website a name')} />
        <div className="flex flex-col gap-1.5">
          <span className="font-medium">Domain</span>
          <Box>
            {mine.map(d => <div key={d.id} className="flex min-h-11 flex-wrap items-center gap-x-3 py-1.5 pr-1.5 pl-3.5"><span className="mr-auto min-w-0 truncate max-sm:w-full">{d.www ? `www.${d.host}` : d.host}</span><DomainState row={d} /><Button variant="ghost" size="sm" className="max-sm:ml-auto" asChild><Link to={`/sites?tab=domains&open=${d.id}`}>Change</Link></Button></div>)}
            {site.live && <div className="flex min-h-11 items-center gap-3 py-1.5 pr-1.5 pl-3.5"><span className="mr-auto min-w-0 truncate text-muted-foreground">{shortUrl(site.live.url)}</span><span className="shrink-0 text-[13px] text-muted-foreground max-sm:hidden">Free subdomain</span><Button variant="ghost" size="icon-sm" aria-label="Open it" title="Open" asChild><a href={site.live.url} target="_blank" rel="noreferrer"><ExternalLink /></a></Button></div>}
            {!site.live && !mine.length && <p className="px-3.5 py-2.5 text-[13px] text-pretty text-muted-foreground">You get a free subdomain when you publish. You can add a custom domain now or later.</p>}
          </Box>
          {admin && <div className="mt-1 flex flex-wrap gap-2">{owner && <Button variant="outline" size="sm" asChild><Link to={domainAdd('buy', { site: site.id })}>{mine.length ? 'Buy another domain' : 'Buy a domain'}</Link></Button>}<Button variant="ghost" size="sm" className="text-muted-foreground" asChild><Link to={domainAdd('own', { site: site.id })}>Connect a domain</Link></Button></div>}
        </div>
      </div>
    </Group>
  )
}

const homeOf = (site: SiteView) => site.pages.find(p => p.path === '/')
function firstWords(html: string) {
  const text = [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('p')].map(p => p.textContent.replace(/\s+/g, ' ').trim()).find(t => t.length > 50) ?? ''
  return text.length > 160 ? `${text.slice(0, 157).replace(/\s\S*$/, '')}...` : text
}
function SiteIcon({ site, className }: { site: SiteView; className?: string }) {
  const { brand } = site.theme.colors, { favicon } = site.settings, name = site.facts.name || site.settings.title || site.name
  return favicon ? <img src={favicon.startsWith('/') ? mediaUrl(site.id, favicon) : favicon} alt="" className={cn('size-7 rounded-md object-contain', className)} /> : <span aria-hidden className={cn('grid size-7 place-items-center rounded-md text-sm font-bold', className)} style={{ background: brand, color: inkOn(brand) }}>{[...name.trim()][0]?.toUpperCase()}</span>
}
const titleOf = (site: SiteView, title: string) => title || homeOf(site)?.settings.title || site.facts.name || site.name
const hostOf = (site: SiteView) => (site.url ? shortUrl(site.url) : 'your-website.com')

function Google({ site, save, set }: { site: SiteView; save: Save; set: (s: Partial<SiteSettings>) => void }) {
  const s = site.settings, [title, setTitle] = useState<string | null>(null), [about, setAbout] = useState<string | null>(null), home = homeOf(site), words = useMemo(() => firstWords(home?.html ?? ''), [home?.html]), shown = (about ?? s.description).trim() || home?.settings.description || words, long = (about ?? s.description).length
  return (
    <Group title="SEO" description="How your site shows up in search results. Each page can have its own SEO title and meta description, in the editor.">
      <div className="flex max-w-2xl flex-col gap-5">
        <div className={cn('rounded-lg border px-4 py-3.5', s.hidden && 'opacity-50')} aria-label="Search result preview">
          <div className="flex items-center gap-2.5"><SiteIcon site={site} className="rounded-full" /><div className="min-w-0 leading-tight"><p className="truncate text-[13px]">{titleOf(site, '')}</p><p className="truncate text-xs text-muted-foreground">https://{hostOf(site)}</p></div></div>
          <p className="mt-2 truncate text-lg leading-snug text-brand">{titleOf(site, (title ?? s.title).trim())}</p>
          <p className="line-clamp-2 text-[13px] text-pretty text-muted-foreground">{shown || 'Google picks text from your home page.'}</p>
        </div>
        <Words label="SEO title" value={s.title} placeholder={titleOf(site, '')} help="Shown in search results and in the browser tab, such as Acme Plumbing | Austin, TX." onType={setTitle} onSave={title => save({ title })} />
        <Words label="Meta description" long={3} max={500} value={s.description} placeholder={words || 'What you do, for whom and where'} help={long > 160 ? `Google cuts it off after about 160 characters. This one has ${long}.` : 'One or two sentences, up to about 160 characters.'} onType={setAbout} onSave={description => save({ description })} />
        <Box><Line label="Hide from search engines" text="Adds noindex to every page, so the site stays out of Google and other search engines."><Switch aria-label="Hide from search engines" checked={s.hidden} onCheckedChange={hidden => set({ hidden })} /></Line></Box>
      </div>
    </Group>
  )
}

async function squared(file: File): Promise<Blob> {
  if (/svg|icon/.test(file.type)) return file
  const picture = await createImageBitmap(file).catch(() => { throw new Error('This file is not an image the CRM can open. Use a JPG or PNG.') }), size = 192, scale = Math.min(size / picture.width, size / picture.height), canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), [w, h] = [picture.width * scale, picture.height * scale]
  canvas.getContext('2d')!.drawImage(picture, (size - w) / 2, (size - h) / 2, w, h)
  return new Promise((done, fail) => canvas.toBlob(b => (b ? done(b) : fail(new Error('This image could not be resized. Try another one.'))), 'image/png'))
}
function Upload({ label, has, onTake, onRemove }: { label: string; has: boolean; onTake: (file: File) => Promise<void>; onRemove: () => void }) {
  const input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false)
  const take = async (file: File | undefined) => { if (!file) return; setBusy(true); try { await onTake(file) } catch (err) { showError(err) } finally { setBusy(false) } }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <ImagePlus />}{has ? 'Replace' : 'Upload image'}</Button>
      {has && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={onRemove}><X />Remove</Button>}
      <input ref={input} type="file" accept="image/*" hidden aria-label={label} onChange={e => { void take(e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}
function Pictures({ site, set }: { site: SiteView; set: (s: Partial<SiteSettings>) => void }) {
  const s = site.settings, share = s.shareImage && (s.shareImage.startsWith('/') ? mediaUrl(site.id, s.shareImage) : s.shareImage), home = homeOf(site)
  const remove = (key: 'favicon' | 'shareImage') => () => { const was = s[key]; set({ [key]: '' }); toast('Image removed', { action: { label: 'Undo', onClick: () => set({ [key]: was }) } }) }
  const icon = async (file: File) => { const blob = await squared(file), { path } = await api.post<SiteFile>(`/sites/${site.id}/upload?name=${/svg/.test(blob.type) ? 'icon.svg' : 'icon.png'}`, blob); set({ favicon: path }) }
  return (
    <Group title="Favicon and social image" description="Shown in the browser tab, and in the preview when your link is shared.">
      <div className="grid max-w-3xl grid-cols-1 gap-x-10 gap-y-6 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="flex flex-col gap-3">
          <span className="font-medium">Favicon</span>
          <div className="flex h-10 max-w-64 items-center gap-2 rounded-t-lg border border-b-0 bg-muted/60 px-3"><SiteIcon site={site} className="size-4 rounded-[3px] text-[10px]" /><span className="min-w-0 flex-1 truncate text-[13px]">{titleOf(site, s.title)}</span><X aria-hidden className="size-3.5 text-muted-foreground" /></div>
          <Upload label="Favicon" has={!!s.favicon} onTake={icon} onRemove={remove('favicon')} />
          {!s.favicon && <p className="text-[13px] text-pretty text-muted-foreground">Square, at least 192 x 192 px. Until you upload one, it is the first letter of your name in your brand color.</p>}
        </div>
        <div className="flex flex-col gap-3">
          <span className="font-medium">Social share image</span>
          <div className="max-w-96 overflow-hidden rounded-lg border">
            {share ? <img src={share} alt="" className="aspect-[1.91] w-full border-b object-cover" /> : <span className="grid aspect-[1.91] w-full place-items-center border-b bg-muted/60 text-[13px] text-muted-foreground">No image</span>}
            <div className="px-3.5 py-2.5"><p className="truncate text-xs text-muted-foreground">{hostOf(site)}</p><p className="truncate font-medium">{titleOf(site, s.title)}</p>{(s.description || home?.settings.description) && <p className="truncate text-[13px] text-muted-foreground">{s.description || home?.settings.description}</p>}</div>
          </div>
          <Upload label="Social share image" has={!!s.shareImage} onTake={async file => set({ shareImage: (await uploadPicture(site.id, file)).path })} onRemove={remove('shareImage')} />
          {!s.shareImage && <p className="text-[13px] text-pretty text-muted-foreground">Also called the Open Graph image. Recommended size: 1200 x 630 px.</p>}
        </div>
      </div>
    </Group>
  )
}

function Visitors({ site, set }: { site: SiteView; set: (s: Partial<SiteSettings>) => void }) {
  const s = site.settings, { data: widget } = useQuery({ queryKey: ['settings', 'widget'], queryFn: () => api.get<WidgetView>('/widget') }), off = widget && !widget.settings.on
  return (
    <Group title="Chat and analytics">
      <div className="max-w-2xl">
        <Box>
          <Line label="Chat widget" text={off ? 'The chat widget is turned off for all websites at the moment.' : 'Shows the chat button on this site. Messages arrive in Conversations.'}><span className="flex items-center gap-2">{off && s.chat && <Button variant="ghost" size="sm" asChild><Link to="/settings/widget">Turn it on</Link></Button>}<Switch aria-label="Chat widget" checked={s.chat} onCheckedChange={chat => set({ chat })} /></span></Line>
          <Line label="Built-in analytics" text="Visitors, traffic sources, top pages and conversions. Doesn't use cookies."><Switch aria-label="Built-in analytics" checked={s.stats} onCheckedChange={stats => set({ stats })} /></Line>
        </Box>
      </div>
    </Group>
  )
}

const NOTICE: Record<SiteSettings['cookieNotice'], string> = { auto: 'Only when needed', on: 'Always show', off: 'Off' }
function Tracking({ site, save, set }: { site: SiteView; save: Save; set: (s: Partial<SiteSettings>) => void }) {
  const s = site.settings, tools = s.googleAnalytics || s.tagManager || s.metaPixel
  return (
    <Group title="Tracking" description="Paste the ID or the whole snippet. The CRM picks out the ID and installs it on every page.">
      <div className="flex max-w-2xl flex-col gap-5">
        <div className="grid gap-5 @2xl:grid-cols-2">
          <Words code label="Google Analytics measurement ID" max={2_000} value={s.googleAnalytics} placeholder="G-XXXXXXXXXX" onSave={googleAnalytics => save({ googleAnalytics })} />
          <Words code label="Google Tag Manager container ID" max={2_000} value={s.tagManager} placeholder="GTM-XXXXXXX" onSave={tagManager => save({ tagManager })} />
          <Words code label="Meta Pixel ID" max={2_000} value={s.metaPixel} placeholder="1234567890123456" onSave={metaPixel => save({ metaPixel })} />
          <Words code label="Google Search Console verification" max={2_000} value={s.searchConsole} placeholder={'<meta name="google-site-verification" ...>'} help={'Pick the "HTML tag" method in Search Console and paste the tag.'} onSave={searchConsole => save({ searchConsole })} />
        </div>
        <Box><Line label="Cookie consent banner" text={s.cookieNotice === 'off' ? tools ? 'No banner. In many places, such as the EU, the law requires consent before these tools run.' : 'No banner.' : needsNotice(s) ? tools ? 'The tracking above only loads after a visitor accepts.' : 'The banner shows, although no tracking here needs it.' : 'Not shown now, because no tracking is set up above.'}><Select value={s.cookieNotice} onValueChange={v => set({ cookieNotice: v as SiteSettings['cookieNotice'] })}><SelectTrigger size="sm" aria-label="Cookie consent banner" className="w-44"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(NOTICE).map(([k, text]) => <SelectItem key={k} value={k}>{text}</SelectItem>)}</SelectContent></Select></Line></Box>
      </div>
    </Group>
  )
}

function Old({ site, save }: { site: SiteView; save: Save }) {
  const saved = site.settings.redirects, [rows, setRows] = useState<SiteRedirect[] | null>(null), [problem, setProblem] = useState<string | null>(null), list = rows ?? saved, id = useId()
  const send = async (next: SiteRedirect[]) => { const whole = next.filter(r => r.from.trim() && r.to.trim()), open = next.length > whole.length; if (JSON.stringify(whole) !== JSON.stringify(saved)) { const wrong = await save({ redirects: whole }); setProblem(wrong); if (wrong) return setRows(next) } else setProblem(null); setRows(open ? next : null) }
  const change = (i: number, patch: Partial<SiteRedirect>) => setRows(list.map((r, n) => (n === i ? { ...r, ...patch } : r)))
  const leave = (e: FocusEvent<HTMLElement>) => { if (rows && !e.currentTarget.contains(e.relatedTarget)) void send(rows) }
  const remove = (i: number) => { const was = saved, next = list.filter((_, n) => n !== i); void send(next); if (list[i].from && list[i].to) toast('Redirect removed', { action: { label: 'Undo', onClick: () => void save({ redirects: was }) } }) }
  return (
    <Group title="301 redirects" description="Send an old URL to a new one. When you change a page's URL here, the redirect is added automatically.">
      <div className="flex max-w-2xl flex-col items-start gap-3">
        {list.length > 0 && (
          <ul className="flex w-full flex-col gap-2">
            {list.map((r, i) => (
              <li key={i} onBlur={leave} className="flex items-center gap-2">
                <Input autoFocus={!!rows && !r.from && !r.to} aria-label="Redirect from" value={r.from} placeholder="/old-page" spellCheck={false} className="h-8 min-w-0 flex-1" onChange={e => change(i, { from: e.target.value })} onKeyDown={blurOnEnter} />
                <ArrowRight aria-label="to" className="size-3.5 shrink-0 text-muted-foreground" />
                <Input aria-label="Redirect to" list={id} value={r.to} placeholder="/new-page" spellCheck={false} className="h-8 min-w-0 flex-1" onChange={e => change(i, { to: e.target.value })} onKeyDown={blurOnEnter} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${r.from || 'this line'}`} className="text-muted-foreground" onMouseDown={e => e.preventDefault()} onClick={() => remove(i)}><X /></Button>
              </li>
            ))}
          </ul>
        )}
        <datalist id={id}>{site.pages.map(p => <option key={p.id} value={p.path}>{p.name}</option>)}</datalist>
        {problem && <p role="alert" className="text-[13px] text-pretty text-destructive">{problem}</p>}
        <Button type="button" variant="outline" size="sm" onClick={() => setRows([...list, { from: '', to: '' }])}><Plus />Add redirect</Button>
      </div>
    </Group>
  )
}

const LANGUAGES = ['en', 'es', 'de', 'fr', 'it', 'pt', 'nl', 'pl', 'sv', 'da', 'nb', 'fi', 'tr', 'ru', 'uk', 'ar', 'he', 'hi', 'zh', 'ja', 'ko', 'vi'], NAMES = new Intl.DisplayNames(['en'], { type: 'language' })
function Code({ site, save }: { site: SiteView; save: Save }) {
  const s = site.settings, languages = LANGUAGES.includes(s.language) ? LANGUAGES : [s.language, ...LANGUAGES]
  return (
    <Collapsible defaultOpen={!!(s.head || s.bodyEnd)}>
      <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm" className="group -ml-2.5 text-muted-foreground"><ChevronDown className="-rotate-90 transition-transform group-data-[state=open]:rotate-0" />Advanced</Button></CollapsibleTrigger>
      <CollapsibleContent className="pt-5">
        <Group title="Language and tracking code" description="Applies to every page. Code runs exactly as pasted, so only use code you trust.">
          <div className="flex max-w-2xl flex-col gap-5">
            <div className="flex flex-col gap-1.5"><span className="font-medium">Site language</span><Select value={s.language} onValueChange={language => void save({ language })}><SelectTrigger aria-label="Site language" className="w-52"><SelectValue /></SelectTrigger><SelectContent position="popper" className="max-h-72">{languages.map(l => <SelectItem key={l} value={l}>{NAMES.of(l) ?? l}</SelectItem>)}</SelectContent></Select><p className="text-[13px] text-pretty text-muted-foreground">Tells browsers, search engines and screen readers. It does not translate the site.</p></div>
            <Words code long={5} max={200_000} label="Header tracking code" help="Loads inside the <head> tag. For analytics, pixels, verification tags and custom CSS." value={s.head} placeholder={'<meta name="..." content="...">'} onSave={head => save({ head })} />
            <Words code long={5} max={200_000} label="Footer tracking code" help="Loads right before the closing </body> tag. For chat widgets and other scripts." value={s.bodyEnd} placeholder={'<script src="..."></script>'} onSave={bodyEnd => save({ bodyEnd })} />
          </div>
        </Group>
      </CollapsibleContent>
    </Collapsible>
  )
}

function End({ site }: { site: SiteView }) {
  const navigate = useNavigate(), acts = useSiteActs()
  return (
    <div className="flex flex-wrap items-center gap-2 border-t pt-6">
      {site.live && <Button type="button" variant="outline" size="sm" onClick={() => void acts.offline(site)}><Power />Take offline</Button>}
      <Button type="button" variant="ghost" size="sm" className={cn('text-destructive hover:text-destructive', !site.live && '-ml-2.5')} onClick={() => void acts.remove(site, () => void navigate('/sites'))}><Trash2 />Delete website</Button>
    </div>
  )
}
