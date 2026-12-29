import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { TOOLS } from '../server/ai/all-tools.ts'
import { formatValue, timeSteps, type Format, type WidgetData } from '../shared/metrics.ts'
import { groupText, READS, stepText } from '../web/src/features/ai/steps'
import { WidgetBody } from '../web/src/features/dashboards/widget-body'

// The email parts need a browser as soon as they load, and nothing here shows an email.
vi.mock('../web/src/features/conversations/data', () => ({ plainText: String }))
vi.mock('../web/src/features/conversations/email-body', () => ({ EmailBody: () => null }))
vi.mock('../web/src/features/conversations/email-editor', () => ({ EmailEditor: () => null }))

const step = (name: string, label: string) => ({ type: 'tool' as const, name, label, input: {}, result: 'x', status: 'done' as const, at: 0 })

describe('steps in a chat', () => {
  it('tell looking something up from doing something, for every tool there is', () => {
    expect(TOOLS.filter(t => READS.test(t.name) !== (t.risk === 'read')).map(t => t.name)).toEqual([])
    for (const name of ['search_web', 'find_people', 'read_page', 'open_account_page', 'scroll_down']) expect(READS.test(name), name).toBe(true)
    expect(groupText([step('run_report', 'Work out contacts'), step('workflow_stats', 'Read the numbers'), step('build_dashboard', 'Build the dashboard "Sales" with 4 widgets')])).toBe('Built the dashboard "Sales" with 4 widgets')
  })
  it('say what was done as done', () => {
    // These three are the same in the past.
    const same = /^(Set|Read|Put)\b/, labels = TOOLS.filter(t => t.risk !== 'read').map(t => t.label).concat('Pause "A"', 'Turn on "A"', 'Carry on with "A"', 'Try "A" in practice', 'Repeat "Call" every week', 'Work out contacts')
    expect(labels.filter(l => !same.test(l) && stepText(step('x_y', l)).startsWith(l.split(' ')[0] + ' '))).toEqual([])
  })
})

describe('a number tile', () => {
  const data = (more: Partial<WidgetData> = {}): WidgetData => ({ columns: [{ key: 'm0', label: 'Open', format: 'number', total: 28, better: null, adds: true }], rows: [], group: null, time: false, split: false, about: 'x', period: null, ...more })
  const html = (d: WidgetData) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(WidgetBody, { widget: { type: 'number', title: 'Open' }, data: d, currency: 'USD' })))
  it('says underneath when it is about this moment and not about the dates', () => { expect(html(data({ now: true }))).toContain('Right now'); expect(html(data())).not.toContain('Right now') })
})

describe('an axis with time on it', () => {
  const steps = (max: number, format: Format) => timeSteps(max, format)?.map(n => formatValue(n, format))
  it('has round steps in the unit people read, and always reaches the longest bar', () => {
    expect(steps(51.8, 'days')).toEqual(['0 days', '20 days', '40 days', '60 days'])
    expect(steps(170, 'minutes')).toEqual(['0 min', '1 hour', '2 hours', '3 hours'])
    expect(steps(75_000, 'minutes')?.at(-1)).toBe('60 days')
    for (const f of ['seconds', 'minutes', 'days'] as const) for (const max of [0, 0.4, 7, 61, 999, 40_000, 9_000_000]) expect(timeSteps(max, f)!.at(-1)).toBeGreaterThanOrEqual(max)
    expect(timeSteps(50, 'money')).toBeNull()
  })
})

describe('two tabs in one chat', () => {
  it('put the question back in the box when the other tab was quicker', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
    vi.stubGlobal('document', { querySelector: () => null })
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Still working on the question before.', code: 'busy' }), { status: 409, headers: { 'content-type': 'application/json' } }))
    const { ask, draftOf } = await import('../web/src/features/chat/store'), file = { id: 'f1', name: 'a.pdf', mime: 'application/pdf', size: 10 }
    expect(ask('t1', { text: 'And in Denver?', files: [file], model: 'fast' })).toBe('t1')
    await vi.waitFor(() => expect(draftOf('t1')).toMatchObject({ text: 'And in Denver?', files: [{ row: file }] }))
    vi.unstubAllGlobals()
  })
})
