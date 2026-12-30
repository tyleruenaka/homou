import { ArrowUpRight, ChevronDown, CodeXml, ImagePlus, Images, Monitor, MousePointerClick, Smartphone, X } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { LOOKS, type Facts, type Look } from '@shared/sites'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Textarea } from '@/components/ui/textarea'
import { useCalendars } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { mediaUrl } from '../data'
import { Pick } from './act'
import { ALIGN, backOf, closest, COLUMNS, FILL, FOCUS, GAP, INK, isHidden, MARK, PAD, PART, ROOM, ROUND, setBack, setHidden, setValue, SHAPE, SIZE, valueOf, WEIGHT, WIDTH, type Group } from './classes'
import type { Canvas } from './canvas'
import { useCanvas, useEditor } from './context'
import { FormChoice } from './form-choice'
import { closed, quote } from './html'
import { Drawn, IconPicker } from './icon-picker'
import { LinkFields, linkTo } from './link-picker'
import { labelOf } from './overlay'
import { PageSettingsForm, Toggle } from './page-settings'
import { PictureDialog } from './picture-dialog'
import { useTheme } from './preview'
import { OfSocial } from './social'
import { classesOf, isLogo, isPart, isWords, kindOf, type Component } from './types'

export function Inspector({ on, onClose }: { on: Component; onClose: () => void }) {
  const { canvas, device, site } = useEditor(), kind = kindOf(on)!, holder = kind === 'link' ? null : linkOf(canvas.up(on))
  useCanvas(canvas)
  return (
    <>
      <div className="flex h-10 shrink-0 items-center justify-between border-b pr-1.5 pl-3"><h2 className="truncate text-[13px] font-medium">{labelOf(on)}</h2><Button variant="ghost" size="icon-xs" aria-label="Close" className="text-muted-foreground" onClick={onClose}><X /></Button></div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3" key={on.cid}>
        {device === 'phone' && <p className="flex gap-2 rounded-md bg-brand-soft px-2.5 py-2 text-xs text-pretty"><Smartphone className="mt-px size-3.5 shrink-0 text-brand" />Size and space you change here only count on phones.</p>}
        {isPart(kind) && <OfSection on={on} />}
        {isWords(kind) && <OfFact on={on} />}
        {isWords(kind) && <OfWords on={on} />}
        {kind === 'image' && <OfPicture on={on} />}
        {kind === 'icon' && <OfIcon on={on} />}
        {kind === 'social' && <OfSocial on={on} />}
        {(kind === 'item' || kind === 'box') && <OfBox on={on} />}
        {kind === 'list' && <OfList on={on} />}
        {['form', 'booking', 'menu', 'map', 'video', 'privacy', 'terms', 'code'].includes(kind) && <OfEmbed on={on} />}
        {holder && kind !== 'image' && <Row label="Link"><LinkFields value={canvas.attr(holder, 'href') ?? ''} onChange={href => canvas.setAttrs(holder, linkTo(href, site.facts))} /></Row>}
        {!holder && kind === 'icon' && <Row label="Link"><LinkFields value="" onChange={href => wrapLink(canvas, on, href)} /></Row>}
        {kind !== 'header' && kind !== 'footer' && kind !== 'code' && <ShownOn on={on} />}
        <Advanced on={on} />
      </div>
    </>
  )
}
export function Nothing({ onClose }: { onClose: () => void }) {
  const { page } = useEditor()
  return (
    <>
      <div className="flex h-10 shrink-0 items-center justify-between border-b pr-1.5 pl-3"><h2 className="truncate text-[13px] font-medium">{page.name}</h2><Button variant="ghost" size="icon-xs" aria-label="Close" className="text-muted-foreground" onClick={onClose}><X /></Button></div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
        <p className="flex gap-2 rounded-md bg-brand-soft px-2.5 py-2 text-xs text-pretty"><MousePointerClick className="mt-px size-3.5 shrink-0 text-brand" />Click any words on the page and write. Click anything else, and what you can change about it is here.</p>
        <PageSettingsForm key={page.id} page={page} />
      </div>
    </>
  )
}
const linkOf = (c: Component | null): Component | null => (c?.get('tagName') === 'a' ? c : null)
function wrapLink(canvas: Canvas, on: Component, href: string) {
  const kind = kindOf(on), made = href && canvas.replace(on, `<a href="${quote(href)}" class="${kind === 'icon' ? 'inline-block' : 'block'}">${canvas.htmlOf(on)}</a>`), inside = made && canvas.within(made, c => kindOf(c) === kind)
  if (inside) canvas.select(inside)
}
function Row({ label, children }: { label: string; children: ReactNode }) { return <section aria-label={label} className="space-y-1.5"><h3 className="text-xs text-muted-foreground">{label}</h3>{children}</section> }
function Choice({ on, label, group, options = group.options, onPick }: { on: Component; label: string; group: Group; options?: Group['options']; onPick?: (value: string) => void }) {
  const { canvas, device } = useEditor(), classes = classesOf(on)
  return <Row label={label}><Pick label={label} value={closest(valueOf(classes, group, device), options)} options={options} onPick={v => (onPick ? onPick(v) : canvas.setClasses(on, setValue(classes, group, v, device)))} /></Row>
}
function Ink({ on, label = 'Color' }: { on: Component; label?: string }) {
  const { canvas, device } = useEditor(), classes = classesOf(on), now = valueOf(classes, INK, device), dot: Record<string, string> = { '': 'foreground', 'text-muted-foreground': 'muted-foreground', 'text-primary': 'primary', 'text-accent': 'accent' }
  return <Row label={label}><div className="grid grid-cols-4 gap-1.5">{INK.options.map(o => <Dot key={o.value} label={o.label} color={canvas.tone(on, dot[o.value])} on={now === o.value || (!o.value && now === 'text-foreground')} onClick={() => canvas.setClasses(on, setValue(classes, INK, o.value, device))} />)}</div></Row>
}
const Dot = ({ label, color, on, onClick }: { label: string; color: string; on: boolean; onClick: () => void }) => <button type="button" aria-label={label} aria-pressed={on} onClick={onClick} className="group flex flex-col items-center gap-1.5 pt-0.5 text-[11px] text-muted-foreground outline-none aria-pressed:text-foreground"><span style={{ background: color }} className="size-7 rounded-full border ring-offset-2 ring-offset-background group-focus-visible:ring-2 group-focus-visible:ring-ring group-aria-pressed:ring-2 group-aria-pressed:ring-brand" />{label.replace(' color', '')}</button>
export function LookTiles({ value, none, onPick }: { value: string | undefined; none?: boolean; onPick: (look: Look | '') => void }) {
  const { draft } = useEditor(), { colors: c } = useTheme(draft), tone: Record<string, [string, string]> = { plain: [c.paper, c.ink], soft: [c.soft, c.ink], brand: [c.brand, c.paper], dark: [c.ink, c.paper] }
  return <div className="grid grid-cols-4 gap-1.5">{[...(none ? [{ key: '' as const, label: 'None' }] : []), ...LOOKS.filter(l => !none || l.key !== 'plain' || value === 'plain')].map(l => <button key={l.key} type="button" aria-label={l.label} aria-pressed={value === l.key} onClick={() => onPick(l.key)} className="group space-y-1 text-center text-[11px] text-muted-foreground outline-none aria-pressed:text-foreground"><span className="grid h-9 place-items-center rounded-md border text-[13px] font-semibold group-focus-visible:ring-[3px] group-focus-visible:ring-ring/50 group-aria-pressed:ring-2 group-aria-pressed:ring-brand" style={tone[l.key] && { background: tone[l.key][0], color: tone[l.key][1] }}>{l.key ? 'Aa' : <X className="size-3.5" />}</span>{l.label}</button>)}</div>
}

