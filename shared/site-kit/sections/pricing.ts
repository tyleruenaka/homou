import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, LINK } from './pieces.ts'

const included = (list: string[], indent: string) => list.map(text => `
${indent}<li data-slot="item" class="flex gap-3"><svg data-icon="check" class="mt-1 size-4 shrink-0"></svg><span data-slot="title">${text}</span></li>`).join('')

export const pricing: SectionInfo[] = [
  {
    key: 'pricing-plans', group: 'pricing', name: 'Three plans', html: `<section data-section="pricing-plans" data-look="soft" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 lg:grid-cols-12 lg:items-end lg:gap-8">
      <h2 data-slot="title" class="${H2} lg:col-span-7">Choose how often you want to see us</h2>
      <p data-slot="text" class="${LEAD} lg:col-span-4 lg:col-start-9">Not sure which one fits? Ask us, and we help you choose.</p>
    </div>
    <div data-slot="items" class="mt-14 grid gap-5 lg:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] lg:items-center">${[
      ['Now and then', '$00', 'per visit', 'For the big clean before guests, or after a long winter.', ['All rooms, top to bottom', 'The corners nobody sees', 'On a day that suits you'], 'Book one visit'],
      ['Every two weeks', '$00', 'per visit', 'Often enough to feel it every day.', ['Every room, visit after visit', 'Kitchen and bathrooms in depth', 'On a set day', 'Tell us what matters most'], 'Start with this one'],
      ['Every week', '$00', 'per visit', 'For full houses with children, pets or very little time.', ['Everything in the plan before', 'More time for each room', 'On a set day'], 'Ask about weekly visits'],
    ].map(([title, price, note, text, list, button]) => `
      <article data-slot="item" class="group flex flex-col gap-7 rounded-2xl border border-border bg-card p-7 sm:p-9 md:max-lg:grid md:max-lg:grid-cols-2 nth-2:border-transparent nth-2:bg-primary nth-2:text-primary-foreground lg:only:max-w-xl lg:nth-2:py-14 lg:first:nth-last-3:-mr-5 lg:first:nth-last-3:rounded-r-none lg:first:nth-last-3:border-r-0 lg:last:nth-3:-ml-5 lg:last:nth-3:rounded-l-none lg:last:nth-3:border-l-0">
        <div>
          <h3 data-slot="title" class="text-xl font-semibold tracking-tight">${title}</h3>
          <p class="mt-5 flex items-baseline gap-2">
            <span data-slot="price" class="font-heading text-5xl leading-none font-semibold tracking-tight lining-nums tabular-nums">${price}</span>
            <span data-slot="note" class="text-muted-foreground group-nth-2:text-primary-foreground">${note}</span>
          </p>
          <p data-slot="text" class="mt-5 text-muted-foreground group-nth-2:text-primary-foreground">${text}</p>
        </div>
        <ul data-slot="items" class="space-y-3 border-t border-current/15 pt-7 md:max-lg:col-start-2 md:max-lg:row-span-2 md:max-lg:row-start-1 md:max-lg:border-t-0 md:max-lg:border-l md:max-lg:pt-0 md:max-lg:pl-8">${included(list as string[], '          ')}
        </ul>
        <a data-slot="button" href="/contact" class="mt-2 inline-flex items-center justify-center self-end rounded-lg border border-current/25 lg:self-stretch px-6 py-3.5 text-center font-medium transition-opacity group-nth-2:border-transparent group-nth-2:bg-primary-foreground group-nth-2:text-primary hover:opacity-75">${button}</a>
      </article>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'pricing-list', group: 'pricing', name: 'Price list', html: `<section data-section="pricing-list" data-look="plain" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2}">Our prices</h2>
    <p data-slot="text" class="mt-5 max-w-xl ${LEAD}">These are the prices we start from. After a short look at your home you get the exact one.</p>
    <ul data-slot="items" class="mt-12 gap-x-16 lg:columns-2">${[
      ['Regular cleaning', 'Every week or every two weeks', '$00'],
      ['Deep cleaning', 'Once, with windows and oven', '$00'],
      ['Move-out cleaning', 'Ready to hand over the keys', '$00'],
      ['Handyman visit', 'For the small things on your list', '$00'],
      ['Painting a room', 'Walls, ceiling and the edges between', '$00'],
      ['Mowing and edges', 'From the first warm day to the last', '$00'],
      ['Cutting hedges', 'Up to head height', '$00'],
      ['Clearing gutters', 'With a look at the roof edge', '$00'],
    ].map(([title, text, price]) => `
      <li data-slot="item" class="grid break-inside-avoid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 border-b border-dashed border-border py-5">
        <div>
          <h3 data-slot="title" class="text-xl font-semibold tracking-tight">${title}</h3>
          <p data-slot="text" class="mt-0.5 text-muted-foreground">${text}</p>
        </div>
        <span data-slot="price" class="font-heading text-2xl leading-tight font-semibold lining-nums tabular-nums">${price}</span>
      </li>`).join('')}
    </ul>
    <div class="mt-10 flex flex-wrap items-center gap-x-8 gap-y-4">
      <a data-slot="button" href="/contact" class="${BUTTON}">Get your exact price</a>
      <p data-slot="note" class="text-muted-foreground">Something else in mind? Ask us.</p>
    </div>
  </div>
</section>`,
  },
  {
    key: 'pricing-one', group: 'pricing', name: 'One clear offer', html: `<section data-section="pricing-one" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid overflow-hidden rounded-3xl bg-primary text-primary-foreground lg:grid-cols-12">
      <div class="p-8 sm:p-12 lg:col-span-7 lg:p-16">
        <h2 data-slot="title" class="${H2}">Start with one visit</h2>
        <p data-slot="text" class="mt-5 max-w-lg text-lg">See how we work before you decide anything else.</p>
        <p class="mt-12 flex flex-wrap items-end gap-x-4 gap-y-2 lg:mt-20">
          <span data-slot="price" class="font-heading text-7xl leading-none font-semibold tracking-tighter lining-nums tabular-nums lg:text-9xl">$00</span>
          <span data-slot="note" class="pb-1 text-lg lg:pb-3">for the first visit</span>
        </p>
      </div>
      <div class="flex flex-col justify-between gap-10 border-t border-primary-foreground/20 p-8 sm:p-12 lg:col-span-5 lg:border-t-0 lg:border-l">
        <ul data-slot="items" class="space-y-4 text-lg">${included(['You choose what comes first', 'You see how we work', 'You hear what the rest would cost', 'You decide in your own time'], '          ')}
        </ul>
        <a data-slot="button" href="/contact" class="inline-flex items-center justify-center rounded-lg bg-primary-foreground px-6 py-4 text-center font-medium text-primary transition-opacity hover:opacity-85">Book your first visit</a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'pricing-two', group: 'pricing', name: 'Two ways to pay', html: `<section data-section="pricing-two" data-look="plain" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-3xl">Pay for the hour, or for the whole job</h2>
    <div data-slot="items" class="mt-12 grid border-t border-border md:grid-cols-2 lg:mt-16">${[
      ['By the hour', '$00', 'an hour', 'Good for a list of small things. We work through it from the top and stop when you say stop.', ['You write the list', 'We start with what matters most', 'You say when to stop'], 'Send us your list'],
      ['By the job', '$00', 'and up', 'Good for a room, a garden or a move. You know the price before we begin.', ['We look at it together', 'You decide when you know the price', 'You see it before we leave'], 'Ask for a price'],
    ].map(([title, price, note, text, list, button]) => `
      <article data-slot="item" class="flex flex-col items-start py-10 not-last:border-b not-last:border-border md:pt-12 md:not-last:border-b-0 md:odd:border-r md:odd:border-border md:odd:pr-8 md:even:pl-8 lg:odd:pr-16 lg:even:pl-16">
        <h3 data-slot="title" class="text-xl font-semibold tracking-tight text-primary">${title}</h3>
        <p class="mt-6 flex flex-wrap items-baseline gap-x-3">
          <span data-slot="price" class="font-heading text-6xl leading-none font-semibold tracking-tighter lining-nums tabular-nums lg:text-8xl">${price}</span>
          <span data-slot="note" class="${LEAD}">${note}</span>
        </p>
        <p data-slot="text" class="mt-7 max-w-md ${LEAD}">${text}</p>
        <ul data-slot="items" class="mt-7 mb-9 space-y-3">${included(list as string[], '          ')}
        </ul>
        <a data-slot="button" href="/contact" class="${LINK} mt-auto">${button}</a>
      </article>`).join('')}
    </div>
  </div>
</section>`,
  },
]
