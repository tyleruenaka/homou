export const H2 = 'text-3xl leading-[1.12] font-semibold tracking-tight sm:text-4xl lg:text-5xl'
export const LEAD = 'text-lg text-muted-foreground'
export const BUTTON = 'inline-flex items-center justify-center rounded-lg bg-primary px-6 py-3.5 text-center font-medium text-primary-foreground transition-opacity hover:opacity-85'
export const BUTTON2 = 'inline-flex items-center justify-center rounded-lg border border-border px-6 py-3.5 text-center font-medium transition-colors hover:bg-muted'
export const LINK = 'font-medium underline decoration-primary decoration-2 underline-offset-6 transition-opacity hover:opacity-70'
export const picture = (name: string, alt: string, classes: string) => `<img data-slot="image" data-stand-in src="/_homou/pic/${name}.svg" alt="${alt}" loading="lazy" class="${classes}">`
export const icon = (name: string, classes: string) => `<svg data-slot="icon" data-icon="${name}" class="${classes}"></svg>`
