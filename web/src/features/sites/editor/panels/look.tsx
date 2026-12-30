import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { HexColorInput, HexColorPicker } from 'react-colorful'
import type { SiteColors, SiteTheme } from '@shared/sites'
import { FONT_PAIRS, FONTS, fontFaces, fontStack, PALETTES } from '@shared/site-kit/theme'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { Pick } from '../act'
import { useEditor } from '../context'
import { useTheme } from '../preview'

const COLORS: { key: keyof SiteColors; label: string }[] = [{ key: 'brand', label: 'Main color' }, { key: 'accent', label: 'Second color' }, { key: 'ink', label: 'Text' }, { key: 'paper', label: 'Background' }, { key: 'soft', label: 'Soft background' }]
const EVERY = [...new Set(FONT_PAIRS.flatMap(p => [p.heading, p.body]))], FACES = EVERY.map(key => fontFaces({ fonts: { heading: key, body: key } } as SiteTheme, at('/api/sites/fonts'))).join('')
export function LookPanel() {
  const { draft, canvas } = useEditor(), theme = useTheme(draft)
  const set = (patch: Partial<SiteTheme>, key = '') => { const next = { ...theme, ...patch }; canvas.previewTheme(next); draft.edit({ theme: next }, key) }
  const color = (key: keyof SiteColors, value: string) => { if (/^#[0-9a-f]{6}$/i.test(value) && value !== theme.colors[key]) set({ palette: 'own', colors: { ...theme.colors, [key]: value.toLowerCase() } }, `color:${key}`) }
  const pair = FONT_PAIRS.find(p => p.heading === theme.fonts.heading && p.body === theme.fonts.body)
  return (
    <div className="min-h-0 flex-1 space-y-7 overflow-y-auto p-3">
      <style>{FACES}</style>
      <Block title="Colors">
        <div className="grid grid-cols-3 gap-2">
          {PALETTES.map(({ key, name, colors }) => (
            <button key={key} type="button" aria-pressed={theme.palette === key} onClick={() => set({ palette: key, colors })} className="space-y-1 rounded-md text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <span className={cn('flex h-10 overflow-hidden rounded-md border', theme.palette === key && 'ring-2 ring-brand ring-offset-2 ring-offset-background')}>{[colors.brand, colors.accent, colors.soft, colors.paper].map((c, i) => <span key={i} className={i ? 'flex-1' : 'flex-2'} style={{ background: c }} />)}</span>
              <span className="block text-[11px] text-muted-foreground">{name}</span>
            </button>
          ))}
        </div>
        <div className="mt-3 space-y-1.5">{COLORS.slice(0, 2).map(c => <Color key={c.key} label={c.label} value={theme.colors[c.key]} onChange={v => color(c.key, v)} />)}</div>
        <More title="More colors"><div className="space-y-1.5">{COLORS.slice(2).map(c => <Color key={c.key} label={c.label} value={theme.colors[c.key]} onChange={v => color(c.key, v)} />)}</div></More>
      </Block>
      <Block title="Fonts">
        <div className="grid grid-cols-2 gap-2">
          {FONT_PAIRS.map(p => (
            <button key={p.key} type="button" aria-pressed={pair?.key === p.key} aria-label={p.name} onClick={() => set({ fonts: { heading: p.heading, body: p.body } })} className="rounded-md border px-2.5 py-2 text-left outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:border-brand aria-pressed:ring-1 aria-pressed:ring-brand">
              <span className="block truncate text-lg leading-6 font-semibold" style={{ fontFamily: fontStack(p.heading) }}>{p.name}</span>
              <span className="block truncate text-xs text-muted-foreground" style={{ fontFamily: fontStack(p.body) }}>Words to read</span>
            </button>
          ))}
        </div>
        <More title="Choose each font">
          <div className="space-y-1.5">{(['heading', 'body'] as const).map(part => (
            <label key={part} className="flex items-center justify-between gap-2 text-[13px]">{part === 'heading' ? 'Titles' : 'Text'}
              <Select value={theme.fonts[part]} onValueChange={v => set({ fonts: { ...theme.fonts, [part]: v } })}><SelectTrigger size="sm" className="w-40"><SelectValue /></SelectTrigger><SelectContent position="popper">{FONTS.map(f => <SelectItem key={f.key} value={f.key}>{f.name}</SelectItem>)}</SelectContent></Select>
            </label>
          ))}</div>
        </More>
      </Block>
      <Block title="Corners"><Pick label="Corners" value={theme.corners} options={[{ value: 'sharp', label: 'Sharp' }, { value: 'soft', label: 'Soft' }, { value: 'round', label: 'Round' }]} onPick={corners => set({ corners })} /></Block>
      <Block title="Space between things"><Pick label="Space between things" value={theme.spacing} options={[{ value: 'snug', label: 'Snug' }, { value: 'normal', label: 'Normal' }, { value: 'airy', label: 'Airy' }]} onPick={spacing => set({ spacing })} /></Block>
    </div>
  )
}
const Block = ({ title, children }: { title: string; children: ReactNode }) => <section aria-label={title}><h3 className="mb-2 text-[13px] font-medium">{title}</h3>{children}</section>
function More({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <Collapsible open={open} onOpenChange={setOpen} className="mt-2"><CollapsibleTrigger className="flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">{title}<ChevronDown className={cn('size-3 transition-transform', open && 'rotate-180')} /></CollapsibleTrigger><CollapsibleContent className="pt-2">{children}</CollapsibleContent></Collapsible>
}
function Color({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <Popover>
      <PopoverTrigger asChild><button type="button" className="flex w-full items-center justify-between rounded-md text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{label}<span className="flex items-center gap-2 text-xs text-muted-foreground uppercase tabular-nums">{value}<span className="size-6 rounded-md border" style={{ background: value }} /></span></button></PopoverTrigger>
      <PopoverContent side="right" align="start" className="w-auto space-y-2 p-3"><HexColorPicker color={value} onChange={onChange} /><HexColorInput aria-label={`${label} as a code`} prefixed color={value} onChange={onChange} className="h-8 w-full rounded-md border bg-transparent px-2 text-sm uppercase tabular-nums outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40" /></PopoverContent>
    </Popover>
  )
}
