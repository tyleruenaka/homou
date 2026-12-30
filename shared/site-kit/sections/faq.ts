import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, LINK, picture } from './pieces.ts'

const QUESTIONS = [
  ['Do I have to be at home?', 'That depends on the job. We agree on it with you before we come.'],
  ['How soon can you come?', 'Tell us when you need us, and we tell you what is possible. If it cannot wait, call instead of writing.'],
  ['What does it cost?', 'It depends on the work. Tell us what it is about, and you hear the price before we start.'],
  ['What if I am not happy with something?', 'Tell us. We want to know, and we look for a way to put it right.'],
  ['Can I change the day?', 'Let us know as early as you can, and we look for another one together.'],
  ['What should I prepare?', 'Not much. Tell us about parking, pets and anything that is in the way.'],
]

export const faq: SectionInfo[] = [
  {
    key: 'faq-side', group: 'faq', name: 'Title beside the questions', html: `<section data-section="faq-side" data-look="plain" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:sticky lg:top-28 lg:col-span-4 lg:self-start">
      <h2 data-slot="title" class="${H2}">Questions we hear a lot</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">Yours is not here? Ask us.</p>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Ask your question</a>
    </div>
    <div data-slot="items" class="border-b border-border lg:col-span-7 lg:col-start-6">${QUESTIONS.map(([title, text], i) => `
      <details data-slot="item" name="faq"${i ? '' : ' open'} class="group border-t border-border">
        <summary class="flex items-start justify-between gap-6 py-6">
          <h3 data-slot="title" class="text-xl font-semibold tracking-tight">${title}</h3>
          <svg data-icon="plus" class="mt-1 size-5 shrink-0 transition-transform duration-300 group-open:rotate-45"></svg>
        </summary>
        <p data-slot="text" class="max-w-xl pb-7 text-lg text-muted-foreground">${text}</p>
      </details>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'faq-boxes', group: 'faq', name: 'Boxes in two columns', html: `<section data-section="faq-boxes" data-look="soft" class="section-space">
  <div class="wrap">
    <div class="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
      <h2 data-slot="title" class="${H2} max-w-xl">Before you ask</h2>
      <a data-slot="button" href="/contact" class="${LINK} shrink-0 self-start md:self-auto">Something else? Write to us</a>
    </div>
    <div data-slot="items" class="mt-12 grid items-start gap-4 lg:grid-cols-2">${QUESTIONS.map(([title, text], i) => `
      <details data-slot="item" name="faq-boxes"${i ? '' : ' open'} class="group rounded-2xl border border-border bg-card">
        <summary class="flex items-center justify-between gap-6 p-6 lg:px-7">
          <h3 data-slot="title" class="text-lg font-semibold">${title}</h3>
          <span class="grid size-8 shrink-0 place-items-center rounded-full bg-muted transition-colors group-open:bg-primary group-open:text-primary-foreground"><svg data-icon="chevron-down" class="size-4 transition-transform duration-300 group-open:rotate-180"></svg></span>
        </summary>
        <p data-slot="text" class="px-6 pb-7 text-muted-foreground lg:px-7">${text}</p>
      </details>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'faq-large', group: 'faq', name: 'Large questions', html: `<section data-section="faq-large" data-look="dark" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${LEAD} font-sans">Short answers to good questions</h2>
    <div data-slot="items" class="mt-8 border-b border-border">${QUESTIONS.slice(0, 5).map(([title, text], i) => `
      <details data-slot="item" name="faq-large"${i ? '' : ' open'} class="group border-t border-border">
        <summary class="flex items-baseline justify-between gap-6 py-6 lg:py-8">
          <h3 data-slot="title" class="text-2xl leading-tight font-semibold tracking-tight opacity-65 transition-opacity group-open:opacity-100 group-hover:opacity-100 sm:text-3xl lg:text-5xl">${title}</h3>
          <svg data-icon="arrow-down" class="size-6 shrink-0 transition-transform duration-300 group-open:rotate-180 lg:size-8"></svg>
        </summary>
        <p data-slot="text" class="max-w-2xl pb-9 ${LEAD} lg:ml-auto lg:pr-16 lg:pb-12 lg:text-xl">${text}</p>
      </details>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'faq-chat', group: 'faq', name: 'Like a conversation', html: `<section data-section="faq-chat" data-look="plain" class="section-space">
  <div class="wrap grid gap-12 md:grid-cols-12 md:gap-8">
    <div class="md:col-span-5">
      <h2 data-slot="title" class="${H2}">Just ask. Others did too.</h2>
      <p data-slot="text" class="mt-5 max-w-sm ${LEAD}">Tap a question to read our answer, or start a conversation of your own.</p>
      <a data-slot="button" href="#chat" class="${BUTTON} mt-8">Chat with us</a>
      ${picture('plant', 'A plant in a pot', 'mt-12 hidden aspect-[4/3] w-3/4 rounded-2xl object-cover md:block')}
    </div>
    <div data-slot="items" class="space-y-4 rounded-3xl bg-muted p-4 sm:p-8 md:col-span-7 lg:col-span-6 lg:col-start-7">${QUESTIONS.slice(0, 5).map(([title, text], i) => `
      <details data-slot="item" name="faq-chat"${i ? '' : ' open'} class="group">
        <summary class="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-none border border-border bg-background px-5 py-3 transition-colors group-open:border-primary group-open:bg-primary group-open:text-primary-foreground hover:border-primary">
          <h3 data-slot="title" class="font-sans font-medium tracking-normal text-wrap">${title}</h3>
        </summary>
        <p data-slot="text" class="mt-3 mb-6 w-fit max-w-[90%] rounded-2xl rounded-bl-none bg-background px-5 py-4">${text}</p>
      </details>`).join('')}
    </div>
  </div>
</section>`,
  },
]
