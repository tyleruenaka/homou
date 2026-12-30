import { eachIcon } from '@shared/site-kit/markup'

const DRAWN = /\s(?:viewBox="0 0 24 24"|fill="none"|stroke="currentColor"|stroke-width="2"|stroke-linecap="round"|stroke-linejoin="round"|aria-hidden="true")(?=\s|$)/g
export const tight = (html: string) => eachIcon(html, attrs => `<svg${attrs.replace(DRAWN, '')}></svg>`)
