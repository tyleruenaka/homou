import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, picture } from './pieces.ts'

export const steps: SectionInfo[] = [
  {
    key: 'steps-line', group: 'steps', name: 'Along a line', html: `<section data-section="steps-line" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="flex flex-col items-start gap-8 md:flex-row md:items-end md:justify-between">
      <h2 data-slot="title" class="${H2} max-w-xl">From your first message to a finished job</h2>
      <a data-slot="button" href="/contact" class="${BUTTON} shrink-0">Start with a message</a>
    </div>
    <ol data-slot="items" class="mt-14 grid [counter-reset:step] lg:mt-20 lg:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] lg:gap-y-12">${[
      ['You write or call', 'Tell us what is on your mind. A photo helps, but a sentence is enough.'],
      ['We come and look', 'A short visit at a time that suits you.'],
      ['You get a price', 'With everything in it. Take your time to think it over.'],
      ['We do the work', 'On the day we agreed. You look at it with us before we leave.'],
    ].map(([title, text]) => `
      <li data-slot="item" class="relative pb-10 pl-16 [counter-increment:step] before:absolute before:top-0 before:left-0 before:z-10 before:grid before:size-10 before:place-items-center before:rounded-full before:bg-primary before:font-heading before:font-semibold before:text-primary-foreground before:lining-nums before:content-[counter(step)] after:absolute after:top-0 after:bottom-0 after:left-5 after:w-px after:bg-border last:pb-0 last:after:hidden lg:pt-16 lg:pr-8 lg:pb-0 lg:pl-0 lg:after:top-5 lg:after:right-0 lg:after:bottom-auto lg:after:left-0 lg:after:h-px lg:after:w-full">
        <h3 data-slot="title" class="pt-1.5 text-xl font-semibold tracking-tight lg:pt-0">${title}</h3>
        <p data-slot="text" class="mt-2 text-muted-foreground">${text}</p>
      </li>`).join('')}
    </ol>
  </div>
</section>`,
  },
  {
    key: 'steps-stairs', group: 'steps', name: 'Like stairs, with pictures', html: `<section data-section="steps-stairs" data-look="soft" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-3xl">Three steps, and none of them are hard</h2>
    <ol data-slot="items" class="mt-12 grid gap-x-6 gap-y-12 [counter-reset:step] md:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] lg:mt-0 lg:gap-x-10">${[
      ['Tell us', 'Write down what bothers you about the house. A few words are enough.', 'desk', 'A desk with a notebook'],
      ['Meet us', 'We come by, look at everything and tell you what it costs.', 'door', 'A front door between two small trees'],
      ['Lean back', 'We do the work and clear up. You only need to open the door.', 'chair', 'An armchair and a lamp'],
    ].map(([title, text, pic, alt]) => `
      <li data-slot="item" class="[counter-increment:step] md:only:max-w-md lg:nth-1:pt-14 lg:nth-2:pt-28 lg:nth-3:pt-42 lg:nth-4:pt-56 lg:nth-5:pt-70">
        ${picture(pic, alt, 'aspect-[4/3] w-full rounded-2xl object-cover md:aspect-square')}
        <div class="mt-5 flex gap-4 before:font-heading before:text-5xl before:leading-[0.9] before:font-semibold before:text-primary before:lining-nums before:content-[counter(step)] md:flex-col lg:flex-row lg:before:text-6xl">
          <div>
            <h3 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h3>
            <p data-slot="text" class="mt-2 text-muted-foreground">${text}</p>
          </div>
        </div>
      </li>`).join('')}
    </ol>
  </div>
</section>`,
  },
  {
    key: 'steps-side', group: 'steps', name: 'Picture beside the steps', html: `<section data-section="steps-side" data-look="plain" class="section-space">
  <div class="wrap grid gap-12 md:grid-cols-12 md:gap-8">
    <div class="md:col-span-5">
      ${picture('house', 'A house with a path to the door', 'aspect-[4/3] w-full rounded-2xl object-cover md:sticky md:top-28 md:aspect-[4/5]')}
    </div>
    <div class="md:col-span-7 lg:col-span-6 lg:col-start-7">
      <h2 data-slot="title" class="${H2}">What happens after you call</h2>
      <p data-slot="text" class="mt-5 ${LEAD}">This is all there is to it.</p>
      <ol data-slot="items" class="mt-10 [counter-reset:step]">${[
        ['We listen', 'You tell us what is broken, dirty or overgrown. We ask a few questions and find a day.'],
        ['We look at it together', 'Somebody from the team walks through the house with you and writes everything down.'],
        ['You say yes, or not', 'You know the price. If you want to sleep on it, sleep on it.'],
        ['We turn up', 'On the day we agreed. You see the result before we pack up.'],
      ].map(([title, text]) => `
        <li data-slot="item" class="flex gap-6 border-t border-border py-6 [counter-increment:step] before:w-10 before:shrink-0 before:pt-1 before:font-medium before:text-primary before:tabular-nums before:content-[counter(step,decimal-leading-zero)] lg:gap-10">
          <div>
            <h3 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h3>
            <p data-slot="text" class="mt-2 text-muted-foreground">${text}</p>
          </div>
        </li>`).join('')}
      </ol>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-4">Ask for a visit</a>
    </div>
  </div>
</section>`,
  },
  {
    key: 'steps-panel', group: 'steps', name: 'One panel in parts', html: `<section data-section="steps-panel" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 lg:grid-cols-12 lg:items-end lg:gap-8">
      <h2 data-slot="title" class="${H2} lg:col-span-7">Your first visit, hour by hour</h2>
      <p data-slot="text" class="${LEAD} lg:col-span-4 lg:col-start-9">So you know what to expect when the bell rings.</p>
    </div>
    <ol data-slot="items" class="mt-12 grid overflow-hidden rounded-2xl lg:grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]">${[
      ['When we arrive', 'Shoes off, a quick hello', 'We walk through the rooms with you and agree on what matters most today.'],
      ['While we work', 'You do something else', 'Stay, go out, or make a call in the next room. We only ask when we need to.'],
      ['Before we go', 'You have a look', 'We walk through once more. If you spot something, we do it right away.'],
    ].map(([note, title, text]) => `
      <li data-slot="item" class="group flex flex-col bg-muted p-7 not-last:border-b not-last:border-border last:bg-primary last:text-primary-foreground sm:p-9 lg:min-h-96 lg:not-last:border-r lg:not-last:border-b-0">
        <span data-slot="note" class="font-medium text-muted-foreground group-last:text-primary-foreground">${note}</span>
        <h3 data-slot="title" class="mt-8 text-2xl font-semibold tracking-tight lg:mt-auto lg:text-3xl">${title}</h3>
        <p data-slot="text" class="mt-3">${text}</p>
      </li>`).join('')}
    </ol>
  </div>
</section>`,
  },
]
