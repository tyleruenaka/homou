import type { SectionInfo } from '../../sites.ts'
import { BUTTON, BUTTON2, LEAD, picture } from './pieces.ts'

export const cta: SectionInfo[] = [
  {
    key: 'cta-band', group: 'cta', name: 'Colored band', html: `<section data-section="cta-band" data-look="brand" class="section-space">
  <div class="wrap grid gap-8 lg:grid-cols-12 lg:items-end">
    <h2 data-slot="title" class="text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl lg:col-span-8 lg:text-7xl">What has been on your list the longest?</h2>
    <div class="lg:col-span-4 lg:pb-2">
      <p data-slot="text" class="${LEAD}">Start with that one. We take care of the rest when you are ready.</p>
      <div class="mt-6 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Get a quote</a>
        <a data-slot="button2" href="/services" class="${BUTTON2}">See our services</a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'cta-panel', group: 'cta', name: 'Panel with a picture', html: `<section data-section="cta-panel" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="overflow-hidden rounded-3xl bg-primary text-primary-foreground lg:grid lg:grid-cols-12">
      <div class="p-7 sm:p-12 lg:col-span-7 lg:p-16">
        <h2 data-slot="title" class="max-w-xl text-3xl leading-[1.08] font-semibold tracking-tight sm:text-4xl lg:text-5xl">Moving in, moving out, or finally making it nice?</h2>
        <p data-slot="text" class="mt-5 max-w-md text-lg text-primary-foreground/95">Tell us the date and what has to be ready. We plan the work around it.</p>
        <div class="mt-9 flex flex-wrap gap-3">
          <a data-slot="button" href="/contact" class="${BUTTON.replace('bg-primary', 'bg-primary-foreground').replace('text-primary-foreground', 'text-primary')}">Plan the work</a>
          <a data-slot="button2" href="/services" class="${BUTTON2.replace('border-border', 'border-primary-foreground/40').replace('hover:bg-muted', 'hover:bg-primary-foreground/10')}">What we do</a>
        </div>
      </div>
      <div class="relative h-64 sm:h-80 lg:col-span-5 lg:h-auto">${picture('door', 'A front door between two small trees', 'absolute inset-0 size-full object-cover')}</div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'cta-picture', group: 'cta', name: 'Card on a wide picture', html: `<section data-section="cta-picture" data-look="plain" class="relative isolate overflow-hidden">
  ${picture('hills', 'Hills in the evening light', 'h-72 w-full object-cover sm:absolute sm:inset-0 sm:-z-10 sm:h-full')}
  <div class="wrap relative -mt-16 pb-14 sm:mt-0 sm:py-24 lg:py-32">
    <div class="max-w-xl rounded-2xl border border-border bg-background p-7 shadow-2xl shadow-black/15 sm:p-10">
      <h2 data-slot="title" class="text-3xl leading-[1.1] font-semibold tracking-tight sm:text-4xl">Keep your weekend for yourself</h2>
      <p data-slot="text" class="mt-4 ${LEAD}">Leave the hedge, the gutters and the garage door to us.</p>
      <div class="mt-7 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Ask about regular care</a>
        <a data-slot="button2" href="/services" class="${BUTTON2}">Our services</a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'cta-line', group: 'cta', name: 'One huge link', html: `<section data-section="cta-line" data-look="dark" class="section-space">
  <div class="wrap">
    <div class="group relative border-y border-border py-10 sm:py-14">
      <p data-slot="text" class="${LEAD}">Not sure if we do it? Ask. We tell you honestly.</p>
      <div class="mt-4 flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
        <h2 data-slot="title" class="text-5xl leading-none font-semibold tracking-tight transition-transform duration-500 group-hover:translate-x-2 sm:text-7xl lg:text-8xl">Let us have a look</h2>
        <a data-slot="button" href="/contact" class="${BUTTON} shrink-0 gap-3 self-start text-lg after:absolute after:inset-0 lg:mb-2 lg:self-auto">Write to us<svg data-icon="arrow-right" class="size-5 transition-transform duration-500 group-hover:translate-x-1"></svg></a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'cta-phone', group: 'cta', name: 'Big phone number', html: `<section data-section="cta-phone" data-look="soft" class="section-space">
  <div class="wrap grid gap-6 lg:grid-cols-12 lg:items-center lg:gap-8">
    <div class="lg:col-span-4">
      <h2 data-slot="title" class="text-2xl leading-snug font-semibold tracking-tight lg:text-3xl">Rather talk to a person?</h2>
      <p data-slot="text" class="mt-3 max-w-sm text-muted-foreground">Call us. If we cannot pick up right away, leave a message.</p>
    </div>
    <div class="lg:col-span-8 lg:border-l lg:border-border lg:pl-12">
      <a data-fact="phone" href="tel:+14155550123" class="font-heading text-[calc(clamp(2.25rem,9.5vw,6rem)*var(--site-heading-scale))] leading-none font-semibold tracking-tight tabular-nums underline decoration-accent decoration-[0.05em] underline-offset-[0.16em] transition-colors hover:text-primary lg:text-[calc(clamp(4rem,6.6vw,6rem)*var(--site-heading-scale))]">(415) 555-0123</a>
    </div>
  </div>
</section>`,
  },
]