function OfSection({ on }: { on: Component }) {
  const { canvas, site } = useEditor(), kind = kindOf(on), classes = classesOf(on), look = canvas.attr(on, 'data-look'), wrap = canvas.within(on, c => /(^|\s)wrap(-narrow)?(\s|$)/.test(classesOf(c))), list = canvas.within(on, c => kindOf(c) === 'list' && canvas.even(c)), given = backOf(classes), [picking, setPicking] = useState<Component | 'back' | null>(null), pictures: Component[] = [], embeds: Component[] = []
  on.onAll((c: Component) => { const inside = kindOf(c); if (inside === 'image') pictures.push(c); if (inside === 'form' || inside === 'booking') embeds.push(c) })
  const filling = given ? undefined : pictures.find(c => canvas.fills(on, c)), others = pictures.filter(c => c !== filling), srcOf = (c: Component) => (c.getEl() as HTMLImageElement | undefined)?.src, back = given ? (given.src.startsWith('/') ? mediaUrl(site.id, given.src) : given.src) : filling && srcOf(filling)
  return (
    <>
      {kind !== 'section' && <p className="text-xs text-pretty text-muted-foreground">The same on all pages. What you change here changes everywhere.</p>}
      {embeds.map(c => <OfEmbed key={c.cid} on={c} />)}
      <Row label="Look"><LookTiles value={look ?? 'plain'} onPick={v => canvas.setAttrs(on, { 'data-look': v || 'plain' })} /></Row>
      {kind === 'header' && <Toggle label="Stays at the top while scrolling" on={/(^|\s)sticky(\s|$)/.test(classes)} onChange={v => canvas.setClasses(on, [...classes.split(' ').filter(c => !['sticky', 'top-0', 'z-40', 'relative'].includes(c)), 'z-40', ...(v ? ['sticky', 'top-0'] : ['relative'])].join(' '))} />}
      {kind === 'section' && <Choice on={on} label="Space above and below" group={ROOM} onPick={v => canvas.setClasses(on, `${classes.split(' ').filter(c => !ROOM.is.test(c)).join(' ')}${v === 'py-0' ? '' : ` ${v}`}`)} />}
      {kind === 'section' && wrap && <Choice on={wrap} label="Width" group={WIDTH} onPick={v => canvas.setClasses(wrap, `${v} ${classesOf(wrap).split(' ').filter(c => !WIDTH.is.test(c)).join(' ')}`)} />}
      {list && <Choice on={list} label="Columns" group={COLUMNS} />}
      {others.length > 0 && <Row label={others.length > 1 ? 'Pictures' : 'Picture'}><div className="grid grid-cols-3 gap-1.5">{others.map(c => <button key={c.cid} type="button" aria-label="Replace this picture" onClick={() => setPicking(c)} className="group overflow-hidden rounded-md border bg-muted text-[11px] outline-none hover:border-brand focus-visible:ring-[3px] focus-visible:ring-ring/50"><img src={srcOf(c)} alt="" className="aspect-[4/3] w-full object-cover" /><span className="block border-t bg-background py-1 group-hover:bg-accent">Replace</span></button>)}</div></Row>}
      {kind === 'section' && (
        <Row label="Background picture">
          {back ? (
            <div className="space-y-2.5">
              <div className="relative overflow-hidden rounded-md border"><img src={back} alt="" className="aspect-[16/7] w-full object-cover" />{given && <><span aria-hidden className="absolute inset-0 bg-black" style={{ opacity: given.dark / 100 }} /><Button size="icon-xs" variant="secondary" aria-label="Remove the background picture" className="absolute top-1.5 right-1.5" onClick={() => canvas.setClasses(on, setBack(classes, null))}><X /></Button></>}</div>
              <Button variant="outline" size="sm" className="w-full" onClick={() => setPicking(filling ?? 'back')}><Images />Replace</Button>
              {given && <label className="flex items-center gap-3 text-xs text-muted-foreground">Darker<Slider aria-label="Make the picture darker" min={0} max={80} step={10} value={[given.dark]} onValueChange={([dark]) => canvas.setClasses(on, setBack(classes, { ...given, dark }), `dark:${on.cid}`)} /></label>}
            </div>
          ) : <Button variant="outline" size="sm" onClick={() => setPicking('back')}><ImagePlus />Choose a picture</Button>}
        </Row>
      )}
      <PictureDialog open={!!picking} onOpenChange={o => { if (!o) setPicking(null) }} standIns={picking !== 'back'} onPick={src => {
        if (picking === 'back') { if (!given) canvas.setAttrs(on, { 'data-look': 'dark' }); canvas.setClasses(on, setBack(classes, { src, dark: given?.dark ?? 50 })) }
        else if (picking) canvas.setPicture(picking, src)
      }} />
    </>
  )
}

