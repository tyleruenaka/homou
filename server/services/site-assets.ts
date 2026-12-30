import lucide from '@iconify-json/lucide/icons.json' with { type: 'json' }
import { PICTURES, pictureSvg } from '../../shared/site-kit/pictures.ts'
import { FONTS } from '../../shared/site-kit/theme.ts'
import type { SiteColors } from '../../shared/sites.ts'
import { BRANDS } from './site-brands.ts'

const icons: Record<string, { body: string; hidden?: boolean }> = lucide.icons, aliases: Record<string, { parent: string }> = lucide.aliases
const bare = (body: string) => body.replace(/ (?:fill="none"|stroke="currentColor"|stroke-linecap="round"|stroke-linejoin="round"|stroke-width="2")/g, '').replace(/^<g>([\s\S]*)<\/g>$/, '$1')

export type Icon = { name: string; body: string }
export function iconBody(name: string): string | null {
  if (name.startsWith('social:')) { const d = Object.hasOwn(BRANDS, name.slice(7)) && BRANDS[name.slice(7)]; return d ? `<path fill="currentColor" stroke="none" d="${d}"/>` : null }
  const icon = Object.hasOwn(icons, name) ? icons[name] : Object.hasOwn(aliases, name) ? icons[aliases[name].parent] : null
  return icon ? bare(icon.body) : null
}

const SOCIAL = Object.keys(BRANDS).map(b => `social:${b}`)
const FIRST = ['phone', 'mail', 'map-pin', 'calendar', 'clock', 'star', 'check', 'circle-check', 'badge-check', 'shield-check', 'award', 'thumbs-up', 'heart', 'users', 'user', 'handshake', 'message-circle', 'quote', 'wrench', 'hammer', 'house', 'building-2', 'truck', 'car', 'paintbrush', 'leaf', 'sparkles', 'zap', 'droplets', 'flame', 'snowflake', 'sun', 'scissors', 'camera', 'coffee', 'utensils', 'dumbbell', 'stethoscope', 'smile', 'paw-print', 'scale', 'briefcase', 'calculator', 'dollar-sign', 'credit-card', 'piggy-bank', 'graduation-cap', 'book-open', 'monitor', 'smartphone', 'globe', 'lock', 'key', 'gift', 'arrow-right', 'chevron-right', 'menu', 'x', 'plus', 'download']
const ALSO: Record<string, string> = {
  dentist: 'smile sparkles stethoscope', tooth: 'smile sparkles', doctor: 'stethoscope hospital heart-pulse', medical: 'stethoscope hospital heart-pulse pill', plumb: 'wrench droplets shower-head bath pipette', roof: 'house hammer hard-hat', law: 'scale gavel landmark', legal: 'scale gavel', clean: 'sparkles spray-can brush washing-machine', garden: 'leaf trees shovel sprout flower', landscap: 'leaf trees shovel sprout',
  electric: 'zap plug cable lightbulb', heat: 'flame thermometer heater', cool: 'snowflake air-vent fan', hvac: 'air-vent thermometer fan snowflake flame', paint: 'paint-roller paintbrush palette', build: 'hammer hard-hat building-2 brick-wall', construct: 'hard-hat construction hammer', repair: 'wrench hammer settings', hair: 'scissors sparkles', beauty: 'sparkles flower gem', spa: 'flower waves leaf', gym: 'dumbbell heart-pulse', fitness: 'dumbbell heart-pulse',
  food: 'utensils chef-hat pizza coffee', restaurant: 'utensils chef-hat wine', pet: 'paw-print dog cat bone', dog: 'dog paw-print', money: 'dollar-sign banknote piggy-bank wallet', price: 'dollar-sign tag', tax: 'calculator receipt landmark', insur: 'shield-check umbrella', estate: 'house key building-2', moving: 'truck package boxes', teach: 'graduation-cap book-open', school: 'graduation-cap school book-open', photo: 'camera image aperture',
  home: 'house bed sofa building-2 key', secure: 'shield-check lock', trust: 'shield-check badge-check handshake', review: 'star quote thumbs-up', email: 'mail', location: 'map-pin map', address: 'map-pin', hours: 'clock calendar', team: 'users handshake', fast: 'zap rocket timer', call: 'phone phone-call', chat: 'message-circle messages-square', book: 'calendar-check calendar-plus book-open', web: 'globe monitor', wedding: 'heart gem cake', baby: 'baby', child: 'baby blocks', music: 'music guitar mic',
}
function rank(name: string, words: string[]) {
  let sum = 0
  for (const w of words) { const parts = name.split(/[-:]/), at = name === w ? 0 : parts.includes(w) ? 1 : parts.some(p => p.startsWith(w)) ? 2 : w.length > 2 && name.includes(w) ? 3 : 9; if (at === 9) return 99; sum += at }
  return sum
}
export function findIcons(q = '', limit = 60): Icon[] {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), found = new Map<string, number>(), add = (name: string, at: number) => { if (at < (found.get(name) ?? 90)) found.set(name, at) }
  if (!words.length) for (const name of [...FIRST, ...SOCIAL]) add(name, 0)
  else {
    for (const [name, icon] of Object.entries(icons)) if (!icon.hidden) add(name, rank(name, words))
    for (const name of SOCIAL) add(name, rank(name, words) - 0.5)
    for (const [name, { parent }] of Object.entries(aliases)) if (!icons[parent]?.hidden) add(parent, rank(name, words) + 0.5)
    for (const [key, names] of Object.entries(ALSO)) if (words.some(w => w.startsWith(key) || (w.length > 2 && key.startsWith(w)))) names.split(' ').forEach((name, i) => add(name, 1.5 + i / 100))
  }
  const names = [...found].sort(([a, x], [b, y]) => x - y || (words.length ? a.length - b.length || a.localeCompare(b) : 0)).slice(0, limit).map(([name]) => name)
  return iconsNamed(names)
}
export const iconsNamed = (names: string[]): Icon[] => names.flatMap(name => { const body = iconBody(name); return body ? [{ name, body }] : [] })
export const closestIcon = (name: string) => (iconBody(name) ? name : findIcons(name, 1)[0]?.name ?? name.split(/[-_:\s]/).map(w => findIcons(w, 1)[0]?.name).find(Boolean) ?? 'circle')

