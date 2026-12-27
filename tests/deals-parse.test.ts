import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { dueLabel, endOfDay, parseTask } from '../web/src/features/tasks/parse.ts'

// Thursday
const now = new Date(2026, 11, 24, 10, 30)
const at = (month: number, date: number, h?: number, m = 0, year = 2026) => (h === undefined ? endOfDay(new Date(year, month - 1, date)) : new Date(year, month - 1, date, h, m).getTime())
const p = (text: string) => parseTask(text, now)

describe('quick add', () => {
  it.each([
    ['call Maya tomorrow 3pm', 'Call Maya', at(12, 25, 15)],
    ['Send invoice today', 'Send invoice', at(12, 24)],
    ['pay rent on Jan 5', 'Pay rent', at(1, 5, undefined, 0, 2027)],
    ['pay rent 1/5 at 9:30am', 'Pay rent', at(1, 5, 9, 30, 2027)],
    ['renew 3rd march 2028', 'Renew', at(3, 3, undefined, 0, 2028)],
    ['prep deck friday', 'Prep deck', at(12, 25)],
    ['prep deck next friday', 'Prep deck', at(1, 1, undefined, 0, 2027)],
    ['prep deck thursday morning', 'Prep deck', at(12, 31, 9)],
    ['prep deck mon 14:00', 'Prep deck', at(12, 28, 14)],
    ['follow up in 2 weeks', 'Follow up', at(1, 7, undefined, 0, 2027)],
    ['check oven in 20 min', 'Check oven', at(12, 24, 10, 50)],
    ['standup 9am', 'Standup', at(12, 25, 9)],
    ['standup at 4', 'Standup', at(12, 24, 16)],
    ['plan the week next week', 'Plan the week', at(12, 28)],
    ['dinner tonight', 'Dinner', at(12, 24, 19)],
    ['Buy sun cream', 'Buy sun cream', null],
    ['Ask if May works', 'Ask if May works', null],
    ['Order 3 chairs', 'Order 3 chairs', null],
    ['Read chapter 4/5 of the book', 'Read chapter 4/5 of the book', null],
    ['pay 2/30', 'Pay 2/30', null],
    ['pay on 2/3/2027', 'Pay', at(2, 3, undefined, 0, 2027)],
  ])('%s', (text, title, dueAt) => { expect(p(text)).toMatchObject({ title, dueAt }) })

  it('knows the kind of task and who it is about', () => {
    expect(p('call maya about the demo tomorrow')).toMatchObject({ type: 'call', who: 'maya', title: 'Call maya about the demo' })
    expect(p('email Daniel Okafor friday')).toMatchObject({ type: 'email', who: 'Daniel Okafor' })
    expect(p('text Elena: afternoons?')).toMatchObject({ type: 'sms', who: 'Elena' })
    expect(p('Lunch with Tom Lindqvist noon')).toMatchObject({ type: 'todo', who: 'Tom Lindqvist', dueAt: at(12, 24, 12) })
    expect(p('Write the report').who).toBeNull()
  })
  it('understands repeats and priority', () => {
    expect(p('call mum every sunday 5pm')).toMatchObject({ title: 'Call mum', repeat: { every: 'week', n: 1 }, dueAt: at(12, 27, 17) })
    expect(p('invoice every 2 weeks !high')).toMatchObject({ title: 'Invoice', repeat: { every: 'week', n: 2 }, priority: 'high', dueAt: at(12, 24) })
    expect(p('inbox zero daily')).toMatchObject({ title: 'Inbox zero', repeat: { every: 'day', n: 1 } })
    expect(p('fix login p1').priority).toBe('high')
    expect(p('Go now!').priority).toBe('none')
  })
  it('leaves a part alone when told to', () => {
    expect(parseTask('Watch Tomorrow Never Dies', now, ['date'])).toMatchObject({ title: 'Watch Tomorrow Never Dies', dueAt: null })
  })
  it('names due dates plainly', () => {
    vi.useFakeTimers({ toFake: ['Date'], now })
    onTestFinished(() => { vi.useRealTimers() })
    expect([at(12, 24), at(12, 25, 15), at(12, 28), at(1, 5, 9, 30, 2027)].map(ms => dueLabel(ms, now.getTime())).slice(2)).toEqual(['Monday', 'Jan 5, 2027, 9:30 AM'])
  })
})
