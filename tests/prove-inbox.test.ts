// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationView } from '../shared/types.ts'
import { useConversations, type View } from '../web/src/features/conversations/actions'
import { splitHtml } from '../web/src/features/conversations/email-html'
import { useShown } from '../web/src/features/conversations/use-shown'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const until = async (is: () => boolean) => { for (let i = 0; i < 200 && !is(); i++) await wait(10); await wait(20) }
const wait = (ms: number) => act(() => new Promise<void>(done => setTimeout(done, ms)))
/** Puts it on a page and notes every different thing that was on screen. */
function show<P extends object>(Part: (props: P) => ReactNode, client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })) {
  const box = document.createElement('div'), root = createRoot(box), seen: string[] = []
  const watch = new MutationObserver(() => { if (seen.at(-1) !== box.textContent) seen.push(box.textContent!) })
  watch.observe(box, { childList: true, characterData: true, subtree: true })
  return { box, seen, client, draw: (props: P) => act(async () => root.render(createElement(QueryClientProvider, { client }, createElement(Part, props)))), stop: () => act(async () => root.unmount()) }
}
afterEach(() => { vi.unstubAllGlobals() })

describe('nothing blinks in the inbox', () => {
  it('keeps the list there while another tab loads', async () => {
    vi.stubGlobal('fetch', async (url: string) => { await new Promise(r => setTimeout(r, 40)); return Response.json([{ id: url.includes('unread') ? 'unread' : 'all' }]) })
    const page = show(({ view }: { view: View }) => { const { data } = useConversations({ view, limit: 60 }); return data ? data.map((c: ConversationView) => c.id).join() : 'grey blocks' })
    await page.draw({ view: 'all' }); await until(() => page.box.textContent === 'all')
    page.seen.length = 0
    await page.draw({ view: 'unread' }); await until(() => page.box.textContent === 'unread')
    expect(page.seen).toEqual(['unread'])
    await page.stop()
  })
  it('keeps the conversation there until the next has everything, also what one answer asks for next', async () => {
    const load = (key: string, value: string | undefined) => useQuery({ queryKey: [key, value], queryFn: () => new Promise<string>(done => setTimeout(() => done(`${value}`), 30)), enabled: !!value }).data
    const One = ({ id }: { id: string }) => { const a = load('conversation', id), b = load('messages', a); return `${a ?? '-'}${b ?? '-'}` }
    const page = show(({ id }: { id?: string }) => { const shown = useShown(id); return [...new Set([shown, id])].filter(x => x != null).map(x => createElement(x === shown ? 'main' : 'template', { key: x }, createElement(One, { id: x }))) })
    const seen: string[] = [], look = () => { const now = page.box.querySelector('main')?.textContent ?? ''; if (seen.at(-1) !== now) seen.push(now) }
    new MutationObserver(look).observe(page.box, { childList: true, characterData: true, subtree: true })
    const main = () => page.box.querySelector('main')?.textContent
    await page.draw({ id: 'A' }); await until(() => main() === 'AA')
    await page.draw({ id: 'B' }); await until(() => main() === 'BB')
    await page.draw({ id: undefined }); await until(() => !main())
    await page.draw({ id: 'A' }); await until(() => main() === 'AA')
    expect(seen.filter(Boolean)).toEqual(['AA', 'BB', 'AA'])
    await page.stop()
  })
  it('does not wait forever for an answer that does not come', async () => {
    const page = show(({ id }: { id: string }) => { const shown = useShown(id); useQuery({ queryKey: ['never', id], queryFn: () => new Promise<string>(() => {}) }); return shown ?? 'nothing yet' })
    await page.draw({ id: 'A' }); await wait(100)
    expect(page.box.textContent).toBe('nothing yet')
    await until(() => page.box.textContent === 'A')
    expect(page.box.textContent).toBe('A')
    await page.stop()
  })
})

describe('an email in plain text', () => {
  const plain = (text: string) => splitHtml(`<pre style="white-space:pre-wrap;font:inherit">${text}</pre>`)
  it('hides the earlier emails under it, the same as one with formatting', () => {
    const { full, own } = plain('See you Tuesday.\r\n\r\nOn Mon, Dec 1, Ann wrote:\r\n&gt; Does Tuesday work?\r\n&gt; Ann')
    expect(own).toContain('See you Tuesday.')
    expect(own).not.toContain('Does Tuesday work?')
    expect(full).toContain('Does Tuesday work?')
    expect(plain('Just one line').own).toBeNull()
  })
})
