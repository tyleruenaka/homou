import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { CARDS, CONNECTIONS, type ConnectionKey } from '../shared/connections.ts'
import { COMPANIES } from '../shared/models.ts'
import { KNOWN_SITES } from '../shared/leads.ts'
import { brandAt, BrandLogo, BrandTile, CONNECTION_BRAND } from '../web/src/components/app/brand-logo'
import { ConnectCards } from '../web/src/features/setup/connect'

const root = path.join(import.meta.dirname, '..'), folder = path.join(root, 'web/src/assets/logos')
const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
const files = fs.readdirSync(folder).filter(f => f !== 'README.md')

describe('the logo files', () => {
  it('say where each one came from', () => {
    const named = [...read('web/src/assets/logos/README.md').matchAll(/^\| `([^`]+)` \| \S/gm)].map(m => m[1])
    expect(named.sort()).toEqual([...files].sort())
  })
  it.each(files)('%s is small, sharp and nothing but a picture', file => {
    const data = fs.readFileSync(path.join(folder, file))
    expect(data.length).toBeLessThan(32_000)
    // The width stands at the same place in every png.
    if (file.endsWith('.png')) return expect(data.readUInt32BE(16)).toBeGreaterThanOrEqual(128)
    const svg = data.toString()
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="[\d. ]+">/)
    expect(svg).not.toMatch(/<(script|style|image|foreignObject|use|metadata|a)\b|\son\w+=|href=|url\((?!#[a-z]\))/i)
    // Only a gradient needs an id.
    expect([...svg.matchAll(/\sid="([^"]+)"/g)].filter(m => !svg.includes(`url(#${m[1]})`))).toEqual([])
  })
})

describe('which logo is shown', () => {
  it('has one for every platform on offer, each its own, also after it was renamed', () => {
    const found = KNOWN_SITES.map(s => brandAt(s.url))
    expect(found).not.toContain(undefined)
    expect(new Set(found).size).toBe(KNOWN_SITES.length)
    expect(brandAt('https://www.apollo.io/anything?x=1')).toBe('apollo')
  })
  it('never puts a logo on somebody else', () => {
    for (const url of ['https://app.example.com', 'https://apollo.io.example.com', 'https://notapollo.io', 'https://www.linkedin.com/feed', 'https://www.linkedin.com/salespeople', 'http://localhost:3000', 'http://constructor/', 'not an address', '']) expect(brandAt(url), url).toBeUndefined()
  })
  it('shows the first letter for a platform somebody added', () => {
    const out = renderToStaticMarkup(createElement(BrandLogo, { name: ' éclair leads' }))
    expect(out).toContain('>É</text>')
    expect(out).not.toContain('<img')
    expect(renderToStaticMarkup(createElement(BrandTile, { name: '' }))).not.toContain('undefined')
  })
  it('turns only the black ones white on a dark screen', () => {
    const light = (brand: Parameters<typeof BrandLogo>[0]['brand']) => renderToStaticMarkup(createElement(BrandLogo, { brand })).includes('dark:invert')
    for (const black of ['a-leads', 'github', 'grok', 'lusha', 'ollama', 'openai', 'openrouter', 'perplexity', 'resend'] as const) expect(light(black), black).toBe(true)
    for (const colored of ['apollo', 'claude', 'deepseek', 'gemini', 'google', 'groq', 'mistral', 'twilio', 'cloudflare', 'bluebox'] as const) expect(light(colored), colored).toBe(false)
  })
})

describe('the connections are called what the tool is called', () => {
  it('has a card with a logo for each of them', () => {
    // ChatGPT is what people call it, and its logo is the one of OpenAI.
    expect(CARDS.map(c => c.name.toLowerCase().replace('chatgpt', 'openai').replace('other mailboxes', 'mailbox')).sort()).toEqual([...new Set(Object.values(CONNECTION_BRAND))].sort())
    const out = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, createElement(ConnectCards, { connected: Object.fromEntries(CONNECTIONS.map(k => [k, true])) as Record<ConnectionKey, boolean> }))))
    expect(out.match(/<img /g)).toHaveLength(CARDS.length)
    // Links that are already out there keep working.
    for (const { key } of CARDS) expect(out).toContain(`href="/settings/connections#${key}"`)
  })
  it('explains each of them in the instructions under the same name', () => {
    const setup = read('docs/SETUP.md'), readme = read('README.md')
    // The other AI models share one table there.
    const others = COMPANIES.filter(c => c !== 'claude')
    for (const { key, name } of CARDS) if (others.some(c => c === key)) { expect(setup).toContain(`| **${name}** |`); expect(readme).toContain(name) } else { expect(setup).toMatch(new RegExp(`^## ${name}\\b`, 'm')); expect(readme).toContain(`| **${name}** |`) }
    for (const [, name] of setup.matchAll(/Settings > Connections > ([A-Z]\w+(?: \w+)?)/g)) expect(CARDS.map(c => c.name)).toContain(name)
    expect(setup + readme).not.toMatch(/public page/i)
  })
})
