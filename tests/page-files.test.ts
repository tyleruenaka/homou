import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { app } from '../server/app.ts'
import { reload } from '@/lib/reload'

const assets = path.resolve(import.meta.dirname, '../dist/assets')
const get = (at: string) => app.request(`http://localhost:4747${at}`, { headers: { host: 'localhost:4747' } }, { door: 'home' })
afterEach(() => vi.unstubAllGlobals())

it('says so when a file of a screen is missing, and nobody keeps that answer', async () => {
  const res = await get('/assets/conversations-OLDOLD00.js')
  expect(res.status).toBe(404)
  expect(res.headers.get('content-type')).not.toContain('html')
  expect(res.headers.get('cache-control')).toBe('no-store')
})
it.skipIf(!fs.existsSync(assets))('lets browsers keep a file that is there, and still answers every address with the page', async () => {
  const file = await get(`/assets/${fs.readdirSync(assets).find(f => f.endsWith('.js'))}`)
  expect([file.status, file.headers.get('cache-control')]).toEqual([200, 'public, max-age=31536000, immutable'])
  const page = await get('/conversations')
  expect([page.status, page.headers.get('cache-control')]).toEqual([200, 'no-cache'])
  expect(await page.text()).toContain('<html')
})
it('fetches a file that was saved wrong once more before it reloads, and leaves the others alone', async () => {
  const at = 'https://crm.example.com', asked: string[] = []
  vi.stubGlobal('location', { origin: at, reload: () => asked.push('reload') })
  vi.stubGlobal('performance', { getEntriesByType: () => ['/assets/thread-1.js', '/assets/home-1.js', '/assets/gone-1.js', '/api/me'].map(p => ({ name: at + p })) })
  vi.stubGlobal('fetch', async (url: string, { cache }: RequestInit) => {
    asked.push(`${cache} ${url.slice(at.length)}`)
    if (url.includes('gone')) throw new TypeError('Failed to fetch')
    return new Response('', { headers: { 'content-type': url.includes('thread') && cache !== 'reload' ? 'text/html' : 'text/javascript' } })
  })
  await reload()
  expect(asked).toEqual(['force-cache /assets/thread-1.js', 'force-cache /assets/home-1.js', 'force-cache /assets/gone-1.js', 'reload /assets/thread-1.js', 'reload'])
})
