import { cn } from '@/lib/utils'
import type { Device } from './types'

export type Option = { value: string; label: string; small?: string }
export type Group = { is: RegExp; usual: string; options: Option[] }

const LENGTH = '(?:\\d+(?:\\.\\d+)?|px|\\[[^\\]]+\\])'
export const ALIGN: Group = { is: /^text-(left|center|right|justify)$/, usual: 'text-left', options: [{ value: 'text-left', label: 'Left' }, { value: 'text-center', label: 'Center' }, { value: 'text-right', label: 'Right' }] }
export const SIZE: Group = { is: /^text-(xs|sm|base|lg|xl|[2-9]xl|\[[^\]\d]*\d[^\]]*\])$/, usual: 'text-base', options: [{ value: 'text-sm', label: 'Small' }, { value: 'text-base', label: 'Normal' }, { value: 'text-xl', label: 'Large' }, { value: 'text-4xl', label: 'Title', small: 'text-3xl' }, { value: 'text-6xl', label: 'Huge', small: 'text-4xl' }] }
export const WEIGHT: Group = { is: /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/, usual: 'font-normal', options: [{ value: 'font-normal', label: 'Normal' }, { value: 'font-semibold', label: 'Strong' }, { value: 'font-extrabold', label: 'Extra strong' }] }
export const INK: Group = { is: /^text-(foreground|muted-foreground|primary|primary-foreground|accent|accent-foreground|background|card-foreground|white|black|current|inherit)(\/\d+)?$/, usual: '', options: [{ value: '', label: 'Normal' }, { value: 'text-muted-foreground', label: 'Quiet' }, { value: 'text-primary', label: 'Main color' }, { value: 'text-accent', label: 'Second color' }] }
export const FILL: Group = { is: /^bg-(background|foreground|muted|card|primary|accent|border|white|black|transparent)(\/\d+)?$/, usual: '', options: [{ value: '', label: 'None' }, { value: 'bg-muted', label: 'Soft' }, { value: 'bg-card', label: 'Card' }, { value: 'bg-primary', label: 'Main color' }, { value: 'bg-accent', label: 'Second color' }] }
export const ROUND: Group = { is: /^rounded(-(none|sm|md|lg|xl|[234]xl|full|\[[^\]]+\]))?$/, usual: 'rounded-none', options: [{ value: 'rounded-none', label: 'None' }, { value: 'rounded-lg', label: 'Small' }, { value: 'rounded-2xl', label: 'Large' }, { value: 'rounded-full', label: 'Round' }] }
export const ROOM: Group = { is: new RegExp(`^(section-space(-sm|-lg)?|py-${LENGTH})$`), usual: 'py-0', options: [{ value: 'py-0', label: 'None' }, { value: 'section-space-sm', label: 'Small' }, { value: 'section-space', label: 'Medium' }, { value: 'section-space-lg', label: 'Large' }] }
export const WIDTH: Group = { is: /^(wrap|wrap-narrow|wrap-full)$/, usual: 'wrap', options: [{ value: 'wrap-narrow', label: 'Narrow' }, { value: 'wrap', label: 'Normal' }] }
export const PAD: Group = { is: new RegExp(`^p-${LENGTH}$`), usual: 'p-0', options: [{ value: 'p-0', label: 'None' }, { value: 'p-4', label: 'Small' }, { value: 'p-6', label: 'Medium' }, { value: 'p-10', label: 'Large' }] }
export const GAP: Group = { is: new RegExp(`^gap-${LENGTH}$`), usual: 'gap-0', options: [{ value: 'gap-2', label: 'Small' }, { value: 'gap-6', label: 'Medium' }, { value: 'gap-10', label: 'Large' }] }
export const SPOT: Group = { is: /^justify-(start|center|end)$/, usual: 'justify-start', options: [{ value: 'justify-start', label: 'Left' }, { value: 'justify-center', label: 'Center' }, { value: 'justify-end', label: 'Right' }] }
export const COLUMNS: Group = { is: /^grid-cols-(\d+|none|\[[^\]]+\])$/, usual: 'grid-cols-1', options: [1, 2, 3, 4].map(n => ({ value: `grid-cols-${n}`, label: String(n) })) }
export const SHAPE: Group = { is: /^aspect-(auto|square|video|\[[^\]]+\]|\d+\/\d+)$/, usual: '', options: [{ value: '', label: 'As it is' }, { value: 'aspect-square', label: 'Square' }, { value: 'aspect-[4/3]', label: 'Wide' }, { value: 'aspect-video', label: 'Wider' }, { value: 'aspect-[3/4]', label: 'Tall' }] }
export const PART: Group = { is: /^w-(full|auto|\d+\/\d+|\d+(\.\d+)?|\[[^\]]+\])$/, usual: '', options: [{ value: 'w-1/4', label: 'Small' }, { value: 'w-1/2', label: 'Medium' }, { value: 'w-full', label: 'Full' }] }
export const MARK: Group = { is: /^size-(\d+(\.\d+)?|\[[^\]]+\])$/, usual: 'size-6', options: [{ value: 'size-5', label: 'Small' }, { value: 'size-8', label: 'Medium' }, { value: 'size-12', label: 'Large' }] }
export const FOCUS: Group = { is: /^object-(center|top|bottom|left|right|\[[^\]]+\]|(left|right)-(top|bottom))$/, usual: 'object-center', options: [] }

