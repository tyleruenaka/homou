import { CalendarCheck, ClipboardList, CodeXml, Columns3, Heading, Image, MapPin, Minus, MousePointerClick, Share2, SquarePlay, Star, Type, type LucideIcon } from 'lucide-react'
import { BUTTON, H2, LEAD, picture } from '@shared/site-kit/sections/pieces'

const STAR = '<svg data-icon="star" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="mt-6 size-8 text-primary"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/></svg>'
const CARD = '<div data-slot="item" class="rounded-2xl bg-muted p-6"><h3 data-slot="title" class="text-xl font-semibold tracking-tight">A short title</h3><p data-slot="text" class="mt-2 text-muted-foreground">Say something about it in a sentence or two.</p></div>'
export type Part = { key: string; name: string; icon: LucideIcon; html: string; wide?: boolean; asks?: boolean }
export const PARTS: Part[] = [
  { key: 'title', name: 'Title', icon: Heading, html: `<h2 class="mt-6 ${H2}">A new title</h2>` },
  { key: 'text', name: 'Text', icon: Type, html: `<p class="mt-4 ${LEAD}">Click here and write your own text.</p>` },
  { key: 'button', name: 'Button', icon: MousePointerClick, html: `<a href="/contact" class="${BUTTON} mt-6">Get in touch</a>` },
  { key: 'picture', name: 'Picture', icon: Image, html: picture('hills', '', 'mt-6 aspect-[4/3] w-full rounded-2xl object-cover').replace('data-slot="image" ', '') },
  { key: 'icon', name: 'Icon', icon: Star, asks: true, html: STAR },
  { key: 'columns', name: 'Cards', icon: Columns3, wide: true, html: `<div data-slot="items" class="mt-8 grid gap-6 md:grid-cols-3">${CARD.repeat(3)}</div>` },
  { key: 'video', name: 'Video', icon: SquarePlay, wide: true, asks: true, html: '<div data-homou="video" data-url="" class="mt-6"></div>' },
  { key: 'map', name: 'Map', icon: MapPin, wide: true, asks: true, html: '<div data-homou="map" data-address="" class="mt-6"></div>' },
  { key: 'form', name: 'Form', icon: ClipboardList, wide: true, asks: true, html: '<div data-homou="form" data-id="" class="mt-6"></div>' },
  { key: 'booking', name: 'Booking', icon: CalendarCheck, wide: true, asks: true, html: '<div data-homou="booking" data-id="" class="mt-6"></div>' },
  { key: 'line', name: 'Line', icon: Minus, html: '<hr class="my-8 border-border">' },
  { key: 'social', name: 'Social links', icon: Share2, asks: true, html: '' },
  { key: 'code', name: 'Own code', icon: CodeXml, asks: true, html: '<div data-own class="mt-6"></div>' },
]
export const inSection = (html: string) => `<section data-section="content-own" data-look="plain" class="section-space">\n  <div class="wrap">\n    ${html.replace(/class="(mt|my)-\d+ ?/, 'class="')}\n  </div>\n</section>`
