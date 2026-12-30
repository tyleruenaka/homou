import type { SectionInfo } from '../../sites.ts'
import { BUTTON } from './pieces.ts'

const brand = (classes: string, mark = 'size-6') => `<a href="/" data-slot="image" class="flex min-w-0 items-center gap-2.5 font-heading leading-tight font-semibold tracking-tight ${classes}"><svg data-slot="icon" data-icon="house" class="${mark} shrink-0 text-primary"></svg><span data-fact="name">Northside Home Care</span></a>`
const LINKS = 'text-[0.9375rem] font-medium text-muted-foreground transition-colors hover:text-foreground aria-[current]:text-foreground'
const SMALL = BUTTON.replace('px-6 py-3.5', 'px-5 py-2.5')
const call = (hide: string) => `<a data-fact="phone" href="tel:+14155550123" aria-label="Call us" class="flex size-11 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-opacity hover:opacity-85 ${hide}"><svg data-icon="phone" class="size-5"></svg></a>`
const main = (more = '') => `<a data-slot="button" href="/contact" class="${SMALL.replace('inline-flex', 'hidden shrink-0 max-sm:min-h-11 max-sm:max-w-32 max-sm:px-3.5 max-sm:text-sm max-sm:leading-tight first:inline-flex sm:inline-flex')}${more}">Get a quote</a>`
const BARS = '<svg data-icon="menu" class="size-5 group-open:hidden"></svg><svg data-icon="x" class="hidden size-5 group-open:block"></svg>'
const menu = (hide: string, more = '') => `<details data-menu class="group ${hide}">
        <summary aria-label="Menu" class="flex size-11 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted">${BARS}</summary>
        <div class="absolute inset-x-0 top-full max-h-[calc(100dvh-5rem)] overflow-y-auto border-y border-border bg-background shadow-xl ${more}">
          <div class="px-5 pt-2 pb-7 sm:px-8">
            <nav data-homou="menu" aria-label="Menu" data-link-class="block border-b border-border py-4 font-heading text-2xl font-semibold tracking-tight" class="flex flex-col"></nav>
            <div class="mt-7 grid gap-3 sm:grid-cols-2">
              <a data-slot="button" href="/contact" class="${BUTTON}">Get a quote</a>
              <a data-fact="phone" href="tel:+14155550123" class="inline-flex items-center justify-center rounded-lg border border-border px-6 py-3.5 font-medium">(415) 555-0123</a>
            </div>
          </div>
        </div>
      </details>`

