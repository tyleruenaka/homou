import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, LINK, picture } from './pieces.ts'

export const content: SectionInfo[] = [
  {
    key: 'content-text', group: 'content', name: 'Text', html: `<section data-section="content-text" data-look="plain" class="section-space">
  <article class="wrap-narrow text-lg leading-relaxed [&_a]:underline [&_a]:decoration-primary [&_a]:decoration-2 [&_a]:underline-offset-4 [&_li]:mt-2 [&_ol]:mt-5 [&_ol]:list-decimal [&_ol]:pl-6 [&_strong]:font-semibold [&_ul]:mt-5 [&_ul]:list-disc [&_ul]:pl-6">
    <h2 data-slot="title" class="${H2}">How to get a house ready for winter</h2>
    <div data-slot="text" class="mt-8 space-y-5 text-xl leading-relaxed">
      <p>The first cold night always comes earlier than you think. One free afternoon in October saves you a phone call in January, and most of it you can do without any tools.</p>
    </div>
    <div data-slot="items">${[
      ['Start outside', ['Clear the gutters once the leaves are down. Water that cannot run off finds its way into the wall instead.', 'Turn off the garden tap from the inside, then open it outside and let the last drops out.']],
      ['Then go from room to room', ['Hold a hand to the window frames. If you feel air, the seal is worn. Let the air out of the radiators before you need them, and test the smoke alarms while you are up there.']],
      ['Leave the rest to somebody else', ['If you find something you would rather not do yourself, <a href="/contact">tell us about it</a>.']],
    ].map(([title, text]) => `
      <div data-slot="item" class="mt-12">
        <h3 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h3>
        <div data-slot="text" class="mt-4 space-y-5">${(text as string[]).map(p => `
          <p>${p}</p>`).join('')}
        </div>
      </div>`).join('')}
    </div>
  </article>
</section>`,
  },
  {
    key: 'content-picture', group: 'content', name: 'Text beside a picture', html: `<section data-section="content-picture" data-look="soft">
  <div class="grid md:grid-cols-2">
    <div class="flex flex-col items-start justify-center py-14 pr-[clamp(1.25rem,4vw,2.5rem)] pl-[max(clamp(1.25rem,4vw,2.5rem),calc(50vw-37.5rem))] md:py-20 lg:py-32 lg:pr-20">
      <h2 data-slot="title" class="${H2}">You keep the key. We keep the promise.</h2>
      <p data-slot="text" class="mt-6 max-w-lg ${LEAD}">Going away for a week or a season? We look in on your home, water what needs water and send you a photo so you can forget about it again.</p>
      <ul data-slot="items" class="mt-8 w-full max-w-lg">${['Post taken in, plants watered', 'A walk through every room', 'A call right away if something is wrong'].map(text => `
        <li data-slot="item" class="flex gap-4 border-t border-border py-4"><svg data-icon="check" class="mt-1 size-5 shrink-0 text-primary"></svg><span data-slot="title">${text}</span></li>`).join('')}
      </ul>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Ask about home visits</a>
    </div>
    <div class="relative order-first aspect-[4/3] md:order-none md:aspect-auto">
      ${picture('window', 'Light falling through a clean window', 'absolute inset-0 size-full object-cover')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'content-columns', group: 'content', name: 'Text in columns', html: `<section data-section="content-columns" data-look="plain" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-3xl">A few things we have learned about homes</h2>
    <div data-slot="items" class="mt-12 grid gap-x-8 gap-y-10 md:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] lg:mt-16 lg:gap-x-12">${[
      ['Small things first', 'A dripping tap is quick to fix. The stain it leaves behind is not. Most big repairs we see started as something small that somebody meant to take care of.'],
      ['Good tools, less noise', 'We buy tools once and look after them. They work faster, they are quieter, and your neighbors will thank you for it.'],
      ['Leave it better', 'We sweep, we wipe, we put the chair back. A job is only done when you cannot tell that we were there, apart from the result.'],
    ].map(([title, text]) => `
      <div data-slot="item" class="border-t-2 border-foreground pt-6">
        <h3 data-slot="title" class="text-2xl font-semibold tracking-tight">${title}</h3>
        <p data-slot="text" class="mt-4 text-muted-foreground">${text}</p>
      </div>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'content-video', group: 'content', name: 'Video', html: `<section data-section="content-video" data-look="dark" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 md:grid-cols-2 md:items-end md:gap-16">
      <h2 data-slot="title" class="${H2}">See a day with us</h2>
      <p data-slot="text" class="max-w-md ${LEAD}">Press play and come along.</p>
    </div>
    <div data-homou="video" data-url="" class="mt-12 aspect-video w-full overflow-hidden rounded-2xl bg-muted"></div>
  </div>
</section>`,
  },
  {
    key: 'content-map', group: 'content', name: 'Map with hours', html: `<section data-section="content-map" data-look="plain" class="section-space">
  <div class="wrap grid gap-10 md:grid-cols-12 md:gap-8">
    <div class="md:col-span-5 lg:py-4">
      <h2 data-slot="title" class="${H2}">Come by and say hello</h2>
      <address class="mt-6 space-y-1 text-lg not-italic">
        <p><span data-fact="address">12 Example Street, Northside</span></p>
        <p><a data-fact="phone" href="tel:+14155550123" class="${LINK}">(415) 555-0123</a></p>
      </address>
      <dl data-slot="items" class="mt-10 max-w-md border-b border-border">${[
        ['Monday to Friday', 'Your hours'], ['Saturday', 'Your hours'], ['Sunday', 'Your hours'],
      ].map(([title, note]) => `
        <div data-slot="item" class="flex justify-between gap-6 border-t border-border py-4">
          <dt data-slot="title">${title}</dt>
          <dd data-slot="note" class="text-right font-medium tabular-nums">${note}</dd>
        </div>`).join('')}
      </dl>
      <p data-slot="text" class="mt-6 max-w-md text-muted-foreground">Call before you come, so that somebody is here for you.</p>
    </div>
    <div data-homou="map" data-address="" class="relative aspect-square w-full overflow-hidden rounded-2xl bg-muted *:absolute *:inset-0 *:size-full sm:aspect-video md:col-span-7 md:aspect-auto md:min-h-[34rem]"></div>
  </div>
</section>`,
  },
  {
    key: 'content-bar', group: 'content', name: 'News in one line', html: `<section data-section="content-bar" data-look="brand" class="py-3">
  <div class="wrap flex flex-wrap items-baseline gap-x-6 gap-y-1 sm:justify-between">
    <p data-slot="text">Planning something for spring? Tell us early, and we find a day.</p>
    <a data-slot="button" href="/contact" class="shrink-0 font-medium underline underline-offset-4 transition-opacity hover:opacity-75">Ask for a day</a>
  </div>
</section>`,
  },
]