const FACTS: Record<keyof Facts, string> = { name: 'name', legal: 'legal name', phone: 'phone number', email: 'email', address: 'address', year: 'year' }
const DETAILS: Partial<Record<keyof Facts, string>> = { phone: '/settings/profile#ownerPhone', email: '/settings/profile#ownerEmail', address: '/settings/business#address' }
function OfFact({ on }: { on: Component }) {
  const { canvas, site } = useEditor(), key = canvas.attr(on, 'data-fact') as keyof Facts | undefined
  if (!key || key === 'year' || !FACTS[key]) return null
  return <p className="rounded-md bg-muted/60 px-2.5 py-2 text-xs text-pretty">{site.facts[key] ? `This is the ${FACTS[key]} from your business details and changes along with them.` : `Your ${FACTS[key]} is not in your business details yet. Until then this is left out of your website.`} <Link to={DETAILS[key] ?? '/settings/business#businessName'} className="underline underline-offset-4">{site.facts[key] ? 'Change it there' : 'Add it'}</Link></p>
}

const LOGO = [{ value: 'h-8', label: 'Small' }, { value: 'h-10', label: 'Medium' }, { value: 'h-14', label: 'Large' }, { value: 'h-20', label: 'Huge' }]
function LogoSize({ on }: { on: Component }) {
  const { canvas } = useEditor(), classes = classesOf(on).split(' ')
  return <Row label="Size"><Pick label="Size" value={LOGO.find(l => classes.includes(l.value))?.value} options={LOGO} onPick={v => canvas.setClasses(on, [...classes.filter(c => !/^h-/.test(c)), v].join(' '))} /></Row>
}
const STYLES = [{ value: 'fill', label: 'Filled' }, { value: 'line', label: 'Outline' }, { value: 'soft', label: 'Soft' }, { value: 'second', label: 'Accent' }] as const
const STYLE: Record<string, string> = { fill: 'bg-primary text-primary-foreground transition-opacity hover:opacity-85', line: 'border border-border transition-colors hover:bg-muted', soft: 'bg-muted transition-opacity hover:opacity-75', second: 'bg-accent text-accent-foreground transition-opacity hover:opacity-85' }
const STYLED = /^(bg-|border$|border-(?!\d)|hover:|transition|shadow)/, BUTTON_SIZES = [{ value: 'px-4 py-2 text-sm', label: 'Small' }, { value: 'px-6 py-3.5', label: 'Medium' }, { value: 'px-8 py-4 text-lg', label: 'Large' }]
function OfWords({ on }: { on: Component }) {
  const { canvas, site } = useEditor(), kind = kindOf(on), classes = classesOf(on), all = classes.split(' '), link = on.get('tagName') === 'a', logo = isLogo(on), mark = logo ? canvas.within(on, c => kindOf(c) === 'image') : null, [picking, setPicking] = useState(false)
  const style = all.includes('bg-accent') ? 'second' : all.some(c => /^bg-(primary|foreground)/.test(c)) ? 'fill' : all.includes('border') ? 'line' : 'soft', size = all.some(c => /^px-(4|5)$/.test(c)) ? 0 : all.some(c => /^px-(8|10)$/.test(c)) ? 2 : 1
  const setLogo = (src: string) => canvas.replace(on, `<a href="/" data-slot="image" class="flex shrink-0 items-center"><img src="${quote(src)}" alt="${quote(site.facts.name || site.name)}" class="h-10 w-auto"></a>`)
  return (
    <>
      {logo && <Row label="Logo"><Button variant="outline" size="sm" onClick={() => setPicking(true)}><ImagePlus />{mark ? 'Use another picture' : 'Use a picture as logo'}</Button><PictureDialog open={picking} onOpenChange={setPicking} standIns={false} onPick={src => (mark ? canvas.setPicture(mark, src) : setLogo(src))} /></Row>}
      {mark && <LogoSize on={mark} />}
      {link && <Row label={kind === 'button' ? 'What a click does' : 'Link'}><LinkFields key={canvas.attr(on, 'href')} value={canvas.attr(on, 'href') ?? ''} onChange={href => canvas.setAttrs(on, linkTo(href, site.facts))} /></Row>}
      {kind === 'button' ? (
        <>
          <Row label="Style"><Pick label="Style" value={style} options={STYLES} onPick={v => canvas.setClasses(on, `${all.filter(c => !STYLED.test(c) && !INK.is.test(c)).join(' ')} ${STYLE[v]}`)} /></Row>
          <Row label="Size"><Pick label="Size" value={BUTTON_SIZES[size].value} options={BUTTON_SIZES} onPick={v => canvas.setClasses(on, `${all.filter(c => !/^(sm:|md:|lg:)?(p[xy]-|text-(xs|sm|base|lg|xl))/.test(c)).join(' ')} ${v}`)} /></Row>
          <Choice on={on} label="Corners" group={ROUND} />
        </>
      ) : !on.components().length && <><Choice on={on} label="Size" group={SIZE} /><Ink on={on} />{!link && <Choice on={on} label="Align" group={ALIGN} />}<Choice on={on} label="Letters" group={WEIGHT} /></>}
    </>
  )
}

