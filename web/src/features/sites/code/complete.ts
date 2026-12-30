import type { htmlCompletionSource } from '@codemirror/lang-html'
import type { FormRow } from '@shared/forms'
import { LOOKS } from '@shared/sites'
import { PICTURES } from '@shared/site-kit/pictures'
import { SITE_TOKENS } from '@shared/site-kit/theme'
import type { Calendar } from '@shared/types'
import { api, qs } from '@/lib/api'
import { queryClient } from '@/lib/queries'
import type { Source } from './source'

type Context = Parameters<typeof htmlCompletionSource>[0]
type Option = { label: string; detail?: string; boost?: number; apply?: string }
const NUMBERS = '0 1 2 3 4 5 6 8 10 12 14 16 20 24 28 32'.split(' '), SIZES = 'xs sm base lg xl 2xl 3xl 4xl 5xl 6xl 7xl'.split(' ')
const each = (starts: string, ends: readonly string[]) => starts.split(' ').flatMap(s => ends.map(e => `${s}-${e}`))
export const OWN_CLASSES: readonly [string, string][] = [
  ['wrap', 'the width of a page'], ['wrap-narrow', 'the width of a text'], ['section-space', 'room above and below'], ['section-space-sm', 'less room'], ['section-space-lg', 'more room'], ['font-heading', 'the font of titles'],
]
export const colorClasses = (['bg', 'text', 'border'] as const).flatMap(k => SITE_TOKENS.filter(t => (k === 'border' ? !t.endsWith('foreground') || t === 'foreground' : k === 'bg' || t.includes('foreground') || t === 'primary' || t === 'accent')).map(t => `${k}-${t}`))
const CLASSES: Option[] = [
  ...OWN_CLASSES.map(([label, detail]) => ({ label, detail, boost: 3 })), ...colorClasses.map(label => ({ label, detail: 'color of your theme', boost: 2 })),
  ...[
    ...'block inline-block inline inline-flex flex grid hidden relative absolute fixed sticky static isolate truncate italic uppercase capitalize underline no-underline sr-only not-sr-only antialiased tabular-nums overflow-hidden overflow-x-auto object-cover object-contain'.split(' '),
    ...each('p px py pt pr pb pl m mx my mt mr mb ml gap gap-x gap-y space-x space-y size w h min-h top right bottom left', NUMBERS), ...each('mx ml mr mt my', ['auto']), ...each('w h size', ['full', 'auto', 'fit', '1/2', '1/3', '2/3', '1/4', '3/4']), ...each('min-h h', ['screen', 'dvh']), 'min-w-0', 'inset-0', 'inset-x-0', 'inset-y-0',
    ...each('max-w', ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl', '6xl', '7xl', 'full', 'none', 'prose']), ...each('text', [...SIZES, 'left', 'center', 'right', 'balance', 'pretty']), ...each('font', ['normal', 'medium', 'semibold', 'bold', 'sans']), ...each('leading', ['none', 'tight', 'snug', 'normal', 'relaxed']), ...each('tracking', ['tight', 'normal', 'wide', 'wider']),
    ...each('grid-cols col-span', ['1', '2', '3', '4', '5', '6', '12']), 'col-span-full', ...each('order', ['1', '2', 'first', 'last']), ...each('flex', ['1', 'col', 'row', 'wrap', 'none', 'col-reverse', 'row-reverse']), 'shrink-0', 'grow', ...each('items', ['start', 'center', 'end', 'baseline', 'stretch']), ...each('justify', ['start', 'center', 'end', 'between']), ...each('self', ['start', 'center', 'end', 'stretch']), 'place-items-center',
    ...each('rounded', ['none', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', 'full']), 'border', ...each('border', ['0', '2', 't', 'b', 'l', 'r', 'y', 'dashed']), 'divide-y', 'divide-border', ...each('shadow', ['sm', 'md', 'lg', 'xl', '2xl', 'none']), ...each('ring', ['1', '2', 'border']), ...each('opacity', ['0', '50', '70', '80', '90', '100']), ...each('z', ['0', '10', '20', '40', '50']),
    ...each('aspect', ['square', 'video', '4/3', '3/2', '3/4']), ...each('list', ['disc', 'decimal', 'none']), 'transition', ...each('transition', ['colors', 'opacity', 'transform']), ...each('duration', ['150', '200', '300', '500']), 'columns-2', 'columns-3', 'break-inside-avoid',
  ].map(label => ({ label })),
]
const VARIANTS: Option[] = [['sm', 'from 640 wide'], ['md', 'from 768 wide'], ['lg', 'from 1024 wide'], ['xl', 'from 1280 wide'], ['hover', 'under the mouse'], ['focus-visible', 'reached by keyboard'], ['group-hover', 'mouse over the group'], ['group-open', 'when opened'], ['open', 'when opened'], ['first', ''], ['last', '']].map(([v, detail]) => ({ label: `${v}:`, detail, boost: -1 }))

export const attributes: Record<string, null | readonly string[]> = {
  'data-homou': ['form', 'booking', 'menu', 'map', 'video', 'privacy', 'terms'], 'data-slot': ['eyebrow', 'title', 'text', 'button', 'button2', 'image', 'icon', 'price', 'note', 'name', 'role', 'items', 'item'], 'data-fact': ['phone', 'email', 'address', 'name', 'legal', 'year'],
  'data-look': LOOKS.map(l => l.key), 'data-part': ['header', 'footer'], 'data-section': null, 'data-icon': null, 'data-id': null, 'data-url': null, 'data-address': null, 'data-link-class': null, 'data-button-class': null, 'data-menu': null, 'data-stand-in': null,
}
const IN_VALUE = /<([a-z][^<]*?\s)?([a-z][\w-]*)\s*=\s*(?:"([^"<]*)|'([^'<]*))$/i
export function valueAt(before: string): { name: string; value: string; tag: string } | null {
  const m = IN_VALUE.exec(before)
  return m && { name: m[2].toLowerCase(), value: m[3] ?? m[4], tag: m[1] ?? '' }
}
const answer = (ctx: Context, typed: string, options: Option[]) => (options.length ? { from: ctx.pos - typed.length, options, validFor: /^[^\s"'<>:]*$/ } : null)
const asked = <T,>(key: string, path: string) => queryClient.fetchQuery({ queryKey: [key, 'code'], queryFn: () => api.get<T[]>(path), staleTime: 60_000 }).catch(() => [] as T[])

export const htmlWords = (source: Source) => async (ctx: Context) => {
  const found = valueAt(ctx.state.sliceDoc(Math.max(0, ctx.pos - 3000), ctx.pos)), { site } = source.store
  if (!found) return null
  const { name, value, tag } = found
  if (/^(class|data-link-class|data-button-class)$/.test(name)) { const word = value.split(/\s/).at(-1)!, typed = word.slice(word.lastIndexOf(':') + 1); return typed || ctx.explicit ? answer(ctx, typed, [...CLASSES, ...VARIANTS]) : null }
  if (name === 'data-icon') { const icons = await api.get<{ name: string }[]>(`/sites/icons${qs({ q: value, limit: 60 })}`).catch(() => []); return ctx.aborted || !icons.length ? null : { from: ctx.pos - value.length, options: icons.map(i => ({ label: i.name })).sort((a, b) => Number(b.label.startsWith(value)) - Number(a.label.startsWith(value))), filter: false } }
  if (name === 'data-id') return answer(ctx, value, /data-homou\s*=\s*["']?booking/.test(tag) ? (await asked<Calendar>('calendars', '/calendars')).map(c => ({ label: c.name, apply: c.slug, detail: 'calendar' })) : (await asked<FormRow>('forms', '/forms')).map(f => ({ label: f.name, apply: f.id, detail: f.kind })))
  if (name === 'href' && !/^link\s/i.test(tag)) return answer(ctx, value, [...site.pages.map(p => ({ label: p.path, detail: p.name, boost: 2 })), ...[...ctx.state.doc.toString().matchAll(/\sid="([^"\s]+)"/g)].map(m => ({ label: `#${m[1]}`, detail: 'place on this page', boost: 1 })), { label: '#chat', detail: 'opens the chat' }, { label: 'tel:', detail: 'calls' }, { label: 'mailto:', detail: 'writes an email' }, ...site.files.map(f => ({ label: f.path, detail: 'file' }))])
  if (/^(src|srcset|poster|href)$/.test(name)) return answer(ctx, value, [...site.files.filter(f => (/^script\s/i.test(tag) ? /\.m?js$/ : name === 'href' ? /\.(css|svg|png|ico)$/ : /^(image|video|audio)\//).test(/^script\s/i.test(tag) || name === 'href' ? f.path : f.mime)).map(f => ({ label: f.path, boost: 1 })), ...(/^img\s/i.test(tag) ? PICTURES.map(p => ({ label: `/_homou/pic/${p}.svg`, detail: 'example picture' })) : [])])
  return null
}
export const CSS_NAMES = [...SITE_TOKENS, 'radius', 'space', 'font-heading', 'font-body'].map(t => `--site-${t}`)
export const cssWords = (ctx: Context) => { const word = ctx.matchBefore(/--[\w-]*/); return word && { from: word.from, options: CSS_NAMES.map(label => ({ label, detail: 'your theme', boost: 2 })), validFor: /^--[\w-]*$/ } }
