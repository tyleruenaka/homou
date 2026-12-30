import type { SectionInfo } from '../../sites.ts'
import { BUTTON, LEAD } from './pieces.ts'

const NAME = '<span data-fact="name">Northside Home Care</span>'
const brand = (classes: string, mark = 'size-6') => `<a href="/" data-slot="image" class="inline-flex items-center gap-2.5 font-heading leading-tight font-semibold tracking-tight ${classes}"><svg data-slot="icon" data-icon="house" class="${mark} shrink-0"></svg>${NAME}</a>`
const QUIET = 'text-muted-foreground transition-colors hover:text-foreground'
const RIGHTS = '<p>© <span data-fact="year">2026</span> <span data-fact="legal">Northside Home Care LLC</span></p>'
const LEGAL = `<nav aria-label="Legal" class="flex flex-wrap gap-x-6 gap-y-2"><a href="/privacy" class="py-1 transition-colors hover:text-foreground">Privacy policy</a><a href="/terms" class="py-1 transition-colors hover:text-foreground">Terms</a></nav>`
const reach = (line: string) => `<a data-fact="phone" href="tel:+14155550123" class="${line} tabular-nums">(415) 555-0123</a>
        <a data-fact="email" href="mailto:name@example.com" class="${line} wrap-anywhere">name@example.com</a>
        <span data-fact="address" class="text-muted-foreground">120 Example Street, Springfield</span>`

