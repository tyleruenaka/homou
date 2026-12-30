import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, icon, LEAD, LINK, picture } from './pieces.ts'

export const services: SectionInfo[] = [
  {
    key: 'services-list', group: 'services', name: 'List with lines', html: `<section data-section="services-list" data-look="plain" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:sticky lg:top-28 lg:col-span-4 lg:self-start">
      <h2 data-slot="title" class="${H2}">What we can take off your list</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">One team for the work a home asks for. Tell us what you need, and we say honestly if we are the right people for it.</p>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Ask for a quote</a>
    </div>
    <ul data-slot="items" class="border-b border-border lg:col-span-7 lg:col-start-6">${[
      ['House cleaning', 'Every week, every two weeks or once before guests arrive.'],
      ['Small repairs', 'Dripping taps, loose handles, the shelf that never got put up.'],
      ['Painting', 'One wall or the whole house. We cover the floors, move the furniture and put it back.'],
      ['Garden care', 'Mowing, hedges, beds and leaves, from the first warm day to the last.'],
      ['Windows and gutters', 'Inside and out, frames included. Gutters cleared before the heavy rain comes.'],
    ].map(([title, text]) => `
      <li data-slot="item" class="group border-t border-border py-7 sm:grid sm:grid-cols-2 sm:items-baseline sm:gap-8 sm:py-8">
        <h3 data-slot="title" class="text-2xl font-semibold tracking-tight transition-transform duration-300 group-hover:translate-x-2 lg:text-3xl">${title}</h3>
        <p data-slot="text" class="mt-2 text-muted-foreground sm:mt-0">${text}</p>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
  {
    key: 'services-bento', group: 'services', name: 'Tiles in two sizes', html: `<section data-section="services-bento" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 md:grid-cols-5 md:items-end">
      <h2 data-slot="title" class="${H2} md:col-span-3">Everything a home needs, from one team</h2>
      <p data-slot="text" class="${LEAD} md:col-span-2">Not sure if it is something for us? Ask. We tell you honestly.</p>
    </div>
    <div data-slot="items" class="mt-12 grid gap-4 md:grid-cols-5 lg:gap-5">${[
      ['sparkles', 'House cleaning', 'Weekly, every two weeks or once before guests arrive. Tell us how you like things, and we remember.', 'window', 'Light falling through a clean window'],
      ['wrench', 'Small repairs', 'Taps, hinges, shelves, sockets. Collect the little things and we do them in one visit.'],
      ['paint-roller', 'Painting', 'One wall or the whole house. Floors covered, furniture back in its place.'],
      ['trees', 'Garden care', 'Mowing, hedges and beds, from the first warm day to the last leaf.', 'leaves', 'Leaves in many shades'],
    ].map(([mark, title, text, pic, alt]) => `
      <article data-slot="item" class="@container overflow-hidden rounded-2xl bg-muted md:col-span-2 md:nth-[4n]:col-span-3 md:nth-[4n+1]:col-span-3 nth-[4n+2]:bg-primary nth-[4n+2]:text-primary-foreground nth-[4n+3]:bg-foreground nth-[4n+3]:text-background md:last:odd:col-span-5">
        <div class="flex h-full flex-col @lg:flex-row-reverse">${pic ? `
          ${picture(pic, alt, 'aspect-[16/10] w-full object-cover @lg:aspect-auto @lg:w-1/2')}` : ''}
          <div class="flex min-h-56 flex-1 flex-col justify-between gap-10 p-7 @lg:min-h-80 lg:p-8">
            ${icon(mark, 'size-7')}
            <div>
              <h3 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h3>
              <p data-slot="text" class="mt-2">${text}</p>
            </div>
          </div>
        </div>
      </article>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'services-rows', group: 'services', name: 'Big rows with pictures', html: `<section data-section="services-rows" data-look="plain" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-3xl">Three things we do, and do properly</h2>
    <p data-slot="text" class="mt-5 max-w-xl ${LEAD}">Start with one of these. The rest follows when you know us.</p>
  </div>
  <div data-slot="items" class="mt-12 lg:mt-16">${[
    ['House cleaning', 'Kitchen, bathrooms, floors and the corners nobody sees. Once, or on a day that we agree on.', 'Ask about cleaning', 'kitchen', 'A tidy kitchen'],
    ['Repairs and painting', 'Write down everything that squeaks, drips or peels. We work through the list with you.', 'Send us your list', 'tools', 'Tools laid out in a row'],
    ['Garden care', 'We mow, cut, plant and clear up, and we leave the path swept. Once, or all through the year.', 'Ask about your garden', 'garden', 'A garden with a path and a white fence'],
  ].map(([title, text, button, pic, alt]) => `
    <article data-slot="item" class="group grid bg-muted md:min-h-[30rem] md:grid-cols-2 xl:min-h-[34rem]">
      <div class="relative aspect-[4/3] md:aspect-auto md:group-even:order-last">
        ${picture(pic, alt, 'absolute inset-0 size-full object-cover')}
      </div>
      <div class="flex flex-col items-start justify-center px-[clamp(1.25rem,4vw,2.5rem)] py-12 md:px-12 lg:px-20 md:group-even:pl-[max(clamp(1.25rem,4vw,2.5rem),calc(50vw-37.5rem))]">
        <h3 data-slot="title" class="text-3xl leading-[1.12] font-semibold tracking-tight lg:text-4xl">${title}</h3>
        <p data-slot="text" class="mt-4 max-w-md ${LEAD}">${text}</p>
        <a data-slot="button" href="/contact" class="${LINK} mt-7">${button}</a>
      </div>
    </article>`).join('')}
  </div>
</section>`,
  },
  {
    key: 'services-tabs', group: 'services', name: 'Choose one, see more', html: `<section data-section="services-tabs" data-look="soft" class="section-space">
  <div class="wrap">
    <div class="relative lg:min-h-[42rem]">
      <h2 data-slot="title" class="${H2} max-w-xl lg:w-[36%] lg:pr-6">Pick what you need help with</h2>
      <div data-slot="items" class="mt-10 border-b border-border lg:mt-14 lg:w-[36%]">${[
        ['House cleaning', 'A home that is clean when you come back to it. Tell us which rooms matter most to you, and we agree on a day.', 'Book a first clean', 'mirror', 'A clean shelf under a mirror'],
        ['Small repairs', 'Taps, doors, shelves, blinds and the things you keep walking past. Write them down, and we go through the list together.', 'Send us your list', 'tools', 'Tools laid out in a row'],
        ['Painting', 'We help you choose the color, cover what has to stay clean and leave the room the way we found it, only fresher.', 'Ask about painting', 'paper', 'Layers of colored paper'],
        ['Garden care', 'Regular visits from spring to autumn, or one good day of work when it has all grown over your head.', 'Ask about your garden', 'leaves', 'Leaves in many shades'],
      ].map(([title, text, button, pic, alt], i) => `
        <details data-slot="item" name="services"${i ? '' : ' open'} class="group border-t border-border">
          <summary class="flex items-center justify-between gap-4 py-5 lg:py-6 lg:group-open:pointer-events-none">
            <h3 data-slot="title" class="text-xl font-semibold tracking-tight transition-opacity group-open:opacity-100 lg:text-2xl lg:opacity-65 lg:group-hover:opacity-100">${title}</h3>
            <svg data-icon="chevron-right" class="size-5 shrink-0 transition-transform group-open:rotate-90 lg:size-6 lg:group-open:translate-x-1 lg:group-open:rotate-0 lg:group-open:text-primary"></svg>
          </summary>
          <div class="pb-8 lg:absolute lg:inset-y-0 lg:right-0 lg:flex lg:w-[58%] lg:flex-col lg:overflow-hidden lg:rounded-2xl lg:bg-card lg:pb-0">
            ${picture(pic, alt, 'aspect-[16/10] w-full rounded-xl object-cover lg:aspect-auto lg:min-h-0 lg:flex-1 lg:rounded-none')}
            <div class="mt-5 lg:mt-0 lg:flex lg:items-end lg:justify-between lg:gap-10 lg:p-8">
              <p data-slot="text" class="max-w-lg text-muted-foreground lg:text-lg">${text}</p>
              <a data-slot="button" href="/contact" class="${BUTTON} mt-6 shrink-0 lg:mt-0">${button}</a>
            </div>
          </div>
        </details>`).join('')}
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'services-icons', group: 'services', name: 'Small grid with icons', html: `<section data-section="services-icons" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
      <h2 data-slot="title" class="${H2} max-w-xl">Whatever the house needs next</h2>
      <a data-slot="button" href="/services" class="${LINK} shrink-0 self-start md:self-auto">See everything we do</a>
    </div>
    <div class="mt-12 overflow-hidden rounded-2xl border border-border">
      <ul data-slot="items" class="-mr-px -mb-px grid sm:grid-cols-2 lg:grid-cols-4 lg:has-[>:last-child:nth-child(-n+3)]:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] lg:has-[>:last-child:nth-child(5)]:grid-cols-3 lg:has-[>:last-child:nth-child(6)]:grid-cols-3">${[
        ['sparkles', 'Cleaning', 'Weekly, or once before guests.'],
        ['wrench', 'Repairs', 'All the small things in one visit.'],
        ['paint-roller', 'Painting', 'Walls, doors and window frames.'],
        ['trees', 'Garden', 'Mowing, hedges and beds.'],
        ['droplets', 'Gutters', 'Cleared before the heavy rain.'],
        ['panels-top-left', 'Windows', 'Inside, outside and the frames.'],
        ['truck', 'Clearing out', 'Old furniture and garden waste.'],
        ['key-round', 'While you are away', 'Post, plants and a look around.'],
      ].map(([mark, title, text]) => `
        <li data-slot="item" class="group flex gap-4 border-r border-b border-border p-6 transition-colors hover:bg-muted sm:block lg:p-7">
          ${icon(mark, 'mt-0.5 size-6 shrink-0 text-primary sm:mt-0')}
          <div class="sm:mt-10">
            <h3 data-slot="title" class="text-lg font-semibold">${title}</h3>
            <p data-slot="text" class="mt-1 text-muted-foreground">${text}</p>
          </div>
        </li>`).join('')}
      </ul>
    </div>
  </div>
</section>`,
  },
  {
    key: 'services-numbers', group: 'services', name: 'Tall columns with numbers', html: `<section data-section="services-numbers" data-look="dark" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
      <h2 data-slot="title" class="${H2}">Four ways we look after a home</h2>
      <p data-slot="text" class="max-w-md ${LEAD}">Take one, or let us take care of all four.</p>
    </div>
    <ol data-slot="items" class="mt-14 grid [counter-reset:service] sm:grid-cols-2 sm:gap-y-10 lg:mt-20 lg:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">${[
      ['Clean', 'A set day, and a home that smells fresh when you open the door.'],
      ['Repair', 'Everything that drips, squeaks or hangs crooked, done in one visit.'],
      ['Paint', 'Colors chosen with you, clean edges, and no drops on the floor.'],
      ['Grow', 'Lawn, hedges and beds, looked after from the first warm day to the last leaf.'],
    ].map(([title, text]) => `
      <li data-slot="item" class="flex gap-6 border-t border-border py-7 [counter-increment:service] before:w-14 before:shrink-0 before:font-heading before:text-4xl before:leading-none before:font-semibold before:text-primary before:lining-nums before:content-[counter(service)] sm:border-t-0 sm:border-l sm:px-6 sm:py-2 lg:min-h-96 lg:flex-col lg:gap-32 lg:before:-ml-1 lg:before:text-7xl">
        <div>
          <h3 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h3>
          <p data-slot="text" class="mt-2 text-muted-foreground">${text}</p>
        </div>
      </li>`).join('')}
    </ol>
  </div>
</section>`,
  },
  {
    key: 'services-prices', group: 'services', name: 'With prices', html: `<section data-section="services-prices" data-look="soft" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:col-span-5">
      ${picture('mirror', 'A clean shelf under a mirror', 'aspect-[16/10] w-full rounded-2xl object-cover sm:aspect-[21/9] lg:aspect-auto lg:h-full lg:max-h-[46rem]')}
    </div>
    <div class="lg:col-span-6 lg:col-start-7 lg:py-6">
      <h2 data-slot="title" class="${H2}">What it costs</h2>
      <p data-slot="text" class="mt-5 max-w-lg ${LEAD}">You hear the price before we start, so you can decide.</p>
      <ul data-slot="items" class="mt-10">${[
        ['House cleaning', 'from $00', 'Bedrooms, kitchen and bathrooms'],
        ['Small repairs', '$00 an hour', 'Bring us the whole list, we start with what matters most'],
        ['Painting a room', 'from $00', 'Walls, ceiling and the edges between'],
        ['Garden visit', 'from $00', 'Mowing, edges and beds'],
        ['Window cleaning', 'from $00', 'Inside and out, frames and sills'],
      ].map(([title, price, text]) => `
        <li data-slot="item" class="border-b border-border py-5 first:pt-0">
          <div class="flex items-baseline justify-between gap-6">
            <h3 data-slot="title" class="text-xl font-semibold tracking-tight">${title}</h3>
            <span data-slot="price" class="shrink-0 text-lg font-medium tabular-nums">${price}</span>
          </div>
          <p data-slot="text" class="mt-1 text-muted-foreground">${text}</p>
        </li>`).join('')}
      </ul>
      <div class="mt-9 flex flex-wrap items-center gap-x-6 gap-y-4">
        <a data-slot="button" href="/contact" class="${BUTTON}">Ask for your price</a>
        <p data-slot="note" class="text-muted-foreground">Something else in mind? Ask us.</p>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'services-featured', group: 'services', name: 'One big, the rest below', html: `<section data-section="services-featured" data-look="plain" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-2xl">Start with a clean house. Stay for the rest.</h2>
    <div data-slot="items" class="mt-10 grid gap-x-6 gap-y-10 sm:grid-cols-3 lg:mt-14 lg:gap-x-8 lg:gap-y-14">${[
      ['House cleaning', 'A good way to get to know us. Tell us which rooms matter most to you, and we start there.', 'Book a first clean', 'kitchen', 'A tidy kitchen'],
      ['Small repairs', 'One visit for everything that drips or squeaks.', 'Send us your list', 'tools', 'Tools laid out in a row'],
      ['Painting', 'Clean edges, covered floors, furniture put back.', 'Ask about painting', 'paper', 'Layers of colored paper'],
      ['Garden care', 'Lawn, hedges and beds, all through the year.', 'Ask about your garden', 'leaves', 'Leaves in many shades'],
    ].map(([title, text, button, pic, alt]) => `
      <article data-slot="item" class="@container sm:first:col-span-full">
        <div class="@2xl:grid @2xl:grid-cols-12 @2xl:items-end">
          ${picture(pic, alt, 'aspect-[4/3] w-full rounded-2xl object-cover @2xl:col-span-9 @2xl:col-start-1 @2xl:row-start-1 @2xl:aspect-[16/10]')}
          <div class="mt-5 @2xl:col-span-6 @2xl:col-start-7 @2xl:row-start-1 @2xl:mt-0 @2xl:rounded-tl-3xl @2xl:bg-background @2xl:pt-10 @2xl:pl-10 @5xl:col-span-5 @5xl:col-start-8 @5xl:pt-12 @5xl:pl-12">
            <h3 data-slot="title" class="text-xl font-semibold tracking-tight @2xl:text-3xl @5xl:text-4xl">${title}</h3>
            <p data-slot="text" class="mt-2 text-muted-foreground @2xl:mt-4 @2xl:text-lg">${text}</p>
            <a data-slot="button" href="/contact" class="${LINK} mt-4 inline-block @2xl:mt-6">${button}</a>
          </div>
        </div>
      </article>`).join('')}
    </div>
  </div>
</section>`,
  },
]
