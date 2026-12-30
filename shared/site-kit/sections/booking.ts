import type { SectionInfo } from '../../sites.ts'
import { H2, LEAD, picture } from './pieces.ts'

const CALENDAR = '<div data-homou="booking" data-id=""></div>'

export const booking: SectionInfo[] = [
  {
    key: 'booking-side', group: 'booking', name: 'Text beside the calendar', html: `<section id="book" data-section="booking-side" data-look="soft" class="section-space">
  <div class="wrap grid gap-10 lg:grid-cols-12 lg:gap-8">
    <div class="lg:sticky lg:top-28 lg:col-span-4 lg:self-start">
      <h2 data-slot="title" class="${H2}">Book a visit</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">Choose a day that suits you. We come by, look at the work and tell you what it costs.</p>
      <ul data-slot="items" class="mt-9 max-w-md border-b border-border">${[
        ['clock', 'Pick a day and a time'], ['message-circle', 'Tell us what it is about'], ['house', 'We come and look at it'],
      ].map(([mark, text]) => `
        <li data-slot="item" class="flex items-center gap-3 border-t border-border py-3.5 font-medium"><svg data-slot="icon" data-icon="${mark}" class="size-5 shrink-0 text-primary"></svg><span data-slot="title">${text}</span></li>`).join('')}
      </ul>
    </div>
    <div class="lg:col-span-8 lg:pl-8">
      <div data-look="plain" class="rounded-2xl border border-border p-2 sm:p-6">
        ${CALENDAR}
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'booking-wide', group: 'booking', name: 'Wide calendar', html: `<section id="book" data-section="booking-wide" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 lg:grid-cols-12 lg:items-end">
      <h2 data-slot="title" class="text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl lg:col-span-7 lg:text-7xl">When does it suit you?</h2>
      <p data-slot="text" class="${LEAD} lg:col-span-4 lg:col-start-9">These are the times we have open right now. Pick the one you like.</p>
    </div>
    <div class="mt-10 border-t border-border pt-8 lg:mt-14 lg:pt-12">
      ${CALENDAR}
    </div>
  </div>
</section>`,
  },
  {
    key: 'booking-picture', group: 'booking', name: 'Calendar over a picture', html: `<section id="book" data-section="booking-picture" data-look="dark" class="relative isolate">
  ${picture('arch', 'A row of arches with the sun behind', 'absolute inset-0 -z-20 size-full object-cover')}
  <div class="absolute inset-0 -z-10 bg-background/70"></div>
  <div class="wrap section-space">
    <h2 data-slot="title" class="max-w-4xl text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl lg:text-7xl">Let us meet</h2>
    <p data-slot="text" class="mt-5 max-w-lg text-lg text-foreground/85">A talk at your kitchen table says more than ten emails. Pick a time below.</p>
    <div data-look="plain" class="mt-10 rounded-2xl p-2 shadow-2xl shadow-black/30 sm:p-6">
      ${CALENDAR}
    </div>
  </div>
</section>`,
  },
]