export const footer: SectionInfo[] = [
  {
    key: 'footer-columns', group: 'footer', name: 'Columns', html: `<footer data-part="footer" data-section="footer-columns" data-look="dark">
  <div class="wrap pt-16 pb-8 lg:pt-20">
    <div class="grid gap-12 sm:grid-cols-2 lg:grid-cols-12 lg:gap-8">
      <div class="sm:col-span-2 lg:col-span-6">
        ${brand('text-2xl', 'size-7')}
        <p data-slot="text" class="mt-5 max-w-sm text-muted-foreground">Repairs, painting, cleaning and garden care for homes on the north side of town.</p>
      </div>
      <div class="lg:col-span-3">
        <h2 class="text-sm font-semibold">Pages</h2>
        <nav data-homou="menu" aria-label="Footer menu" data-link-class="${QUIET}" class="mt-4 flex flex-col items-start gap-2.5"></nav>
      </div>
      <address class="flex flex-col items-start gap-2.5 not-italic lg:col-span-3">
        <h2 class="mb-1.5 text-sm font-semibold">Contact</h2>
        ${reach(QUIET)}
      </address>
    </div>
    <div class="mt-14 flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border-t border-border pt-7 text-sm text-muted-foreground">
      ${RIGHTS}
      ${LEGAL}
    </div>
  </div>
</footer>`,
  },
  {
    key: 'footer-line', group: 'footer', name: 'Short', html: `<footer data-part="footer" data-section="footer-line" data-look="plain" class="border-t border-border">
  <div class="wrap grid gap-x-10 gap-y-6 py-10 lg:grid-cols-[1fr_auto] lg:items-center">
    ${brand('text-xl')}
    <nav data-homou="menu" aria-label="Footer menu" data-link-class="font-medium transition-colors hover:text-primary" class="flex flex-wrap gap-x-7 gap-y-2"></nav>
    <div class="flex flex-wrap justify-between gap-x-6 gap-y-2 text-sm text-muted-foreground lg:col-span-2">
      ${RIGHTS}
      ${LEGAL}
    </div>
  </div>
</footer>`,
  },
  {
    key: 'footer-name', group: 'footer', name: 'Name in very large letters', html: `<footer data-part="footer" data-section="footer-name" data-look="brand" class="overflow-hidden">
  <div class="wrap pt-14 pb-8 lg:pt-20">
    <div class="grid gap-10 sm:grid-cols-2 lg:grid-cols-12 lg:gap-8">
      <p data-slot="text" class="max-w-md text-xl leading-snug sm:col-span-2 lg:col-span-5 lg:text-2xl">Good hands for good homes. Tell us what yours needs.</p>
      <nav data-homou="menu" aria-label="Footer menu" data-link-class="${QUIET}" class="flex flex-col items-start gap-2.5 lg:col-span-3 lg:col-start-7"></nav>
      <address class="flex flex-col items-start gap-2.5 not-italic lg:col-span-3">
        ${reach(QUIET)}
      </address>
    </div>
    <a href="/" class="mt-16 block border-t border-border pt-8 font-heading text-[calc(clamp(3rem,11vw,10rem)*var(--site-heading-scale))] leading-[0.92] font-semibold tracking-tight text-balance lg:mt-24">${NAME}</a>
    <div class="mt-10 flex flex-wrap items-center justify-between gap-x-8 gap-y-3 text-sm text-muted-foreground">
      ${RIGHTS}
      ${LEGAL}
    </div>
  </div>
</footer>`,
  },
  {
    key: 'footer-invite', group: 'footer', name: 'With an invitation', html: `<footer data-part="footer" data-section="footer-invite" data-look="dark">
  <div class="wrap pt-16 pb-8 lg:pt-24">
    <div class="grid gap-7 border-b border-border pb-14 lg:grid-cols-12 lg:items-end lg:pb-20">
      <h2 data-slot="title" class="text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl lg:col-span-8 lg:text-6xl">Your house has a list. Give it to us.</h2>
      <div class="lg:col-span-4 lg:flex lg:justify-end"><a data-slot="button" href="/contact" class="${BUTTON} gap-3 text-lg">Get a quote<svg data-icon="arrow-right" class="size-5"></svg></a></div>
    </div>
    <div class="grid gap-10 pt-12 lg:grid-cols-12 lg:gap-8">
      <div class="lg:col-span-6">${brand('text-xl')}</div>
      <nav data-homou="menu" aria-label="Footer menu" data-link-class="${QUIET}" class="flex flex-col items-start gap-2.5 lg:col-span-3"></nav>
      <address class="flex flex-col items-start gap-2.5 not-italic lg:col-span-3">
        ${reach(QUIET)}
      </address>
    </div>
    <div class="mt-14 flex flex-wrap items-center justify-between gap-x-8 gap-y-3 text-sm text-muted-foreground">
      ${RIGHTS}
      ${LEGAL}
    </div>
  </div>
</footer>`,
  },
  {
    key: 'footer-middle', group: 'footer', name: 'In the middle, with social links', html: `<footer data-part="footer" data-section="footer-middle" data-look="soft">
  <div class="wrap flex flex-col items-center gap-8 pt-16 pb-9 text-center lg:pt-24">
    ${brand('flex-col text-3xl lg:text-5xl', 'size-9')}
    <p data-slot="text" class="max-w-md ${LEAD}">Looking after homes on the north side of town.</p>
    <nav data-homou="menu" aria-label="Footer menu" data-link-class="font-medium transition-colors hover:text-primary" class="flex flex-wrap justify-center gap-x-8 gap-y-3"></nav>
    <ul class="flex flex-wrap justify-center gap-2">${[['facebook', 'Facebook'], ['instagram', 'Instagram'], ['google', 'Google']].map(([key, label]) => `
      <li><a href="https://www.${key}.com/" aria-label="${label}" class="flex size-11 items-center justify-center rounded-lg border border-border transition-colors hover:bg-primary hover:text-primary-foreground"><svg data-icon="social:${key}" class="size-5"></svg></a></li>`).join('')}
    </ul>
    <div class="mt-6 flex w-full flex-wrap items-center justify-center gap-x-8 gap-y-3 border-t border-border pt-7 text-sm text-muted-foreground">
      ${RIGHTS}
      ${LEGAL}
    </div>
  </div>
</footer>`,
  },
]
