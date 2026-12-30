import type { Component } from 'grapesjs'

export type Device = 'computer' | 'phone'
export type Embed = 'form' | 'booking' | 'menu' | 'map' | 'video' | 'privacy' | 'terms'
export type Kind = 'section' | 'header' | 'footer' | 'title' | 'text' | 'button' | 'link' | 'image' | 'icon' | 'item' | 'list' | 'box' | 'line' | 'code' | 'social' | Embed
export const NAMES: Record<Kind, string> = { section: 'Section', header: 'Header', footer: 'Footer', title: 'Title', text: 'Text', button: 'Button', link: 'Link', image: 'Picture', icon: 'Icon', item: 'Item', list: 'List', box: 'Box', line: 'Line', code: 'Own code', social: 'Social links', form: 'Form', booking: 'Booking calendar', menu: 'Menu', map: 'Map', video: 'Video', privacy: 'Privacy policy', terms: 'Terms' }
const EMBEDS: readonly Kind[] = ['form', 'booking', 'menu', 'map', 'video', 'privacy', 'terms']
export const isEmbed = (kind: Kind | null): kind is Embed => !!kind && EMBEDS.includes(kind)
export const isPart = (kind: Kind | null) => kind === 'section' || kind === 'header' || kind === 'footer'
export const isWords = (kind: Kind | null) => kind === 'title' || kind === 'text' || kind === 'button' || kind === 'link'

export type { Component }
export const kindOf = (c: Component | null | undefined): Kind | null => c?.get('kind') ?? null
export const classesOf = (c: Component) => c.getClasses().join(' ')

export type Box = { left: number; top: number; width: number; height: number }
export type Place = { at: number; y: number }
export const isLogo = (c: Component) => c.get('tagName') === 'a' && c.getAttributes()['data-slot'] === 'image'
