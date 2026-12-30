import type { SiteColors, SiteTheme } from '../sites.ts'
import { inkOn } from '../widget.ts'

export type SiteFont = { key: string; name: string; kind: 'sans' | 'serif' | 'display' | 'mono' }
export const FONTS: readonly SiteFont[] = [
  { key: 'inter', name: 'Inter', kind: 'sans' }, { key: 'geist', name: 'Geist', kind: 'sans' }, { key: 'dm-sans', name: 'DM Sans', kind: 'sans' }, { key: 'manrope', name: 'Manrope', kind: 'sans' }, { key: 'plus-jakarta-sans', name: 'Plus Jakarta Sans', kind: 'sans' },
  { key: 'outfit', name: 'Outfit', kind: 'sans' }, { key: 'figtree', name: 'Figtree', kind: 'sans' }, { key: 'nunito-sans', name: 'Nunito Sans', kind: 'sans' }, { key: 'work-sans', name: 'Work Sans', kind: 'sans' }, { key: 'public-sans', name: 'Public Sans', kind: 'sans' },
  { key: 'space-grotesk', name: 'Space Grotesk', kind: 'display' }, { key: 'bricolage-grotesque', name: 'Bricolage Grotesque', kind: 'display' }, { key: 'sora', name: 'Sora', kind: 'display' }, { key: 'syne', name: 'Syne', kind: 'display' }, { key: 'unbounded', name: 'Unbounded', kind: 'display' }, { key: 'oswald', name: 'Oswald', kind: 'display' },
  { key: 'fraunces', name: 'Fraunces', kind: 'serif' }, { key: 'playfair-display', name: 'Playfair Display', kind: 'serif' }, { key: 'lora', name: 'Lora', kind: 'serif' }, { key: 'source-serif-4', name: 'Source Serif 4', kind: 'serif' }, { key: 'newsreader', name: 'Newsreader', kind: 'serif' }, { key: 'cormorant', name: 'Cormorant', kind: 'serif' }, { key: 'bitter', name: 'Bitter', kind: 'serif' },
  { key: 'jetbrains-mono', name: 'JetBrains Mono', kind: 'mono' },
]
export const FONT_PAIRS: readonly { key: string; name: string; heading: string; body: string }[] = [
  { key: 'clean', name: 'Clean', heading: 'inter', body: 'inter' }, { key: 'modern', name: 'Modern', heading: 'geist', body: 'geist' }, { key: 'friendly', name: 'Friendly', heading: 'outfit', body: 'figtree' }, { key: 'confident', name: 'Confident', heading: 'bricolage-grotesque', body: 'dm-sans' },
  { key: 'crisp', name: 'Crisp', heading: 'plus-jakarta-sans', body: 'plus-jakarta-sans' }, { key: 'technical', name: 'Technical', heading: 'space-grotesk', body: 'work-sans' }, { key: 'elegant', name: 'Elegant', heading: 'playfair-display', body: 'nunito-sans' }, { key: 'editorial', name: 'Editorial', heading: 'fraunces', body: 'public-sans' },
  { key: 'classic', name: 'Classic', heading: 'lora', body: 'lora' }, { key: 'refined', name: 'Refined', heading: 'cormorant', body: 'manrope' }, { key: 'sturdy', name: 'Sturdy', heading: 'oswald', body: 'work-sans' }, { key: 'bold', name: 'Bold', heading: 'syne', body: 'manrope' },
]
export const PALETTES: readonly { key: string; name: string; colors: SiteColors }[] = [
  { key: 'ocean', name: 'Ocean', colors: { brand: '#1d4ed8', accent: '#0ea5e9', ink: '#0f172a', paper: '#ffffff', soft: '#f1f5f9' } },
  { key: 'forest', name: 'Forest', colors: { brand: '#166534', accent: '#ca8a04', ink: '#14261b', paper: '#ffffff', soft: '#f2f6f1' } },
  { key: 'clay', name: 'Clay', colors: { brand: '#ab4e27', accent: '#3f6b5c', ink: '#2b1d16', paper: '#fffdfa', soft: '#f7efe6' } },
  { key: 'plum', name: 'Plum', colors: { brand: '#7c2d6b', accent: '#e07a5f', ink: '#26121f', paper: '#ffffff', soft: '#f9f1f6' } },
  { key: 'ember', name: 'Ember', colors: { brand: '#c2410c', accent: '#1e3a5f', ink: '#1c1917', paper: '#ffffff', soft: '#f8f5f2' } },
  { key: 'mint', name: 'Mint', colors: { brand: '#0f766e', accent: '#f59e0b', ink: '#0f2a28', paper: '#ffffff', soft: '#effaf8' } },
  { key: 'rose', name: 'Rose', colors: { brand: '#be185d', accent: '#7c3aed', ink: '#271018', paper: '#ffffff', soft: '#fdf2f6' } },
  { key: 'violet', name: 'Violet', colors: { brand: '#5b34d6', accent: '#06b6d4', ink: '#17122b', paper: '#ffffff', soft: '#f4f2fd' } },
  { key: 'sand', name: 'Sand', colors: { brand: '#6b4f2a', accent: '#a3602f', ink: '#292118', paper: '#fdfbf7', soft: '#f3ece1' } },
  { key: 'graphite', name: 'Graphite', colors: { brand: '#18181b', accent: '#2563eb', ink: '#18181b', paper: '#ffffff', soft: '#f4f4f5' } },
  { key: 'navy', name: 'Navy', colors: { brand: '#15305b', accent: '#c8963e', ink: '#0d1b33', paper: '#ffffff', soft: '#f3f5f9' } },
  { key: 'night', name: 'Night', colors: { brand: '#60a5fa', accent: '#a78bfa', ink: '#f4f4f5', paper: '#0c0d10', soft: '#16181d' } },
  { key: 'volt', name: 'Volt', colors: { brand: '#c6ef3a', accent: '#ff6b3d', ink: '#f4f5ef', paper: '#0e0f0c', soft: '#191b16' } },
]
export const DEFAULT_THEME: SiteTheme = { palette: 'ocean', colors: PALETTES[0].colors, fonts: { heading: 'inter', body: 'inter' }, corners: 'soft', spacing: 'normal' }