function OfPicture({ on }: { on: Component }) {
  const { canvas, device, site } = useEditor(), [picking, setPicking] = useState(false), classes = classesOf(on), src = (on.getEl() as HTMLImageElement | undefined)?.src, focus = /^object-\[([\d.]+)%_([\d.]+)%\]$/.exec(valueOf(classes, FOCUS, device)), x = focus ? Number(focus[1]) : 50, y = focus ? Number(focus[2]) : 50, holder = linkOf(on.parent() ?? null), film = on.get('tagName') === 'video', cut = /object-cover/.test(classes)
  const setFocus = (e: React.MouseEvent<HTMLButtonElement>) => { const r = e.currentTarget.getBoundingClientRect(), at = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100); canvas.setClasses(on, setValue(classes, FOCUS, `object-[${at((e.clientX - r.left) / r.width)}%_${at((e.clientY - r.top) / r.height)}%]`, device), `focus:${on.cid}`) }
  const setHref = (href: string) => { if (holder) canvas.setAttrs(holder, linkTo(href, site.facts)); else wrapLink(canvas, on, href) }
  if (film) return <p className="text-xs text-pretty text-muted-foreground">A video file that is part of the page. Change it in the code.</p>
  return (
    <>
      <div className="space-y-2">
        <button type="button" onClick={setFocus} disabled={!cut} title={cut ? 'Click what should always be seen' : undefined} className="relative block w-full cursor-crosshair overflow-hidden rounded-md border bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default"><img src={src} alt="" className="block w-full" />{cut && <span aria-hidden className="absolute size-5 -translate-1/2 rounded-full border-2 border-white bg-brand/50 shadow-md" style={{ left: `${x}%`, top: `${y}%` }} />}</button>
        {cut && <p className="text-xs text-pretty text-muted-foreground">Click the part that should always be seen when the picture is cut to fit.</p>}
        <Button variant="outline" size="sm" className="w-full" onClick={() => setPicking(true)}><Images />Replace</Button>
      </div>
      <PictureDialog open={picking} onOpenChange={setPicking} onPick={(next, alt) => canvas.setPicture(on, next, alt)} />
      <Field label="What it shows, for people who cannot see it" value={canvas.attr(on, 'alt') ?? ''} placeholder="A freshly painted living room" onSave={alt => canvas.setAttrs(on, { alt })} />
      {holder && isLogo(holder) ? <LogoSize on={on} /> : <>
      <Row label="Shape"><Pick label="Shape" value={valueOf(classes, SHAPE, device)} options={SHAPE.options} onPick={v => canvas.setClasses(on, setValue(v ? cn(classes, 'object-cover') : classes, SHAPE, v, device))} /></Row>
      <Choice on={on} label="Size" group={PART} />
      <Choice on={on} label="Corners" group={ROUND} />
      </>}
      <Row label="Link"><LinkFields value={holder ? canvas.attr(holder, 'href') ?? '' : ''} onChange={setHref} /></Row>
    </>
  )
}
function OfIcon({ on }: { on: Component }) {
  const { canvas } = useEditor(), name = canvas.attr(on, 'data-icon'), [open, setOpen] = useState(false)
  return (
    <>
      <Row label="Icon">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild><Button variant="outline" size="sm" className="w-full justify-start font-normal"><Drawn body={on.get('content') ?? ''} />{name ? name.replace('social:', '').replace(/-/g, ' ') : 'Choose an icon'}<ChevronDown className="ml-auto text-muted-foreground" /></Button></PopoverTrigger>
          <PopoverContent side="left" align="start" className="w-72 p-3"><IconPicker value={name} onPick={icon => { canvas.setIcon(on, icon.name, icon.body); setOpen(false) }} /></PopoverContent>
        </Popover>
      </Row>
      <Choice on={on} label="Size" group={MARK} />
      <Ink on={on} />
    </>
  )
}
function OfBox({ on }: { on: Component }) {
  const { canvas, device, site } = useEditor(), classes = classesOf(on), list = canvas.up(on), columns = kindOf(list) === 'list' && canvas.even(list!), look = canvas.attr(on, 'data-look') ?? (/:bg-/.test(classes) ? undefined : /(^|\s)bg-muted(\s|$)/.test(classes) ? 'soft' : /(^|\s)bg-primary(\s|$)/.test(classes) ? 'brand' : ''), pads = PAD.is.test(valueOf(classes, PAD, device)) || !/(^|\s)(\w+:)?p[xytb]?-/.test(classes)
  const setLook = (v: Look | '') => { canvas.setClasses(on, classes.split(' ').filter(c => { const bare = c.replace(/^.*:(?=[a-z])/, ''); return !FILL.is.test(bare) && !/^text-(primary-foreground|accent-foreground|background)$/.test(bare) }).join(' ')); canvas.setAttrs(on, { 'data-look': v || null }) }
  return (
    <>
      {linkOf(on) && <Row label="Link"><LinkFields value={canvas.attr(on, 'href') ?? ''} onChange={href => canvas.setAttrs(on, linkTo(href, site.facts))} /></Row>}
      <Row label="Background"><LookTiles none value={look} onPick={setLook} /></Row>
      {pads && <Choice on={on} label="Space inside" group={PAD} />}
      <Choice on={on} label="Corners" group={ROUND} />
      {columns && <Choice on={list!} label="Side by side" group={COLUMNS} />}
    </>
  )
}
function OfList({ on }: { on: Component }) { const { canvas } = useEditor(); return <>{canvas.even(on) && <Choice on={on} label="Columns" group={COLUMNS} />}<Choice on={on} label="Space between" group={GAP} /></> }

