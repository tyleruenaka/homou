import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, picture } from './pieces.ts'

const HOURS = ['Monday to Friday', 'Saturday', 'Sunday'].map(day => [day, 'Your hours'])
const hours = (classes: string, row = '') => `<ul data-slot="items" class="${classes}">${HOURS.map(([day, time]) => `
          <li data-slot="item" class="flex justify-between gap-6 ${row}"><span data-slot="title">${day}</span><span data-slot="note" class="text-right text-muted-foreground tabular-nums">${time}</span></li>`).join('')}
        </ul>`

export const contact: SectionInfo[] = [
  {
    key: 'contact-lines', group: 'contact', name: 'Large lines', html: `<section id="contact" data-section="contact-lines" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 lg:grid-cols-12 lg:items-end">
      <h2 data-slot="title" class="${H2} lg:col-span-7 lg:text-6xl">Call, write or come by</h2>
      <p data-slot="text" class="${LEAD} lg:col-span-4 lg:col-start-9">Whichever is easiest for you. Pictures of the job help us a lot, so send them if you have some.</p>
    </div>
    <address class="mt-12 border-b border-border not-italic lg:mt-16">${[
      ['phone', 'phone', 'tel:+14155550123', '(415) 555-0123'], ['mail', 'email', 'mailto:name@example.com', 'name@example.com'], ['map-pin', 'address', '/contact', '120 Example Street, Springfield'],
    ].map(([mark, fact, href, text]) => `
      <p class="flex items-center gap-5 border-t border-border py-6 sm:gap-8 sm:py-8 lg:gap-12"><svg data-icon="${mark}" class="size-6 shrink-0 text-primary sm:size-8"></svg><a data-fact="${fact}" href="${href}" class="min-w-0 font-heading text-2xl leading-tight font-semibold tracking-tight wrap-anywhere transition-colors hover:text-primary sm:text-3xl lg:text-5xl">${text}</a></p>`).join('')}
    </address>
  </div>
</section>`,
  },
  {
    key: 'contact-map', group: 'contact', name: 'Map with a card', html: `<section id="contact" data-section="contact-map" data-look="plain" class="relative">
  <div data-homou="map" data-address="" class="h-80 w-full overflow-hidden bg-muted sm:h-96 lg:absolute lg:inset-0 lg:h-full"></div>
  <div class="wrap relative pb-14 lg:py-20">
    <div class="-mt-16 max-w-md rounded-2xl border border-border bg-background p-7 shadow-2xl shadow-black/15 sm:p-9 lg:mt-0">
      <h2 data-slot="title" class="text-3xl leading-[1.1] font-semibold tracking-tight sm:text-4xl">Where to find us</h2>
      <p data-slot="text" class="mt-4 text-muted-foreground">Call before you come, so that somebody is here for you.</p>
      <address class="mt-6 grid gap-3 border-t border-border pt-6 not-italic">
        <p class="flex gap-3"><svg data-icon="map-pin" class="mt-0.5 size-5 shrink-0 text-primary"></svg><span data-fact="address">120 Example Street, Springfield</span></p>
        <p class="flex gap-3"><svg data-icon="phone" class="mt-0.5 size-5 shrink-0 text-primary"></svg><a data-fact="phone" href="tel:+14155550123" class="tabular-nums hover:underline">(415) 555-0123</a></p>
        <p class="flex min-w-0 gap-3"><svg data-icon="mail" class="mt-0.5 size-5 shrink-0 text-primary"></svg><a data-fact="email" href="mailto:name@example.com" class="wrap-anywhere hover:underline">name@example.com</a></p>
      </address>
        ${hours('mt-6 grid gap-2 border-t border-border pt-6')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'contact-tiles', group: 'contact', name: 'Tiles, calling first', html: `<section id="contact" data-section="contact-tiles" data-look="soft" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-3xl">The fastest way is a call</h2>
    <p data-slot="text" class="mt-5 max-w-xl ${LEAD}">If we are up on a ladder and miss you, leave a message.</p>
    <div class="mt-12 grid gap-4 md:grid-cols-2 lg:gap-5">
      <a href="tel:+14155550123" data-fact="phone" class="group flex min-h-60 items-end rounded-2xl bg-primary p-7 font-heading text-[calc(clamp(2rem,9vw,3.25rem)*var(--site-heading-scale))] leading-none font-semibold tracking-tight text-primary-foreground tabular-nums transition-opacity hover:opacity-90 md:row-span-2 md:min-h-80 md:text-[calc(clamp(1.75rem,4vw,3.5rem)*var(--site-heading-scale))] lg:p-10">(415) 555-0123</a>
      <div class="flex flex-col justify-between gap-10 rounded-2xl border border-border bg-card p-7 md:last:row-span-2"><svg data-icon="mail" class="size-7 text-primary"></svg><a data-fact="email" href="mailto:name@example.com" class="text-xl leading-snug font-medium wrap-anywhere transition-colors hover:text-primary lg:text-2xl">name@example.com</a></div>
      <div class="flex flex-col justify-between gap-10 rounded-2xl bg-accent p-7 text-accent-foreground"><svg data-icon="map-pin" class="size-7"></svg><a data-fact="address" href="/contact" class="text-xl leading-snug font-medium hover:underline lg:text-2xl">120 Example Street, Springfield</a></div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'contact-hours', group: 'contact', name: 'Opening hours beside a picture', html: `<section id="contact" data-section="contact-hours" data-look="plain" class="section-space">
  <div class="wrap grid gap-10 lg:grid-cols-12 lg:gap-8">
    ${picture('storefront', 'A shop front with a striped awning', 'aspect-[4/3] w-full rounded-2xl object-cover lg:col-span-6 lg:aspect-auto lg:h-full')}
    <div class="lg:col-span-5 lg:col-start-8 lg:py-6">
      <h2 data-slot="title" class="${H2}">When we are here</h2>
      <p data-slot="text" class="mt-5 ${LEAD}">Come in and tell us about your house.</p>
        ${hours('mt-8 border-b border-border text-lg', 'border-t border-border py-4')}
      <address class="mt-8 grid gap-1 text-lg not-italic">
        <span data-fact="address">120 Example Street, Springfield</span>
        <a data-fact="phone" href="tel:+14155550123" class="font-semibold tabular-nums hover:underline">(415) 555-0123</a>
      </address>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Send us a message</a>
    </div>
  </div>
</section>`,
  },
]
