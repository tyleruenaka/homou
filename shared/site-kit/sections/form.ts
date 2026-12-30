import type { SectionInfo } from '../../sites.ts'
import { H2, LEAD, picture } from './pieces.ts'

const FORM = '<div data-homou="form" data-id=""></div>'

export const form: SectionInfo[] = [
  {
    key: 'form-side', group: 'form', name: 'Text beside the form', html: `<section id="contact" data-section="form-side" data-look="soft" class="section-space">
  <div class="wrap grid gap-10 lg:grid-cols-12 lg:gap-8">
    <div class="lg:sticky lg:top-28 lg:col-span-5 lg:self-start">
      <h2 data-slot="title" class="${H2}">Tell us about the job</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">Two or three sentences are enough. We read every message.</p>
      <address class="mt-9 grid max-w-md gap-4 border-t border-border pt-7 not-italic">
        <p class="flex gap-3"><svg data-icon="phone" class="mt-0.5 size-5 shrink-0 text-primary"></svg><a data-fact="phone" href="tel:+14155550123" class="font-medium tabular-nums hover:underline">(415) 555-0123</a></p>
        <p class="flex min-w-0 gap-3"><svg data-icon="mail" class="mt-0.5 size-5 shrink-0 text-primary"></svg><a data-fact="email" href="mailto:name@example.com" class="font-medium wrap-anywhere hover:underline">name@example.com</a></p>
        <p class="flex gap-3"><svg data-icon="map-pin" class="mt-0.5 size-5 shrink-0 text-primary"></svg><span data-fact="address" class="font-medium">120 Example Street, Springfield</span></p>
      </address>
    </div>
    <div class="lg:col-span-6 lg:col-start-7">
      <div data-look="plain" class="rounded-2xl border border-border p-6 sm:p-10">
        ${FORM}
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'form-middle', group: 'form', name: 'Form in the middle', html: `<section id="contact" data-section="form-middle" data-look="plain" class="section-space">
  <div class="wrap-narrow">
    <h2 data-slot="title" class="text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl lg:text-6xl">How can we help?</h2>
    <p data-slot="text" class="mt-5 ${LEAD}">Leave your name, a number and what it is about. We read every message and get back to you.</p>
    <div class="mt-10 border-t border-border pt-10">
      ${FORM}
    </div>
  </div>
</section>`,
  },
  {
    key: 'form-picture', group: 'form', name: 'Form beside a picture', html: `<section id="contact" data-section="form-picture" data-look="plain" class="relative overflow-hidden">
  ${picture('kitchen', 'A kitchen with a long shelf', 'h-72 w-full object-cover sm:h-96 lg:absolute lg:inset-y-0 lg:left-0 lg:h-full lg:w-1/2')}
  <div class="wrap">
    <div class="py-14 sm:py-20 lg:ml-[50%] lg:py-28 lg:pl-16 xl:pl-24">
      <h2 data-slot="title" class="${H2}">Show us your project</h2>
      <p data-slot="text" class="mt-5 ${LEAD}">A new kitchen wall or a whole house to paint: tell us what you have in mind and when it should be ready.</p>
      <div class="mt-9">
        ${FORM}
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'form-steps', group: 'form', name: 'With what happens next', html: `<section id="contact" data-section="form-steps" data-look="brand" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:col-span-6">
      <h2 data-slot="title" class="${H2} lg:text-6xl">Send this and lean back</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">This is what happens once your message is with us.</p>
      <ol data-slot="items" class="mt-10 grid max-w-lg gap-8 [counter-reset:step]">${[
        ['We get in touch', 'A short talk, so we understand what you need.'], ['We come and look', 'At a time that suits you.'], ['You get a price', 'And you decide in your own time.'],
      ].map(([title, text]) => `
        <li data-slot="item" class="grid grid-cols-[3.5rem_1fr] [counter-increment:step] before:font-heading before:text-4xl before:leading-none before:font-semibold before:text-muted-foreground before:content-[counter(step)] sm:grid-cols-[5rem_1fr] sm:before:text-5xl">
          <div><h3 data-slot="title" class="text-xl font-semibold tracking-tight">${title}</h3><p data-slot="text" class="mt-1 text-muted-foreground">${text}</p></div>
        </li>`).join('')}
      </ol>
    </div>
    <div class="lg:col-span-5 lg:col-start-8">
      <div data-look="plain" class="rounded-2xl p-6 shadow-2xl shadow-black/20 sm:p-9">
        ${FORM}
      </div>
    </div>
  </div>
</section>`,
  },
]