const AT = /^(sm|md|lg|xl|2xl|max-sm|max-md|max-lg):(.+)$/, STEPS = ['', 'sm', 'md', 'lg', 'xl', '2xl']
const split = (classes: string) => classes.split(/\s+/).filter(Boolean).map(name => { const m = AT.exec(name); return { name, at: m?.[1] ?? '', bare: m?.[2] ?? name } })
const fits = (is: RegExp) => (c: { bare: string }) => is.test(c.bare)

export function valueOf(classes: string, { is, usual }: Pick<Group, 'is' | 'usual'>, device: Device): string {
  const found = split(classes).filter(fits(is)).filter(c => STEPS.includes(c.at) && (device === 'computer' || !c.at)).sort((a, b) => STEPS.indexOf(a.at) - STEPS.indexOf(b.at))
  return found.at(-1)?.bare ?? usual
}
const STEP: Record<string, number> = { none: 0, xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36, '5xl': 48, '6xl': 60, '7xl': 72, '8xl': 96, '9xl': 128, full: 999 }
function weightOf(value: string): number | null {
  const end = value.replace(/^[a-z]+(-cols)?-/, ''), [, n, unit] = /^\[([\d.]+)(px|rem|em|%)?\]$/.exec(end) ?? []
  if (n) return Number(n) * (unit === 'rem' || unit === 'em' ? (value.startsWith('text') ? 16 : 4) : 1)
  const [a, b] = end.split('/').map(Number)
  return STEP[end] ?? (Number.isFinite(a) ? (b ? (a / b) * 999 : a) : null)
}
export function closest(value: string, options: Option[]): string {
  if (options.some(o => o.value === value)) return value
  const now = weightOf(value)
  if (now === null) return value
  return options.map(o => ({ value: o.value, off: Math.abs((weightOf(o.value) ?? Infinity) - now) })).sort((a, b) => a.off - b.off)[0]?.value ?? value
}
export function setValue(classes: string, { is, usual, options }: Group, value: string, device: Device): string {
  const all = split(classes), mine = all.filter(fits(is)), rest = all.filter(c => !fits(is)(c)).map(c => c.name), base = mine.find(c => !c.at)?.bare ?? usual, larger = mine.filter(c => c.at)
  if (device === 'phone') return cn(rest, value, larger.length ? larger.map(c => c.name) : base && base !== value && `md:${base}`)
  const small = options.find(o => o.value === value)?.small
  return larger.length && base !== value && !(is === SIZE.is && (weightOf(base) ?? 0) > (weightOf(value) ?? 0)) ? cn(rest, base, value && `md:${value}`) : small ? cn(rest, small, `md:${value}`) : cn(rest, value)
}

export const HIDDEN = { all: 'hidden', phone: 'max-md:hidden', computer: 'md:hidden' }
export const isHidden = (classes: string, where: keyof typeof HIDDEN) => { const has = (name: string) => classes.split(/\s+/).includes(name); return where === 'all' ? has(HIDDEN.all) && !/(^|\s)(sm|md|lg|xl):(block|flex|grid|inline)/.test(classes) : has(HIDDEN[where]) }
export const setHidden = (classes: string, where: keyof typeof HIDDEN, on: boolean) => [...classes.split(/\s+/).filter(c => c && c !== HIDDEN[where]), ...(on ? [HIDDEN[where]] : [])].join(' ')

const BACK = /^bg-\[(?:linear-gradient\(rgb\(0_0_0\/([\d.]+)\),rgb\(0_0_0\/[\d.]+\)\),)?url\(([^)]+)\)\]$/
export function backOf(classes: string): { src: string; dark: number } | null {
  for (const c of classes.split(/\s+/)) { const m = BACK.exec(c); if (m) return { src: m[2], dark: Math.round(Number(m[1] ?? 0) * 100) } }
  return null
}
export function setBack(classes: string, back: { src: string; dark: number } | null): string {
  const rest = classes.split(/\s+/).filter(c => c && !BACK.test(c) && !['bg-cover', 'bg-center'].includes(c)), shade = back && `rgb(0_0_0/${back.dark / 100})`
  return back ? [...rest, `bg-[${back.dark ? `linear-gradient(${shade},${shade}),` : ''}url(${back.src})]`, 'bg-cover', 'bg-center'].join(' ') : rest.join(' ')
}
