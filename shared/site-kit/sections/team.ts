import type { SectionInfo } from '../../sites.ts'
import { BUTTON, H2, LEAD, picture } from './pieces.ts'

const PORTRAIT = 'A picture to replace with a portrait'

export const team: SectionInfo[] = [
  {
    key: 'team-portraits', group: 'team', name: 'Tall portraits', html: `<section data-section="team-portraits" data-look="plain" class="section-space">
  <div class="wrap">
    <div class="grid gap-5 lg:grid-cols-12 lg:items-end lg:gap-8">
      <h2 data-slot="title" class="${H2} lg:col-span-6">The faces at your door</h2>
      <p data-slot="text" class="${LEAD} lg:col-span-5 lg:col-start-8">We look forward to meeting you, too.</p>
    </div>
    <ul data-slot="items" class="mt-12 grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-4 lg:mt-16 lg:gap-x-6">${[
      'coffee', 'tools', 'mirror', 'plant',
    ].map(pic => `
      <li data-slot="item" class="md:even:pt-14">
        ${picture(pic, PORTRAIT, 'aspect-[3/4] w-full rounded-2xl object-cover')}
        <h3 data-slot="name" class="mt-4 text-xl font-semibold tracking-tight">Name</h3>
        <p data-slot="role" class="text-muted-foreground">What they do</p>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
  {
    key: 'team-list', group: 'team', name: 'List of people', html: `<section data-section="team-list" data-look="soft" class="section-space">
  <div class="wrap grid gap-12 lg:grid-cols-12 lg:gap-8">
    <div class="lg:sticky lg:top-28 lg:col-span-4 lg:self-start">
      <h2 data-slot="title" class="${H2}">Who does what</h2>
      <p data-slot="text" class="mt-5 max-w-md ${LEAD}">Ask for the person you need, or let us send the right one.</p>
      <a data-slot="button" href="/contact" class="${BUTTON} mt-8">Get in touch</a>
    </div>
    <ul data-slot="items" class="border-b border-border lg:col-span-7 lg:col-start-6">${[
      'coffee', 'tools', 'mirror', 'plant',
    ].map(pic => `
      <li data-slot="item" class="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-5 border-t border-border py-6 sm:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1.5fr)] sm:items-center sm:gap-x-8">
        ${picture(pic, PORTRAIT, 'aspect-square w-full rounded-xl object-cover')}
        <div class="self-center">
          <h3 data-slot="name" class="text-2xl font-semibold tracking-tight">Name</h3>
          <p data-slot="role" class="text-muted-foreground">What they do</p>
        </div>
        <p data-slot="text" class="col-span-2 mt-4 sm:col-span-1 sm:mt-0">What they are good at, and what people like about them.</p>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
  {
    key: 'team-lead', group: 'team', name: 'One first, then the others', html: `<section data-section="team-lead" data-look="plain" class="section-space">
  <div class="wrap">
    <h2 data-slot="title" class="${H2} max-w-2xl">The people you will meet</h2>
    <ul data-slot="items" class="mt-12 grid grid-cols-2 gap-x-4 gap-y-10 lg:grid-cols-4 lg:gap-x-6">${[
      'coffee', 'tools', 'mirror', 'plant', 'desk',
    ].map(pic => `
      <li data-slot="item" class="group first:col-span-2 first:row-span-2 sm:max-lg:first:grid sm:max-lg:first:grid-cols-2 sm:max-lg:first:items-center sm:max-lg:first:gap-8">
        ${picture(pic, PORTRAIT, 'aspect-square w-full rounded-2xl object-cover')}
        <div class="mt-4 group-first:mt-6 sm:max-lg:group-first:mt-0">
          <h3 data-slot="name" class="text-lg font-semibold tracking-tight group-first:text-3xl">Name</h3>
          <p data-slot="role" class="text-muted-foreground group-first:text-lg">What they do</p>
          <p data-slot="text" class="mt-2 group-first:mt-4 group-first:max-w-md group-first:text-lg">What they are good at, and what people like about them.</p>
        </div>
      </li>`).join('')}
    </ul>
  </div>
</section>`,
  },
]