const FALLBACK: Record<SiteFont['kind'], string> = { sans: 'ui-sans-serif, system-ui, sans-serif', display: 'ui-sans-serif, system-ui, sans-serif', serif: 'ui-serif, Georgia, serif', mono: 'ui-monospace, monospace' }
const CUT: Record<string, [weight: number, tracking: number, scale: number]> = {
  inter: [640, -0.032, 1], geist: [600, -0.035, 1], 'dm-sans': [600, -0.03, 1], manrope: [640, -0.035, 0.98], 'plus-jakarta-sans': [640, -0.035, 0.96], outfit: [540, -0.022, 1.02], figtree: [660, -0.024, 1], 'nunito-sans': [720, -0.02, 1], 'work-sans': [600, -0.03, 0.98], 'public-sans': [640, -0.028, 0.98],
  'space-grotesk': [540, -0.04, 1], 'bricolage-grotesque': [640, -0.032, 1.02], sora: [560, -0.045, 0.9], syne: [660, -0.022, 0.95], unbounded: [480, -0.035, 0.76], oswald: [520, -0.002, 1.08],
  fraunces: [460, -0.024, 1.02], 'playfair-display': [500, -0.014, 1], lora: [520, -0.02, 0.98], 'source-serif-4': [500, -0.024, 1.02], newsreader: [460, -0.024, 1.08], cormorant: [560, -0.016, 1.18], bitter: [580, -0.026, 0.93], 'jetbrains-mono': [600, -0.05, 0.84],
}
export const fontOf = (key: string): SiteFont => FONTS.find(f => f.key === key) ?? FONTS[0]
export const fontStack = (key: string) => { const f = fontOf(key); return `"${f.name}", ${FALLBACK[f.kind]}` }
export const fontsOf = (theme: SiteTheme) => [...new Set([fontOf(theme.fonts.heading).key, fontOf(theme.fonts.body).key])]
export const fontFaces = (theme: SiteTheme, at: string) => fontsOf(theme).map(key => `@font-face{font-family:"${fontOf(key).name}";src:url(${at}/${key}.woff2) format("woff2");font-weight:100 900;font-style:normal;font-display:swap}`).join('')

const CORNERS: Record<SiteTheme['corners'], string> = { sharp: '0rem', soft: '0.625rem', round: '1.25rem' }
const SPACING: Record<SiteTheme['spacing'], string> = { snug: '0.75', normal: '1', airy: '1.3' }
const tokens = (c: { background: string; foreground: string; muted: string; quiet: string; card: string; border: string; primary: string; onPrimary: string; accent: string; onAccent: string }) =>
  `--site-background:${c.background};--site-foreground:${c.foreground};--site-muted:${c.muted};--site-muted-foreground:${c.quiet};--site-card:${c.card};--site-card-foreground:${c.foreground};--site-border:${c.border};--site-primary:${c.primary};--site-primary-foreground:${c.onPrimary};--site-accent:${c.accent};--site-accent-foreground:${c.onAccent};`
const mix = (a: string, b: string, share: number) => `color-mix(in oklab, ${a} ${share}%, ${b})`

