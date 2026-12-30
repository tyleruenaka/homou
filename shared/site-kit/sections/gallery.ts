import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, LINK, picture } from './pieces.ts'

export const gallery: SectionInfo[] = [
  {
    key: 'gallery-mosaic', group: 'gallery', name: 'Mosaic', html: `<section data-section="gallery-mosaic" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
      <h2 data-slot="title" class="${H2} max-w-xl">Rooms and gardens we are proud of</h2>
      <a data-slot="button" href="/contact" class="${LINK} shrink-0 self-start md:self-auto">Yours could be next</a>
    </div>
    <div data-slot="items" class="mt-12 grid auto-rows-[10rem] grid-flow-dense grid-cols-2 gap-3 sm:auto-rows-[13rem] md:grid-cols-4 lg:auto-rows-[17rem] lg:gap-4">${[
      ['house', 'A house with a garden'], ['chair', 'An armchair and a lamp'], ['stairs', 'Bright stairs'], ['mirror', 'A shelf under a mirror'], ['leaves', 'Leaves in many shades'], ['kitchen', 'A tidy kitchen'],
    ].map(([pic, alt]) => `
      <figure data-slot="item" class="group overflow-hidden rounded-2xl bg-muted nth-[6n+1]:col-span-2 nth-[6n+1]:row-span-2 nth-[6n+3]:row-span-2 md:nth-[6n]:col-span-3 last:nth-[6n+5]:col-span-full last:nth-[6n+2]:col-span-2 md:last:nth-[6n+2]:row-span-2 md:last:nth-[6n+1]:col-span-full">
        ${picture(pic, alt, 'size-full object-cover transition-transform duration-700 group-hover:scale-105')}
      </figure>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'gallery-strip', group: 'gallery', name: 'Strip to swipe', html: `<section data-section="gallery-strip" data-look="dark" class="section-space">
  <div class="wrap grid gap-5 md:grid-cols-2 md:items-end md:gap-16">
    <h2 data-slot="title" class="${H2}">A walk through our last jobs</h2>
    <p data-slot="text" class="max-w-md ${LEAD}">Swipe through, and tell us which one you like.</p>
  </div>
  <div data-slot="items" tabindex="0" role="group" aria-label="Pictures of our work" class="mt-12 flex snap-x scroll-px-[max(clamp(1.25rem,4vw,2.5rem),calc(50vw-37.5rem))] gap-4 overflow-x-auto px-[max(clamp(1.25rem,4vw,2.5rem),calc(50vw-37.5rem))] pb-6 [scrollbar-color:var(--site-border)_transparent] [scrollbar-width:thin] lg:gap-6">${[
    ['door', 'A new coat for the front door', 'A front door between two small trees'], ['kitchen', 'Tiles and lamps in a kitchen', 'A tidy kitchen'], ['roof', 'Gutters and roof edge', 'A roof with a chimney'], ['storefront', 'A shop front, repainted', 'A shop front with a striped awning'], ['frames', 'Everything hung straight', 'Pictures on a wall'],
  ].map(([pic, title, alt]) => `
    <figure data-slot="item" class="w-[78vw] shrink-0 snap-start sm:w-96 lg:even:w-[36rem]">
      ${picture(pic, alt, 'h-[24rem] w-full rounded-2xl object-cover lg:h-[32rem]')}
      <figcaption data-slot="title" class="mt-4 text-muted-foreground">${title}</figcaption>
    </figure>`).join('')}
  </div>
</section>`,
  },
  {
    key: 'gallery-projects', group: 'gallery', name: 'Projects with captions', html: `<section data-section="gallery-projects" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-x-8 gap-y-14 md:grid-cols-2 md:gap-y-20 lg:gap-x-16">
      <div class="self-end md:pb-8">
        <h2 data-slot="title" class="${H2}">Some jobs we like to look back on</h2>
        <p data-slot="text" class="mt-5 max-w-md ${LEAD}">Small or big, each one had something that made it special.</p>
      </div>
      <div data-slot="items" class="contents">${[
      ['Name of the first job', 'Say in one line what you did there.', 'kitchen', 'A tidy kitchen'],
      ['Name of the second job', 'Say in one line what you did there.', 'garden', 'A garden with a path and a white fence'],
      ['Name of the third job', 'Say in one line what you did there.', 'stairs', 'Bright stairs'],
    ].map(([title, text, pic, alt]) => `
      <article data-slot="item" class="group">
        <div class="overflow-hidden rounded-2xl">
          ${picture(pic, alt, 'aspect-[4/3] w-full object-cover transition-transform duration-700 group-hover:scale-105')}
        </div>
        <h3 data-slot="title" class="mt-5 text-2xl font-semibold tracking-tight">${title}</h3>
        <p data-slot="text" class="mt-2 max-w-md text-muted-foreground">${text}</p>
      </article>`).join('')}
      </div>
    </div>
  </div>
</section>`,
  },
  {
    key: 'gallery-columns', group: 'gallery', name: 'Loose columns', html: `<section data-section="gallery-columns" data-look="soft" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-2xl">Pictures from the week</h2>
    <p data-slot="text" class="mt-5 max-w-lg ${LEAD}">They say it better than we can.</p>
    <div data-slot="items" class="mt-12 columns-2 gap-3 md:columns-3 lg:gap-5">${[
      ['plant', 'A plant in a pot'], ['table', 'A table set for guests'], ['door', 'A front door between two small trees'], ['still', 'A bottle and a bowl of fruit'], ['coffee', 'A cup of coffee and a notebook'], ['frames', 'Pictures on a wall'], ['arch', 'An arch with a view'], ['street', 'A street with narrow houses'], ['leaves', 'Leaves in many shades'],
    ].map(([pic, alt]) => `
      <figure data-slot="item" class="group mb-3 break-inside-avoid lg:mb-5">
        ${picture(pic, alt, 'aspect-[4/5] w-full rounded-xl object-cover group-nth-[3n]:aspect-[3/4] group-nth-[3n+2]:aspect-[4/3]')}
      </figure>`).join('')}
    </div>
  </div>
</section>`,
  },
  {
    key: 'gallery-edge', group: 'gallery', name: 'Edge to edge', html: `<section data-section="gallery-edge" data-look="brand">
  <div class="grid lg:grid-cols-2">
    <div class="flex flex-col items-start justify-center py-16 pr-[clamp(1.25rem,4vw,2.5rem)] pl-[max(clamp(1.25rem,4vw,2.5rem),calc(50vw-37.5rem))] lg:py-24 lg:pr-20">
      <h2 data-slot="title" class="${H2}">Good work is quiet. The pictures talk.</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">What would yours look like? Tell us about it.</p>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Tell us about your home</a>
    </div>
    <div data-slot="items" class="grid grid-cols-2">${[
      ['roof', 'A roof with a chimney'], ['window', 'Light falling through a clean window'], ['chair', 'An armchair and a lamp'], ['leaves', 'Leaves in many shades'],
    ].map(([pic, alt]) => `
      <div data-slot="item" class="overflow-hidden last:odd:col-span-2">
        ${picture(pic, alt, 'aspect-square size-full object-cover')}
      </div>`).join('')}
    </div>
  </div>
</section>`,
  },
]
