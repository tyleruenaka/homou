import type { SectionInfo } from '../../sites.ts'
import { BUTTON, BUTTON2, LEAD } from './pieces.ts'

const H1 = 'text-[2.75rem] leading-[1.02] font-semibold tracking-tight sm:text-6xl'
const picture = (name: string, alt: string, classes: string) => `<img data-slot="image" data-stand-in src="/_homou/pic/${name}.svg" alt="${alt}" fetchpriority="high" class="${classes}">`

export const hero: SectionInfo[] = [
  {
    key: 'hero-split', group: 'hero', name: 'Picture on the right', html: `<section data-section="hero-split" data-look="plain" class="relative overflow-hidden">
  <div class="wrap lg:flex lg:min-h-[min(48rem,86svh)] lg:items-center">
    <div class="py-14 sm:py-20 lg:w-1/2 lg:pr-14">
      <p data-slot="eyebrow" class="mb-6 flex items-center gap-3 font-medium text-primary">For homes on the north side of town</p>
      <h1 data-slot="title" class="${H1} lg:text-[3.5rem] xl:text-[4.25rem]">The repairs you keep putting off, done at last</h1>
      <p data-slot="text" class="mt-6 max-w-lg ${LEAD} sm:text-xl">Northside Home Care fixes, paints, cleans and looks after your house. Tell us what is on your list, and we start with what matters most.</p>
      <div class="mt-9 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Get a quote</a>
        <a data-slot="button2" href="/services" class="${BUTTON2}">See what we do</a>
      </div>
    </div>
  </div>
  <div class="px-5 pb-14 sm:px-8 lg:absolute lg:inset-y-0 lg:right-0 lg:w-1/2 lg:p-0">
    ${picture('house', 'A house with a tidy front garden', 'aspect-[4/3] w-full rounded-2xl object-cover lg:aspect-auto lg:h-full lg:rounded-none lg:rounded-bl-[calc(var(--site-radius)*6)]')}
  </div>
</section>`,
  },
  {
    key: 'hero-type', group: 'hero', name: 'Very large title', html: `<section data-section="hero-type" data-look="plain" class="section-space">
  <div class="wrap">
    <h1 data-slot="title" class="text-5xl leading-[0.95] font-semibold tracking-tight text-balance sm:text-7xl lg:text-8xl xl:text-9xl">Good homes need good hands</h1>
    <div class="mt-10 grid gap-8 lg:mt-14 lg:grid-cols-12">
      <div class="lg:order-2 lg:col-span-4 lg:pl-6">
        <p data-slot="text" class="${LEAD} sm:text-xl">We repair, paint and look after houses on the north side of town. Small jobs are welcome.</p>
        <div class="mt-7 flex flex-wrap gap-3">
          <a data-slot="button" href="/contact" class="${BUTTON}">Tell us about your job</a>
          <a data-slot="button2" href="/services" class="${BUTTON2}">Our services</a>
        </div>
      </div>
      ${picture('tools', 'Tools laid out in a row', 'aspect-[4/3] w-full rounded-2xl object-cover sm:aspect-[16/9] lg:col-span-8')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'hero-picture', group: 'hero', name: 'Picture behind the text', html: `<section data-section="hero-picture" data-look="dark" class="relative isolate flex min-h-[min(50rem,88svh)] items-end overflow-hidden">
  ${picture('street', 'A street with a row of houses', 'absolute inset-0 -z-20 size-full object-cover')}
  <div class="absolute inset-0 -z-10 bg-linear-to-t from-background from-10% via-background/75 via-50% to-background/10"></div>
  <div class="wrap grid gap-8 pt-40 pb-12 sm:pb-16 lg:grid-cols-12 lg:items-end lg:pb-20">
    <div class="lg:col-span-8">
      <p data-slot="eyebrow" class="mb-5 font-medium">Northside, Hillcrest and the river streets</p>
      <h1 data-slot="title" class="${H1} lg:text-8xl">Somebody good for every job at home</h1>
    </div>
    <div class="lg:col-span-4 lg:pb-2">
      <p data-slot="text" class="text-lg text-foreground/85">From a tap that drips to a house that needs new paint. Call us once and we take it from there.</p>
      <div class="mt-7 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Get a quote</a>
        <a data-slot="button2" href="/services" class="${BUTTON2.replace('border-border', 'border-foreground/40')}">Our services</a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'hero-form', group: 'hero', name: 'With a form', html: `<section id="ask" data-section="hero-form" data-look="brand" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:col-span-6 lg:py-8">
      <h1 data-slot="title" class="${H1} xl:text-7xl">Tell us what your home needs</h1>
      <p data-slot="text" class="mt-6 max-w-lg ${LEAD} sm:text-xl">Write it down in two sentences. We read it, ask the right questions and tell you what it costs.</p>
      <ul data-slot="items" class="mt-10 max-w-lg border-b border-border">${[
        ['message-circle', 'You tell us what it is about'], ['search', 'We look at it with you'], ['file-text', 'You decide when you know the price'],
      ].map(([mark, text]) => `
        <li data-slot="item" class="flex items-center gap-4 border-t border-border py-4 text-lg font-medium"><svg data-slot="icon" data-icon="${mark}" class="size-6 shrink-0"></svg><span data-slot="title">${text}</span></li>`).join('')}
      </ul>
    </div>
    <div class="lg:col-span-5 lg:col-start-8">
      <div data-look="plain" class="rounded-2xl border border-border p-6 shadow-2xl shadow-black/20 sm:p-9">
        <div data-homou="form" data-id=""></div>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'hero-booking', group: 'hero', name: 'With a calendar', html: `<section id="book" data-section="hero-booking" data-look="soft" class="relative isolate pt-14 sm:pt-20 lg:pt-24">
  <div data-look="plain" class="absolute inset-x-0 bottom-0 -z-10 h-48 lg:h-64"></div>
  <div class="wrap pb-14 sm:pb-20">
    <div class="grid gap-6 lg:grid-cols-12 lg:items-end">
      <h1 data-slot="title" class="${H1} lg:col-span-7 xl:text-7xl">Pick a time and we come to you</h1>
      <div class="lg:col-span-5 lg:pb-2 lg:pl-10">
        <p data-slot="text" class="${LEAD}">We look at the job, measure what needs measuring and tell you what it costs.</p>
        <ul data-slot="items" class="mt-5 flex flex-wrap gap-x-7 gap-y-2 font-medium">${[['clock', 'On a day that suits you'], ['map-pin', 'At your home']].map(([mark, text]) => `
          <li data-slot="item" class="flex items-center gap-2"><svg data-slot="icon" data-icon="${mark}" class="size-5 shrink-0 text-primary"></svg><span data-slot="title">${text}</span></li>`).join('')}
        </ul>
      </div>
    </div>
    <div data-look="plain" class="mt-10 rounded-2xl border border-border p-2 shadow-2xl shadow-black/10 sm:p-6 lg:mt-14">
      <div data-homou="booking" data-id=""></div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'hero-proof', group: 'hero', name: 'Picture, reasons and a review', html: `<section data-section="hero-proof" data-look="soft" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:items-center lg:gap-8">
    <div class="relative order-last lg:order-none lg:col-span-5">
      ${picture('window', 'Sunlight on the wall of a clean living room', 'aspect-[4/3] w-full rounded-2xl object-cover lg:aspect-[4/5]')}
      <figure class="relative mx-4 -mt-14 rounded-xl border border-border bg-card p-6 shadow-xl shadow-black/5 sm:mr-auto sm:ml-8 sm:max-w-sm lg:absolute lg:-right-6 lg:bottom-8 lg:mt-0">
        <svg data-icon="quote" class="size-6 text-primary"></svg>
        <blockquote data-slot="note" class="mt-3 leading-relaxed">Add a real review from a customer here. Two sentences are enough.</blockquote>
      </figure>
    </div>
    <div class="lg:col-span-6 lg:col-start-7">
      <h1 data-slot="title" class="${H1} xl:text-7xl">People you can hand the house key to</h1>
      <p data-slot="text" class="mt-6 max-w-xl ${LEAD} sm:text-xl">It is your home, so you should know who is at the door. Come and meet us first, and ask what you want to know.</p>
      <div class="mt-8 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Meet us</a>
        <a data-slot="button2" href="/about" class="${BUTTON2}">Who we are</a>
      </div>
      <ul data-slot="items" class="mt-12 grid gap-x-8 gap-y-6 border-t border-border pt-8 sm:grid-cols-2">${[
        ['message-circle', 'Ask us first', 'About the job, the price or the people.'], ['receipt-text', 'Know the price', 'You hear it before we start.'],
        ['calendar-check', 'Pick the day', 'We plan it around you.'], ['sparkles', 'Look at it with us', 'We want you to like what you see.'],
      ].map(([mark, title, text]) => `
        <li data-slot="item"><p class="flex items-center gap-2.5 font-semibold"><svg data-slot="icon" data-icon="${mark}" class="size-5 shrink-0 text-primary"></svg><span data-slot="title">${title}</span></p><p data-slot="text" class="mt-1.5 text-muted-foreground">${text}</p></li>`).join('')}
      </ul>
    </div>
  </div>
</section>`,
  },
  {
    key: 'hero-words', group: 'hero', name: 'Only words', html: `<section data-section="hero-words" data-look="plain" class="section-space-lg">
  <div class="wrap text-center">
    <p data-slot="eyebrow" class="font-medium text-primary">Home repair, painting and cleaning</p>
    <h1 data-slot="title" class="mx-auto mt-6 max-w-5xl ${H1} lg:text-8xl">Your house, in good order</h1>
    <p data-slot="text" class="mx-auto mt-7 max-w-xl ${LEAD} sm:text-xl">We look after homes on the north side of town, so that your weekend belongs to you again.</p>
    <div class="mt-10 flex flex-wrap justify-center gap-3">
      <a data-slot="button" href="/contact" class="${BUTTON}">Get in touch</a>
      <a data-slot="button2" href="/services" class="${BUTTON2}">What we do</a>
    </div>
  </div>
</section>`,
  },
  {
    key: 'hero-collage', group: 'hero', name: 'Several pictures', html: `<section data-section="hero-collage" data-look="plain" class="section-space overflow-hidden">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:items-center lg:gap-8">
    <div class="lg:col-span-5">
      <h1 data-slot="title" class="${H1}">Inside, outside and everything between</h1>
      <p data-slot="text" class="mt-6 max-w-lg ${LEAD} sm:text-xl">A house is never just one job. We paint the hall, clear the gutters and plant the bed by the door.</p>
      <div class="mt-9 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Plan a visit</a>
        <a data-slot="button2" href="/work" class="${BUTTON2}">See our work</a>
      </div>
    </div>
    <ul data-slot="items" class="grid grid-cols-6 items-end gap-3 sm:gap-4 lg:col-span-7 lg:pl-8">${[
      ['chair', 'A bright living room', 'col-span-4', 'aspect-[4/3]'], ['door', 'A freshly painted front door', 'col-span-2', 'aspect-[3/4]'],
      ['garden', 'A garden with round hedges', 'col-span-2 self-start', 'aspect-square'], ['kitchen', 'A clean kitchen', 'col-span-4', 'aspect-[16/10]'],
    ].map(([pic, alt, span, ratio]) => `
      <li data-slot="item" class="${span}">${picture(pic, alt, `${ratio} w-full rounded-xl object-cover`)}</li>`).join('')}
    </ul>
  </div>
</section>`,
  },
  {
    key: 'hero-services', group: 'hero', name: 'With your services', html: `<section data-section="hero-services" data-look="dark" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:col-span-5">
      <h1 data-slot="title" class="${H1}">One number for everything your home needs</h1>
      <p data-slot="text" class="mt-6 max-w-md ${LEAD} sm:text-xl">Choose what you need, or just call.</p>
      <div class="mt-8 flex flex-wrap gap-3">
        <a data-slot="button" href="/contact" class="${BUTTON}">Get a quote</a>
      </div>
    </div>
    <ul data-slot="items" class="border-t border-border lg:col-span-6 lg:col-start-7">${[
      ['wrench', 'Repairs', 'Taps, doors, shelves and the small things.'], ['paint-roller', 'Painting', 'One wall or the whole house, inside and out.'],
      ['sparkles', 'Cleaning', 'Weekly, or once before the guests arrive.'], ['trees', 'Garden', 'Mowing, hedges and beds through the year.'],
    ].map(([mark, title, text]) => `
      <li data-slot="item" class="group relative grid grid-cols-[2rem_1fr_auto] items-center gap-x-4 border-b border-border py-6 sm:gap-x-6 sm:py-7">
        <svg data-slot="icon" data-icon="${mark}" class="size-6 sm:size-7"></svg>
        <div class="transition-transform duration-300 group-hover:translate-x-2">
          <h2 data-slot="title" class="text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">${title}</h2>
          <p data-slot="text" class="mt-1 text-muted-foreground">${text}</p>
        </div>
        <a data-slot="button" href="/services" class="flex items-center gap-3 font-medium after:absolute after:inset-0"><span class="sr-only sm:not-sr-only">More</span><svg data-icon="arrow-right" class="size-5"></svg></a>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
]
