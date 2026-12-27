/** What a page of the owner's own website shows of itself. Runs in the thread of page-reader.ts, because a page can be huge or hostile. */
export type SiteFacts = {
  title: string
  description: string
  /** All words on it, also those in menus and at the bottom. */
  text: string
  /** Addresses of scripts and frames. */
  loads: string[]
  frames: string[]
  /** Ids of Google Tag Manager, which can bring the chat along. */
  tagManagers: string[]
  links: { text: string; url: string }[]
  /** Forms and loose boxes that ask for a phone number, by what is written next to them. */
  phoneBoxes: string[]
  /** Every box that can be ticked, with what stands next to it. */
  ticks: { text: string; checked: boolean; required: boolean }[]
  /** Nearly empty until a script fills it in. */
  drawnByScript: boolean
}
const PHONE = /\b(phone|mobile|cell ?phone|telephone|tel|sms|text me)\b/i

export async function readSite(data: Uint8Array, type: string, address: string): Promise<SiteFacts> {
  const { JSDOM, VirtualConsole } = await import('jsdom')
  const body = Buffer.from(data), charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.toString('latin1', 0, 2048))?.[1] ?? 'utf-8'
  let raw: string
  try { raw = new TextDecoder(charset).decode(body) } catch { raw = body.toString('utf8') }
  const html = raw.slice(0, 2_000_000), { window } = new JSDOM(html, { url: address, contentType: 'text/html', virtualConsole: new VirtualConsole() }), { document } = window
  try {
    const full = (url: string | null) => { try { return url ? [new URL(url, document.baseURI).href] : [] } catch { return [] } }
    const loads = [...document.querySelectorAll('script[src],iframe[src]')].flatMap(el => full(el.getAttribute('src')))
    const frames = [...document.querySelectorAll('iframe[src]')].flatMap(el => full(el.getAttribute('src')))
    const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
    const label = (box: Element) => [box.id && words(document.querySelector(`label[for="${window.CSS?.escape?.(box.id) ?? box.id.replace(/["\\]/g, '')}"]`)), words(box.closest('label')), box.getAttribute('aria-label'), box.getAttribute('placeholder')].find(t => t?.trim())?.trim() ?? ''
    const phoneBoxes = [...document.querySelectorAll('input')].filter(box => {
      const kind = (box.getAttribute('type') ?? 'text').toLowerCase()
      return kind === 'tel' || (['text', 'number'].includes(kind) && PHONE.test([label(box), box.name, box.id, box.getAttribute('autocomplete')].join(' ').replace(/[_-]/g, ' ')))
    }).map(box => label(box).slice(0, 80))
    const links = [...document.querySelectorAll('a[href]')].flatMap(a => full(a.getAttribute('href')).map(url => ({ text: words(a).slice(0, 200), url }))).slice(0, 2_000)
    const ticks = [...document.querySelectorAll('input[type=checkbox]')].slice(0, 100).map(box => ({ text: (label(box) || words(box.parentElement)).slice(0, 1_500), checked: box.hasAttribute('checked'), required: box.hasAttribute('required') || box.getAttribute('aria-required') === 'true' }))
    for (const el of document.querySelectorAll('script,style,noscript,template')) el.remove()
    const text = words(document.body).slice(0, 300_000)
    const description = [...document.querySelectorAll('meta')].find(m => /^(og:)?description$/i.test(m.getAttribute('name') ?? m.getAttribute('property') ?? ''))?.getAttribute('content')?.trim() ?? ''
    return { title: document.title.slice(0, 300), description: description.slice(0, 500), text, loads, frames, tagManagers: [...new Set(html.match(/\bGTM-[A-Z0-9]{4,12}\b/g) ?? [])], links, phoneBoxes, ticks, drawnByScript: text.length < 200 && /<script/i.test(html) }
  } finally { window.close() }
}
