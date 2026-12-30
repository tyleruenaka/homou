import type { SectionGroup } from '@shared/sites'
import { wordsIn } from './html'
import { kindOf, NAMES, type Component } from './types'

export const GROUPS: Record<SectionGroup, string> = { hero: 'Welcome', services: 'Services', about: 'About you', proof: 'Reviews and proof', gallery: 'Pictures', steps: 'How it works', pricing: 'Prices', team: 'Team', faq: 'Questions', contact: 'Contact', form: 'Forms', booking: 'Booking', cta: 'Invitation', content: 'Text and more', header: 'Header', footer: 'Footer' }
export const groupOf = (key: string | undefined) => { const start = key?.split('-')[0] ?? ''; return Object.hasOwn(GROUPS, start) ? start as SectionGroup : null }

export function nameOf(c: Component): { name: string; title: string } {
  const kind = kindOf(c), group = groupOf(c.getAttributes()['data-section'])
  let title = ''
  c.onAll((one: Component) => { if (!title && kindOf(one) === 'title') title = wordsIn(one.get('content') ?? '') })
  return { name: kind === 'section' && group ? GROUPS[group] : kind ? NAMES[kind] : 'Section', title: title.length > 60 ? `${title.slice(0, 57)}...` : title }
}
