import { BookOpen, ChevronRight } from 'lucide-react'
import { LOOKS } from '@shared/sites'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { CSS_NAMES, OWN_CLASSES } from './complete'
import type { Language } from './editor'

type Snippet = [name: string, text: string, code: string]
type Chapter = { title: string; text: string; snippets: Snippet[] }
const embed = (kind: string, attr = '') => `<div data-homou="${kind}"${attr && ` ${attr}="|"`}></div>`
const HTML: Chapter[] = [
  { title: 'Sections', text: 'A page is a list of sections. The design view can move, copy and restyle each of them.', snippets: [
    ['Section', 'full width, with the page width inside', '<section data-section="text" data-look="plain" class="section-space">\n  <div class="wrap">\n    <h2 class="text-3xl font-semibold tracking-tight sm:text-4xl">|</h2>\n    <p class="mt-4 max-w-2xl text-lg text-muted-foreground"></p>\n  </div>\n</section>'],
    ['Three columns', 'under each other on a phone', '<div class="mt-10 grid gap-8 md:grid-cols-3">\n  <div>|</div>\n  <div></div>\n  <div></div>\n</div>'],
    ['Button', 'in the color of your theme', '<a href="|" class="inline-flex items-center justify-center rounded-lg bg-primary px-6 py-3.5 font-medium text-primary-foreground transition-opacity hover:opacity-85"></a>'],
    ['Question', 'opens with a click, no script needed', '<details name="faq" class="border-b border-border py-5">\n  <summary class="font-medium">|</summary>\n  <p class="mt-3 text-muted-foreground"></p>\n</details>'],
  ] },
  { title: 'Looks', text: 'A look changes what the theme colors mean inside a section, so everything in it stays readable.', snippets: LOOKS.map(l => [l.label, { plain: 'the page itself', soft: 'a light tint', brand: 'your main color', dark: 'light text on dark' }[l.key], `data-look="${l.key}"`]) },
  { title: 'Embeds', text: 'Leave them empty. They are filled in when the page is made.', snippets: [
    ['Form', 'pick yours from the list', embed('form', 'data-id')], ['Booking calendar', 'pick yours from the list', embed('booking', 'data-id')], ['Menu', 'links to the pages in the menu', '<nav data-homou="menu" data-link-class="hover:text-primary"></nav>'], ['Video', 'from YouTube or Vimeo', embed('video', 'data-url')], ['Map', 'empty means your address', embed('map', 'data-address')], ['Privacy policy', 'always up to date', embed('privacy')], ['Terms', 'always up to date', embed('terms')],
  ] },
  { title: 'Facts', text: 'What you say about your business in the settings. Change it there and it changes on every page.', snippets: [
    ['Phone', 'a tap calls', '<a data-fact="phone" href="tel:">(415) 555-0123</a>'], ['Email', 'a click writes', '<a data-fact="email" href="mailto:">name@example.com</a>'], ['Address', '', '<span data-fact="address">Address</span>'], ['Name', 'of your business', '<span data-fact="name">Name</span>'], ['Year', 'for the footer', '<span data-fact="year">2026</span>'],
  ] },
  { title: 'Icons', text: 'Only write the name. The drawing is added when it saves.', snippets: [['Icon', 'any name from Lucide', '<svg data-icon="|" class="size-5"></svg>'], ['Logo of a network', 'facebook, instagram, x, youtube and more', '<svg data-icon="social:|" class="size-5"></svg>']] },
  { title: 'Links', text: 'A page is linked as /about, a place on the page as #its-id.', snippets: [['Open the chat', '', 'href="#chat"'], ['Open a form', 'in a window over the page', 'href="#form-|"']] },
  { title: 'Theme classes', text: 'All Tailwind classes work. These follow your colors and spacing.', snippets: [...OWN_CLASSES.map(([name, text]): Snippet => [name, text, name]), ...([['bg-background text-foreground', 'page'], ['bg-muted text-muted-foreground', 'quiet'], ['bg-card border border-border', 'card'], ['bg-primary text-primary-foreground', 'main color'], ['bg-accent text-accent-foreground', 'second color']] as const).map(([code, text]): Snippet => [code, text, code])] },
]
const CSS: Chapter[] = [{ title: 'Theme', text: 'These follow the look of your website. Add the file to a page with <link rel="stylesheet" href="/css/extra.css">.', snippets: CSS_NAMES.map(name => [name, '', `var(${name})`]) }]

export function Help({ language, open, onOpen, onInsert }: { language: Language; open: boolean; onOpen: (open: boolean) => void; onInsert: ((code: string) => void) | null }) {
  return (
    <Collapsible open={open} onOpenChange={onOpen} className="flex max-h-[60%] shrink-0 flex-col border-t">
      <CollapsibleTrigger className="group flex h-9 w-full shrink-0 items-center gap-1.5 px-3 text-left text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"><BookOpen className="size-3.5" />How a page is made<ChevronRight className="ml-auto size-3.5 transition-transform group-data-[state=open]:rotate-90" /></CollapsibleTrigger>
      <CollapsibleContent className="min-h-0 overflow-y-auto px-2 pb-3">
        {(language === 'css' ? CSS : HTML).map(c => (
          <Collapsible key={c.title} defaultOpen={language === 'css'}>
            <CollapsibleTrigger className="group flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50"><ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />{c.title}</CollapsibleTrigger>
            <CollapsibleContent className="pb-2 pl-5">
              <p className="px-1.5 py-1 text-xs text-pretty text-muted-foreground">{c.text}</p>
              {c.snippets.map(([name, text, code]) => <button key={name} type="button" disabled={!onInsert} title={onInsert ? `Put this in where you were typing:\n${code.replace('|', '')}` : undefined} onMouseDown={e => e.preventDefault()} onClick={() => onInsert?.(code)} className="block w-full rounded-md px-1.5 py-1 text-left outline-none enabled:hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50"><span className="block text-xs wrap-anywhere">{name}</span>{text && <span className="block text-xs text-muted-foreground">{text}</span>}</button>)}
            </CollapsibleContent>
          </Collapsible>
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}