export const pictureFile = (name: string, colors: SiteColors) => (PICTURES.includes(name) ? pictureSvg(name, colors) : null)

const loaded = new Map<string, Promise<Buffer | null>>(), failed = new Map<string, number>()
const FONTS_AT = 'https://cdn.jsdelivr.net/fontsource/fonts'
let from = process.env.VITEST ? null : FONTS_AT
export function useFontsFrom(base = FONTS_AT) { from = base; loaded.clear(); failed.clear() }
export function fontFile(key: string): Promise<Buffer | null> {
  if (!from || !FONTS.some(f => f.key === key) || Date.now() - (failed.get(key) ?? 0) < 60_000) return Promise.resolve(null)
  let job = loaded.get(key)
  if (!job) {
    job = fetch(`${from}/${key}:vf@latest/latin-wght-normal.woff2`, { signal: AbortSignal.timeout(8_000) }).then(async r => (r.ok ? Buffer.from(await r.arrayBuffer()) : null)).then(data => (data?.toString('latin1', 0, 4) === 'wOF2' ? data : null), () => null)
      .then(data => { if (!data) { loaded.delete(key); failed.set(key, Date.now()) } return data })
    loaded.set(key, job)
  }
  return job
}

const jpegSize = (b: Buffer): [number, number] | null => {
  for (let at = 2; at + 9 < b.length && b[at] === 0xff;) {
    const kind = b[at + 1]
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)]
    at += 2 + b.readUInt16BE(at + 2)
  }
  return null
}
export function pictureSize(b: Buffer): [number, number] | null {
  const is = (text: string, at = 0) => b.toString('latin1', at, at + text.length) === text
  if (b.length < 30) return null
  if (is('\x89PNG')) return [b.readUInt32BE(16), b.readUInt32BE(20)]
  if (is('GIF8')) return [b.readUInt16LE(6), b.readUInt16LE(8)]
  if (is('\xff\xd8')) return jpegSize(b)
  if (is('RIFF') && is('WEBP', 8)) {
    if (is('VP8X', 12)) return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1]
    if (is('VP8L', 12)) { const bits = b.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1] }
    if (is('VP8 ', 12)) return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff]
  }
  return null
}