function OfEmbed({ on }: { on: Component }) {
  const { canvas, site, openPanel, showCode } = useEditor(), kind = kindOf(on), { data: calendars } = useCalendars(), id = canvas.attr(on, 'data-id') ?? '', set = (attrs: Record<string, string>) => canvas.setAttrs(on, attrs)
  const more = (to: string, text: string) => <Button asChild variant="outline" size="sm"><Link to={to}>{text}<ArrowUpRight /></Link></Button>
  const pick = (label: string, options: { value: string; label: string }[] | undefined, value: string) => <Row label={label}><Select value={options?.some(o => o.value === value) ? value : ''} onValueChange={v => set({ 'data-id': v })}><SelectTrigger size="sm" aria-label={label} className="w-full"><SelectValue placeholder="Choose one" /></SelectTrigger><SelectContent position="popper">{options?.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent></Select></Row>
  const says = (text: string) => <p className="text-xs text-pretty text-muted-foreground">{text}</p>
  if (kind === 'form') return <Row label="Which form"><div className="space-y-2"><FormChoice value={id} onPick={v => set({ 'data-id': v })} />{says('Who fills it in shows up in your contacts.')}</div></Row>
  if (kind === 'booking') return <>{calendars?.length ? pick('Which calendar', calendars.map(c => ({ value: c.slug, label: c.name })), id) : says('You have no calendar yet. Make one, and people can book a time right here.')}{more('/settings/calendars', calendars?.length ? 'Hours and questions' : 'Make a calendar')}</>
  if (kind === 'map') return <Field label="Address" value={canvas.attr(on, 'data-address') ?? ''} placeholder={site.facts.address || '120 Example Street, Springfield'} onSave={v => set({ 'data-address': v })} />
  if (kind === 'video') return <><Field label="Link to the video" value={canvas.attr(on, 'data-url') ?? ''} placeholder="https://www.youtube.com/watch?v=..." onSave={v => set({ 'data-url': v })} />{says('From YouTube or Vimeo. Copy the address of the video and paste it here.')}</>
  if (kind === 'menu') return <>{says('Shows the pages that are in the menu, in their order.')}<Button variant="outline" size="sm" onClick={() => openPanel('pages')}>Choose the pages</Button></>
  if (kind === 'code') return <OfCode on={on} onAll={showCode} />
  return <>{says(`Written for you from the details of your business. It says what texting rules ask for${kind === 'privacy' ? ', and what happens with what people send you' : ''}.`)}{more('/settings/business', 'Your business details')}</>
}

const OWN = /^(<div data-own[^>]*>)([\s\S]*)<\/div>$/
function OfCode({ on, onAll }: { on: Component; onAll: () => void }) {
  const { canvas } = useEditor(), all = decodeURIComponent(canvas.attr(on, 'data-code') ?? ''), [, start = '', own] = OWN.exec(all) ?? []
  return (
    <>
      <Field label="Paste the code from the other service here" long focus={!own?.trim() && !!start} rows={10} value={(own ?? all).trim()} placeholder={'<script src="https://..."></script>'} onSave={text => canvas.setAttrs(on, { 'data-code': encodeURIComponent(start ? `${start}${closed(text)}</div>` : closed(text)) })} />
      <p className="text-xs text-pretty text-muted-foreground">Such as reviews, a payment button or a table reservation. It runs on the finished website, so look at it in the preview.</p>
      <Button variant="outline" size="sm" onClick={onAll}><CodeXml />See the whole page as code</Button>
    </>
  )
}

function ShownOn({ on }: { on: Component }) {
  const { canvas } = useEditor(), classes = classesOf(on)
  const button = (where: 'computer' | 'phone', label: string, Icon: typeof Monitor) => { const off = isHidden(classes, where); return <Button type="button" variant="outline" size="sm" aria-pressed={!off} className={cn('flex-1 font-normal aria-pressed:bg-accent dark:aria-pressed:bg-accent', off && 'text-muted-foreground')} onClick={() => canvas.setClasses(on, setHidden(classes, where, !off))}><Icon />{label}</Button> }
  return <Row label="Shown on"><div className="flex gap-2">{button('computer', 'Computers', Monitor)}{button('phone', 'Phones', Smartphone)}</div></Row>
}
const LEVELS = [{ value: 'h1', label: 'Main' }, { value: 'h2', label: 'Second' }, { value: 'h3', label: 'Third' }]
function Advanced({ on }: { on: Component }) {
  const { canvas } = useEditor(), [open, setOpen] = useState(false), classes = classesOf(on)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-t pt-3">
      <CollapsibleTrigger className="flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">More options<ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} /></CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 pt-3">
        {kindOf(on) === 'title' && <Row label="Rank for Google"><Pick label="Rank for Google" value={on.get('tagName') as string} options={LEVELS} onPick={tag => canvas.setTag(on, tag)} /></Row>}
        <Field label="Name for links" value={canvas.attr(on, 'id') ?? ''} placeholder="prices" onSave={v => canvas.setAttrs(on, { id: v.replace(/[^\w-]+/g, '-') || null })} />
        {kindOf(on) !== 'code' && <Field label="Classes (Tailwind)" long value={classes} onSave={v => canvas.setClasses(on, v)} />}
      </CollapsibleContent>
    </Collapsible>
  )
}
function Field({ label, value, placeholder, long, rows = 4, focus, onSave }: { label: string; value: string; placeholder?: string; long?: boolean; rows?: number; focus?: boolean; onSave: (value: string) => void }) {
  const [text, setText] = useState(value), [was, setWas] = useState(value), id = useId(), shared = { id, value: text, placeholder, onBlur: () => { if (text.trim() !== value) onSave(text.trim()) } }
  if (value !== was) { setWas(value); setText(value) }
  return <div className="space-y-1.5"><label htmlFor={id} className="block text-xs text-pretty text-muted-foreground">{label}</label>{long ? <Textarea {...shared} rows={rows} autoFocus={focus} spellCheck={false} className="font-mono text-xs" onChange={e => setText(e.target.value)} /> : <Input {...shared} className="h-8" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />}</div>
}
