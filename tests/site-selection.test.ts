import { beforeAll, describe, expect, it } from 'vitest'
import '../server/ai/all-tools.ts'
import { lookAt } from '../server/ai/screen.ts'
import { seed } from '../server/db/seed.ts'
import { createSite, updatePage } from '../server/services/sites.ts'

beforeAll(() => { seed() })

describe('what Ask AI knows about the open editor', () => {
  const part = (key: string, title: string, text: string) => `<section data-section="${key}" data-look="plain"><h2>${title}</h2><p>${text}</p></section>`
  it('names the section that is selected, and its texts', () => {
    const site = createSite({ name: 'Acme' }), { id } = site, home = site.pages[0]
    updatePage(id, home.id, { html: part('hero-type', 'Hello', 'First words') + part('about-story', 'Our story', 'We started "small" in a garage') })
    const second = lookAt(`/sites/${id}?section=2`)
    expect(second.label).toBe(`${home.name}: Our story`)
    expect(second.text).toContain('Section 2 of the open page is selected')
    expect(second.text).toContain("We started 'small' in a garage")
    expect(second.ideas).toContain('Make this shorter')
    expect(lookAt(`/sites/${id}?section=footer`).text).toContain('The footer, the same on all pages, is selected')
    for (const at of ['', '?section=9', '?section=2&view=settings']) expect(lookAt(`/sites/${id}${at}`).text, at).not.toContain('selected in the editor')
  })
})
