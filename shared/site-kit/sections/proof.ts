import type { SectionInfo } from '../../sites.ts'
import { H2, icon, LEAD, LINK, picture } from './pieces.ts'

const stars = `<div role="img" aria-label="Five out of five stars" class="flex gap-1">${'<svg data-icon="star" class="size-4 fill-current"></svg>'.repeat(5)}</div>`

export const proof: SectionInfo[] = [
  {
    key: 'proof-reviews', group: 'proof', name: 'Wall of reviews', html: `<section data-section="proof-reviews" data-look="soft" class="section-space">
  <div class="wrap">
    <div class="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
      <h2 data-slot="title" class="${H2} max-w-xl">What people say when we have left</h2>
      <a data-slot="button" href="/contact" class="${LINK} shrink-0 self-start md:self-auto">Leave us a review</a>
    </div>
    <div data-slot="items" class="mt-12 gap-5 sm:columns-2 lg:columns-3">${[
      'Add a real review from a customer. Pick one that says what you did and how it felt afterwards, in their own words.',
      'Add a real review from a customer. Short ones work well here.',
      'Add a real review from a customer. The best ones mention a detail only a real person would know, like the dog, the stairs or the rain that day.',
      'Add a real review from a customer. Ask them first if you may use their name.',
      'Add a real review from a customer. You can copy it from Google, word for word.',
      'Add a real review from a customer. A longer one is welcome too, it gives this wall its rhythm. Three or four sentences are plenty.',
    ].map(text => `
      <figure data-slot="item" class="group mb-5 break-inside-avoid rounded-2xl border border-border bg-card p-7 first:border-transparent first:bg-primary first:text-primary-foreground">
        ${stars}
        <blockquote data-slot="text" class="mt-5 text-lg">${text}</blockquote>
        <figcaption class="mt-6 text-sm">
          <span data-slot="name" class="block font-semibold">Customer name</span>
          <span data-slot="role" class="block text-muted-foreground group-first:text-primary-foreground">What we did for them</span>
        </figcaption>
      </figure>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'proof-quote', group: 'proof', name: 'One big quote', html: `<section data-section="proof-quote" data-look="brand" class="section-space">
  <figure class="wrap grid items-center gap-10 md:grid-cols-12 md:gap-8">
    <div class="md:col-span-4">
      ${picture('plant', 'A plant in a pot', 'aspect-square w-28 rounded-2xl object-cover md:aspect-[3/4] md:w-full')}
    </div>
    <div class="md:col-span-8 lg:col-span-7 lg:col-start-6">
      <svg data-icon="quote" class="size-10 fill-current lg:size-14"></svg>
      <blockquote data-slot="text" class="mt-6 font-heading text-2xl leading-snug font-medium tracking-tight text-balance sm:text-3xl lg:text-4xl lg:leading-tight">Add a real review from a customer. Choose the one sentence you would read out loud to somebody new.</blockquote>
      <figcaption class="mt-8 border-t border-border pt-5">
        <span data-slot="name" class="block font-semibold">Customer name</span>
        <span data-slot="role" class="block text-muted-foreground">Where they live, or what we did for them</span>
      </figcaption>
    </div>
  </figure>
</section>`,
  },
  {
    key: 'proof-logos', group: 'proof', name: 'Logos', html: `<section data-section="proof-logos" data-look="plain" class="section-space-sm">
  <div class="wrap grid gap-8 lg:grid-cols-12 lg:items-center">
    <p data-slot="text" class="max-w-xs text-lg font-medium lg:col-span-3">Partners and certificates you can check</p>
    <ul data-slot="items" class="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border sm:grid-cols-4 lg:col-span-9">${[
      ['columns', 'Your certificate'], ['arch', 'Your partner'], ['stones', 'Your supplier'], ['sea', 'Your association'],
    ].map(([pic, name]) => `
      <li data-slot="item" class="flex flex-col items-center justify-center gap-3 px-4 py-8 text-center outline outline-border">
        ${picture(pic, `Logo of ${name.toLowerCase()}`, 'h-10 w-auto max-w-32 rounded-sm object-contain')}
        <span data-slot="name" class="text-sm text-muted-foreground">${name}</span>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
  {
    key: 'proof-results', group: 'proof', name: 'Big results', html: `<section data-section="proof-results" data-look="dark" class="section-space">
  <div class="wrap grid gap-10 lg:grid-cols-12 lg:gap-8">
    <div class="lg:col-span-4">
      <h2 data-slot="title" class="${H2}">In numbers</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">Ask us about any of them. We are glad to tell you more.</p>
    </div>
    <dl data-slot="items" class="lg:col-span-7 lg:col-start-6">${[
      ['00', 'Say in one line what this number stands for.'],
      ['000', 'Say in one line what this number stands for.'],
      ['00%', 'Say in one line what this number stands for.'],
    ].map(([title, text]) => `
      <div data-slot="item" class="grid gap-2 border-t border-border py-7 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] sm:items-end sm:gap-8 lg:py-9">
        <dt data-slot="title" class="font-heading text-6xl leading-none font-semibold tracking-tighter whitespace-nowrap lining-nums xl:text-7xl">${title}</dt>
        <dd data-slot="text" class="${LEAD}">${text}</dd>
      </div>`).join('')}
    </dl>
  </div>
</section>`,
  },
  {
    key: 'proof-badges', group: 'proof', name: 'Reasons to trust you', html: `<section data-section="proof-badges" data-look="soft" class="section-space-sm">
  <div class="wrap">
    <h2 data-slot="title" class="text-2xl leading-snug font-semibold tracking-tight lg:text-3xl">What you can count on</h2>
    <ul data-slot="items" class="mt-8 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">${[
      ['message-circle', 'Straight answers', 'Also when the answer is no.'],
      ['receipt-text', 'The price first', 'You hear it before we start.'],
      ['calendar-check', 'A day that suits you', 'We plan it together.'],
      ['rotate-ccw', 'Not right yet?', 'Tell us, and we look at it again.'],
    ].map(([mark, title, text]) => `
      <li data-slot="item" class="flex gap-4 lg:border-l lg:border-border lg:pl-6">
        ${icon(mark, 'mt-0.5 size-6 shrink-0 text-primary')}
        <div>
          <h3 data-slot="title" class="font-semibold">${title}</h3>
          <p data-slot="text" class="mt-0.5 text-muted-foreground">${text}</p>
        </div>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
  {
    key: 'proof-before-after', group: 'proof', name: 'Before and after', html: `<section data-section="proof-before-after" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 md:grid-cols-2 md:items-end md:gap-16">
      <h2 data-slot="title" class="${H2}">Before and after</h2>
      <p data-slot="text" class="max-w-md ${LEAD}">See the difference for yourself.</p>
    </div>
    <div data-slot="items" class="mt-12 grid gap-3 sm:flex sm:h-[26rem] lg:h-[36rem]">${[
      ['Before', 'drape', 'The room before the work'],
      ['After', 'window', 'The room after the work'],
    ].map(([name, pic, alt]) => `
      <figure data-slot="item" class="relative aspect-[4/3] overflow-hidden rounded-2xl basis-0 grow transition-[flex-grow] duration-500 last:grow-[1.9] sm:aspect-auto sm:hover:grow-[1.9]">
        ${picture(pic, alt, 'size-full object-cover')}
        <figcaption data-slot="title" class="absolute bottom-4 left-4 rounded-lg bg-background px-4 py-2 font-medium text-foreground">${name}</figcaption>
      </figure>`).join('')}
    </div>
  </div>
</section>`,
  },
]
