import type { Facts } from '../sites.ts'

const KEEP = 'img,picture,iframe,video,input,button,a,[data-homou]'
export function takeOut(el: Element) {
  let gone = el
  for (let up = el.parentElement; up && !up.matches('body,main,header,footer,nav,section,[data-section],[data-part]'); up = up.parentElement) {
    if ([...up.childNodes].some(n => n !== gone && (n.nodeName.toLowerCase() === 'svg' ? false : n.textContent?.trim() || (n.nodeType === 1 && ((n as Element).matches(KEEP) || (n as Element).querySelector(KEEP)))))) break
    gone = up
  }
  gone.remove()
}

const WITHIN: Partial<Record<keyof Facts, RegExp>> = { phone: /\+?\(?\d[\d\s().-]{5,}\d/, email: /(?<![^\s@])[^\s@]+@[^\s@]+/, year: /\b(19|20)\d\d\b/ }, AN_ADDRESS = /\d|,|^\s*address\s*$/i
const keyOf = (el: Element) => el.getAttribute('data-fact') as keyof Facts
function turned(el: Element, said: string, value: string): string | null {
  const within = WITHIN[keyOf(el)]
  if (!said.trim()) return value
  if (within) return within.test(said) ? said.replace(within, () => value) : null
  return keyOf(el) === 'address' && el.nodeName === 'A' && !AN_ADDRESS.test(said) ? null : said.replace(/\S[\s\S]*\S|\S/, () => value)
}
const valueOf = (facts: Facts, key: keyof Facts) => facts[key] || (key === 'name' || key === 'legal' ? 'Your business' : '')
export function factText(el: Element, facts: Facts): string | null {
  const value = valueOf(facts, keyOf(el))
  return value && (el.textContent?.trim() || !el.children.length) ? turned(el, el.textContent ?? '', value) : null
}

const textsIn = (el: Node): Text[] => [...el.childNodes].flatMap(n => (n.nodeType === 3 ? (n.textContent?.trim() ? [n as Text] : []) : n.nodeName.toLowerCase() === 'svg' ? [] : textsIn(n)))
const digits = (phone: string) => phone.replace(/[^\d+]/g, '')
export function fillFacts(root: Element, facts: Facts, { drop = false, dial = digits }: { drop?: boolean; dial?: (phone: string) => string } = {}) {
  for (const el of root.querySelectorAll('[data-fact]')) {
    const key = keyOf(el), value = valueOf(facts, key), within = WITHIN[key]
    if (!value) { if (drop) takeOut(el); continue }
    const texts = textsIn(el), shown = within ? texts.find(t => within.test(t.data)) : texts[0], words = shown ? turned(el, shown.data, value) : null
    if (shown && words !== null) { shown.data = words; if (!within) texts.slice(1).forEach(t => t.remove()) } else if (!texts.length && !el.children.length) el.textContent = value
    if (key === 'phone') el.setAttribute('href', `tel:${dial(value)}`)
    if (key === 'email') el.setAttribute('href', `mailto:${value}`)
    if (key === 'address' && el.nodeName === 'A') el.setAttribute('href', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(value)}`)
  }
}

const NETWORK = /^(?:www\.|m\.)?(?:facebook|instagram|x|twitter|linkedin|youtube|tiktok|yelp|google|nextdoor|pinterest|threads)\.(?:com|net)$/
export const bareNetworks = (root: Element) => [...root.querySelectorAll('a[href^="http"]')].filter(a => { const href = a.getAttribute('href')!; if (!URL.canParse(href)) return false; const { hostname, pathname, search } = new URL(href); return NETWORK.test(hostname) && pathname === '/' && !search })
