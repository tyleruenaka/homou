import fs from 'node:fs'
import { expect, it } from 'vitest'

it('opens the workspace a notification is from, never another one that happens to be open', async () => {
  const tap = async (scope: string, open: string[]) => {
    const did: string[] = [], on: Record<string, (e: object) => void> = {}, waits: Promise<unknown>[] = []
    const windows = open.map(url => ({ url, focus: async () => did.push(`focus ${url}`), postMessage: (m: { link: string }) => did.push(`go ${m.link}`) }))
    const self = { addEventListener: (name: string, fn: (e: object) => void) => { on[name] = fn }, registration: { scope }, clients: { matchAll: async () => windows, openWindow: async (url: string) => did.push(`open ${url}`) } }
    new Function('self', fs.readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8'))(self)
    on.notificationclick({ notification: { data: { id: 'n', link: '/tasks' }, close() {} }, waitUntil: (p: Promise<unknown>) => waits.push(p) }); await Promise.all(waits)
    return did
  }
  const ROOT = 'https://crm.example.com/', OTHER = `${ROOT}w/abcd1234/`
  expect(await tap(ROOT, [`${OTHER}contacts`])).toEqual([`open ${ROOT}tasks`]); expect(await tap(OTHER, [`${ROOT}contacts`])).toEqual([`open ${OTHER}tasks`])
  expect(await tap(ROOT, [`${OTHER}contacts`, `${ROOT}calendar`])).toEqual([`focus ${ROOT}calendar`, 'go /tasks'])
})
