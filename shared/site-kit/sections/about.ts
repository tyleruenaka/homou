import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, LINK, picture } from './pieces.ts'

export const about: SectionInfo[] = [
  {
    key: 'about-story', group: 'about', name: 'Our story with two pictures', html: `<section data-section="about-story" data-look="plain" class="section-space">
  <div class="wrap grid items-center gap-12 md:grid-cols-12 md:gap-8">
    <div class="md:col-span-6 lg:col-span-5">
      <div class="relative pr-[18%] pb-[22%]">
        ${picture('door', 'A front door between two small trees', 'aspect-[4/5] w-full rounded-2xl object-cover')}
        <img data-stand-in src="/_homou/pic/tools.svg" alt="Tools laid out in a row" loading="lazy" class="absolute right-0 bottom-0 aspect-square w-[52%] rounded-2xl border-8 border-background object-cover">
      </div>
    </div>
    <div class="md:col-span-6 lg:col-span-6 lg:col-start-7">
      <h2 data-slot="title" class="${H2}">Who comes to your door</h2>
      <div data-slot="text" class="mt-6 space-y-4 ${LEAD}">
        <p>It is a good question, and you should ask it. Letting somebody into your home takes trust, and trust starts with knowing each other.</p>
        <p>So ask us anything: how we work, what it costs, and what we would do in your place. We would rather answer one question too many.</p>
      </div>
      <a data-slot="button" href="/about" class="${LINK} mt-8 inline-block">Get to know us</a>
    </div>
  </div>
</section>`,
  },
  {
    key: 'about-statement', group: 'about', name: 'One strong statement', html: `<section data-section="about-statement" data-look="soft" class="section-space-lg">
  <div class="wrap">
    <h2 data-slot="title" class="max-w-5xl text-3xl leading-[1.15] font-semibold tracking-tight sm:text-5xl lg:text-6xl lg:leading-[1.08]">A home should give you rest. So we do the part that doesn't.</h2>
    <div class="mt-12 grid gap-6 border-t border-border pt-8 md:mt-20 md:grid-cols-12 md:gap-8">
      <p data-slot="eyebrow" class="font-medium md:col-span-4">How we think about work</p>
      <div class="md:col-span-7 md:col-start-6">
        <p data-slot="text" class="${LEAD} lg:text-xl">Nobody dreams about spending Saturday under the sink. We are the people you call instead, for cleaning, repairs, painting and the garden.</p>
        <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Tell us what you need</a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'about-wide', group: 'about', name: 'Wide picture with a panel', html: `<section data-section="about-wide" data-look="plain">
  ${picture('street', 'A street with narrow houses', 'aspect-[4/3] w-full object-cover sm:aspect-[16/8] lg:aspect-auto lg:h-[36rem]')}
  <div class="wrap relative -mt-16 pb-[calc(clamp(3.5rem,8vw,6.5rem)*var(--site-space))] sm:-mt-24 lg:-mt-36">
    <div class="grid gap-6 rounded-2xl bg-primary p-7 text-primary-foreground sm:p-10 md:grid-cols-12 md:gap-8 lg:p-14">
      <h2 data-slot="title" class="text-3xl leading-[1.12] font-semibold tracking-tight md:col-span-5 lg:text-4xl">We would like to see you again</h2>
      <div class="md:col-span-6 md:col-start-7">
        <p data-slot="text" class="text-lg">That is why we do not leave a job half done. We want to be glad when we meet you again, at the bakery, at the school gate or at the next summer party.</p>
        <a data-slot="button" href="/about" class="mt-6 inline-block font-medium underline decoration-2 underline-offset-6 transition-opacity hover:opacity-75">More about us</a>
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'about-facts', group: 'about', name: 'Good to know', html: `<section data-section="about-facts" data-look="plain" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="flex flex-col gap-10 sm:grid sm:grid-cols-2 sm:items-end lg:col-span-4 lg:flex lg:items-start">
      <div>
        <h2 data-slot="title" class="${H2}">Good to know before you call</h2>
        <p data-slot="text" class="mt-5 ${LEAD}">The questions that come up in every first talk.</p>
      </div>
      ${picture('chair', 'An armchair and a lamp', 'aspect-[4/3] w-full rounded-2xl object-cover')}
    </div>
    <dl data-slot="items" class="grid content-start gap-x-8 sm:grid-cols-2 lg:col-span-7 lg:col-start-6">${[
      ['Where we work', 'Ask us about your street. We tell you honestly if it is too far.'],
      ['When we come', 'On a day that we agree on together.'],
      ['Who comes', 'Ask us, and you know the name before the bell rings.'],
      ['What it costs', 'It depends on the job. You hear the price before we start.'],
      ['What you prepare', 'Not much. Tell us about parking, pets and anything that is in the way.'],
      ['If something is not right', 'Tell us. We want to know, and we look for a way to put it right.'],
    ].map(([title, text]) => `
      <div data-slot="item" class="border-t border-border py-6 lg:py-8">
        <dt data-slot="title" class="font-medium text-muted-foreground">${title}</dt>
        <dd data-slot="text" class="mt-2 text-lg lg:text-xl">${text}</dd>
      </div>`).join('')}
    </dl>
  </div>
</section>`,
  },
  {
    key: 'about-letter', group: 'about', name: 'A letter from the owner', html: `<section data-section="about-letter" data-look="soft" class="section-space">
  <div class="wrap grid gap-8 md:grid-cols-12">
    <div class="md:col-span-4 lg:col-span-3">
      ${picture('coffee', 'A cup of coffee and a notebook', 'aspect-square w-32 rounded-2xl object-cover md:aspect-[4/5] md:w-full')}
      <p data-slot="name" class="mt-5 text-lg font-semibold">Your name</p>
      <p data-slot="role" class="text-muted-foreground">What you do</p>
    </div>
    <div class="rounded-2xl border border-border bg-card p-7 sm:p-10 md:col-span-8 lg:col-start-5 lg:p-16">
      <h2 data-slot="title" class="font-heading text-3xl leading-[1.15] font-semibold tracking-tight lg:text-4xl">Hello, and thank you for stopping by.</h2>
      <div data-slot="text" class="mt-6 space-y-4 text-lg lg:text-xl lg:leading-relaxed">
        <p>Letting somebody into your home is a matter of trust. I know that, because I am careful about it myself.</p>
        <p>So ask me anything before we start: who is coming, when, and what it costs. And if something is not right, tell me.</p>
        <p>I look forward to meeting you.</p>
      </div>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-9">Write to me</a>
    </div>
  </div>
</section>`,
  },
]