export function themeCss({ colors: c, fonts, corners, spacing }: SiteTheme): string {
  const night = inkOn(c.paper) === '#ffffff', deep = night ? mix(c.paper, '#000000', 60) : mix(c.ink, '#000000', 88), onBrand = inkOn(c.brand), onAccent = inkOn(c.accent), away = onBrand === '#ffffff' ? '#000000' : '#ffffff', lift = mix('#ffffff', c.paper, 5), [weight, tracking, scale] = CUT[fontOf(fonts.heading).key]
  const plain = tokens({ background: c.paper, foreground: c.ink, muted: c.soft, quiet: mix(c.ink, c.paper, 66), card: night ? lift : c.paper, border: mix(c.ink, c.paper, night ? 16 : 12), primary: c.brand, onPrimary: onBrand, accent: c.accent, onAccent })
  const soft = tokens({ background: c.soft, foreground: c.ink, muted: mix(c.ink, c.soft, 6), quiet: mix(c.ink, c.soft, 68), card: night ? mix('#ffffff', c.soft, 5) : c.paper, border: mix(c.ink, c.soft, 14), primary: c.brand, onPrimary: onBrand, accent: c.accent, onAccent })
  const brand = tokens({ background: c.brand, foreground: onBrand, muted: mix(away, c.brand, 12), quiet: mix(onBrand, c.brand, 91), card: mix(away, c.brand, 9), border: mix(onBrand, c.brand, 24), primary: onBrand, onPrimary: c.brand, accent: c.accent, onAccent })
  const dark = tokens({ background: deep, foreground: '#fafafa', muted: mix('#ffffff', deep, 7), quiet: mix('#ffffff', deep, 70), card: mix('#ffffff', deep, 6), border: mix('#ffffff', deep, 16), primary: night ? c.brand : '#ffffff', onPrimary: night ? onBrand : c.ink, accent: c.accent, onAccent })
  return `:root{${plain}--site-radius:${CORNERS[corners]};--site-space:${SPACING[spacing]};--site-font-heading:${fontStack(fonts.heading)};--site-font-body:${fontStack(fonts.body)};--site-heading-weight:${weight};--site-heading-tracking:${tracking}em;--site-heading-scale:${scale};color-scheme:${night ? 'dark' : 'light'}}[data-look=plain]{${plain}}[data-look=soft]{${soft}}[data-look=brand]{${brand}}[data-look=dark]{${dark}}`
}

export const SITE_TOKENS = ['background', 'foreground', 'muted', 'muted-foreground', 'card', 'card-foreground', 'border', 'primary', 'primary-foreground', 'accent', 'accent-foreground'] as const
export const TAILWIND_SOURCE = `@layer theme, base, components, utilities;
@import "tailwindcss/theme" layer(theme);
@import "tailwindcss/preflight" layer(base);
@import "tailwindcss/utilities" layer(utilities) source(none);
@theme inline {
${SITE_TOKENS.map(t => `  --color-${t}: var(--site-${t});`).join('\n')}
  --font-sans: var(--site-font-body);
  --font-heading: var(--site-font-heading);
  --tracking-tight: var(--site-heading-tracking);
  --radius-sm: calc(var(--site-radius) * 0.4);
  --radius-md: calc(var(--site-radius) * 0.7);
  --radius-lg: var(--site-radius);
  --radius-xl: calc(var(--site-radius) * 1.4);
  --radius-2xl: calc(var(--site-radius) * 1.8);
  --radius-3xl: calc(var(--site-radius) * 2.4);
${Object.entries({ lg: 1.125, xl: 1.25, '2xl': 1.5 }).map(([k, rem]) => `  --text-${k}: calc(${rem}rem * var(--site-title-scale, 1));`).join('\n')}
${Object.entries({ '3xl': 1.875, '4xl': 2.25, '5xl': 3, '6xl': 3.75, '7xl': 4.5, '8xl': 6, '9xl': 8 }).map(([k, rem]) => `  --text-${k}: calc(${rem}rem * var(--site-heading-scale));`).join('\n')}
}
@layer base {
  html { scroll-behavior: smooth; -webkit-text-size-adjust: 100%; }
  @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } }
  body { background: var(--site-background); color: var(--site-foreground); font-family: var(--site-font-body); -webkit-font-smoothing: antialiased; line-height: 1.6; }
  h1, h2, h3, h4 { font-family: var(--site-font-heading); font-weight: var(--site-heading-weight); letter-spacing: var(--site-heading-tracking); text-wrap: balance; }
  h1, h2, h3, h4, .font-heading { --site-title-scale: var(--site-heading-scale); }
  p { text-wrap: pretty; }
  img, video { max-width: 100%; }
  summary { cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  [data-look] { background-color: var(--site-background); color: var(--site-foreground); }
  :focus-visible { outline: 2px solid var(--site-primary); outline-offset: 3px; }
  [id] { scroll-margin-top: 6rem; }
}
@layer utilities { :is(h1, h2, h3, h4, .font-heading).font-semibold { font-weight: var(--site-heading-weight); } }
@utility section-space { padding-block: calc(clamp(3.5rem, 8vw, 6.5rem) * var(--site-space)); }
@utility section-space-sm { padding-block: calc(clamp(2rem, 5vw, 3.5rem) * var(--site-space)); }
@utility section-space-lg { padding-block: calc(clamp(5rem, 12vw, 9.5rem) * var(--site-space)); }
@utility wrap { width: 100%; max-width: 80rem; margin-inline: auto; padding-inline: clamp(1.25rem, 4vw, 2.5rem); }
@utility wrap-narrow { width: 100%; max-width: 48rem; margin-inline: auto; padding-inline: clamp(1.25rem, 4vw, 2.5rem); }
`