export const header: SectionInfo[] = [
  {
    key: 'header-line', group: 'header', name: 'Simple bar', html: `<header data-part="header" data-section="header-line" data-look="plain" class="sticky top-0 z-40 border-b border-border">
  <div class="wrap flex min-h-18 items-center justify-between gap-4 py-3 sm:gap-6">
    ${brand('text-lg')}
    <nav data-homou="menu" aria-label="Main menu" data-link-class="${LINKS}" class="hidden items-center gap-8 lg:flex"></nav>
    <div class="flex shrink-0 items-center gap-3 sm:gap-5">
      <a data-fact="phone" href="tel:+14155550123" class="hidden text-[0.9375rem] font-medium tabular-nums md:block">(415) 555-0123</a>
      ${call('md:hidden')}
      ${main()}
      ${menu('lg:hidden')}
    </div>
  </div>
</header>`,
  },
  {
    key: 'header-strip', group: 'header', name: 'With contact details on top', html: `<header data-part="header" data-section="header-strip" data-look="plain" class="sticky top-0 z-40 border-b border-border">
  <div class="bg-foreground text-background">
    <div class="wrap flex items-center justify-between gap-6 py-1 text-sm">
      <a data-fact="address" href="/contact" class="hidden py-1 opacity-90 transition-opacity hover:opacity-100 md:block">120 Example Street, Springfield</a>
      <a data-fact="email" href="mailto:name@example.com" class="min-w-0 truncate py-1 opacity-90 transition-opacity hover:opacity-100 md:ml-auto">name@example.com</a>
      <a data-fact="phone" href="tel:+14155550123" class="shrink-0 py-1 font-semibold tabular-nums">(415) 555-0123</a>
    </div>
  </div>
  <div class="wrap relative flex min-h-20 items-center gap-3 py-3 sm:gap-6">
    ${brand('mr-auto text-xl', 'size-7')}
    <nav data-homou="menu" aria-label="Main menu" data-link-class="${LINKS} border-b-2 border-transparent py-1 aria-[current]:border-primary" class="hidden items-center gap-7 lg:flex"></nav>
    ${main(' lg:ml-3 [header:not(:has([data-fact=phone]))_&]:inline-flex')}
    ${menu('lg:hidden')}
  </div>
</header>`,
  },
  {
    key: 'header-middle', group: 'header', name: 'Name in the middle', html: `<header data-part="header" data-section="header-middle" data-look="plain" class="relative z-40 border-b border-border">
  <div class="wrap grid min-h-20 grid-cols-[auto_1fr_auto] items-center sm:grid-cols-[1fr_auto_1fr] gap-4 py-4 lg:min-h-24">
    <div class="flex items-center">
      <a data-fact="phone" href="tel:+14155550123" class="hidden text-[0.9375rem] font-medium tabular-nums lg:block">(415) 555-0123</a>
      ${menu('lg:hidden')}
    </div>
    ${brand('justify-center text-center text-xl lg:text-3xl', 'hidden size-7 lg:block')}
    <div class="flex justify-end">
      ${call('sm:hidden')}
      ${main()}
    </div>
  </div>
  <div class="wrap hidden lg:block">
    <nav data-homou="menu" aria-label="Main menu" data-link-class="${LINKS}" class="flex justify-center gap-10 border-t border-border py-4"></nav>
  </div>
</header>`,
  },
  {
    key: 'header-card', group: 'header', name: 'Floating card', html: `<header data-part="header" data-section="header-card" data-look="plain" class="sticky top-0 z-40 bg-transparent">
  <div class="wrap py-3 sm:py-4">
    <div class="relative flex min-h-16 items-center justify-between gap-3 rounded-2xl sm:gap-6 border border-border bg-background py-2 pr-2 pl-4 shadow-lg shadow-black/5 sm:pr-3 sm:pl-6">
      ${brand('text-lg')}
      <nav data-homou="menu" aria-label="Main menu" data-link-class="rounded-lg px-3.5 py-2 text-[0.9375rem] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground aria-[current]:bg-muted aria-[current]:text-foreground" class="hidden items-center gap-1 lg:flex"></nav>
      <div class="flex shrink-0 items-center gap-2">
        ${call('sm:hidden')}
        ${main()}
        ${menu('lg:hidden', 'mt-2 rounded-2xl border-x')}
      </div>
    </div>
  </div>
</header>`,
  },
  {
    key: 'header-large', group: 'header', name: 'Large name', html: `<header data-part="header" data-section="header-large" data-look="plain" class="relative z-40">
  <div class="wrap flex min-h-20 items-center justify-between gap-4 py-4 sm:gap-6 lg:min-h-28">
    ${brand('text-2xl lg:text-4xl', 'hidden size-8 sm:block')}
    <div class="flex shrink-0 items-center gap-3 lg:gap-9">
      ${call('sm:hidden')}
      ${main(' lg:order-last')}
      <nav data-homou="menu" aria-label="Main menu" data-link-class="text-lg font-medium underline-offset-8 transition-opacity hover:opacity-70 aria-[current]:underline aria-[current]:decoration-primary aria-[current]:decoration-2" class="hidden items-center gap-9 lg:flex"></nav>
      <details data-menu class="group lg:hidden">
        <summary aria-label="Menu" class="flex size-11 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted">${BARS}</summary>
        <div class="absolute inset-x-0 top-full border-y border-border bg-background shadow-xl">
          <div class="wrap grid gap-10 py-10">
            <nav data-homou="menu" aria-label="Menu" data-link-class="font-heading text-4xl leading-tight font-semibold tracking-tight text-muted-foreground transition-colors hover:text-foreground aria-[current]:text-foreground" class="flex flex-col items-start gap-2"></nav>
            <div class="flex flex-col items-start gap-2 text-lg">
              <a data-fact="phone" href="tel:+14155550123" class="tabular-nums hover:underline">(415) 555-0123</a>
              <a data-fact="email" href="mailto:name@example.com" class="hover:underline">name@example.com</a>
              <a data-slot="button" href="/contact" class="${BUTTON} mt-5">Get a quote</a>
            </div>
          </div>
        </div>
      </details>
    </div>
  </div>
</header>`,
  },
]
