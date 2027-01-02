import type { ConnectionKey } from '@shared/connections'
import { COMPANIES, type CompanyKey } from '@shared/models'
import aLeads from '@/assets/logos/a-leads.svg'
import apollo from '@/assets/logos/apollo.png'
import bluebox from '@/assets/logos/bluebox.svg'
import claude from '@/assets/logos/claude.svg'
import clay from '@/assets/logos/clay.png'
import cloudflare from '@/assets/logos/cloudflare.svg'
import cognism from '@/assets/logos/cognism.png'
import deepseek from '@/assets/logos/deepseek.svg'
import gemini from '@/assets/logos/gemini.svg'
import github from '@/assets/logos/github.svg'
import google from '@/assets/logos/google.png'
import grok from '@/assets/logos/grok.svg'
import groq from '@/assets/logos/groq.svg'
import hunter from '@/assets/logos/hunter.svg'
import instantly from '@/assets/logos/instantly.png'
import lusha from '@/assets/logos/lusha.svg'
import mailbox from '@/assets/logos/mailbox.svg'
import mistral from '@/assets/logos/mistral.svg'
import ollama from '@/assets/logos/ollama.png'
import openai from '@/assets/logos/openai.svg'
import openrouter from '@/assets/logos/openrouter.svg'
import perplexity from '@/assets/logos/perplexity.svg'
import resend from '@/assets/logos/resend.svg'
import rocketreach from '@/assets/logos/rocketreach.svg'
import salesNavigator from '@/assets/logos/sales-navigator.svg'
import supabase from '@/assets/logos/supabase.svg'
import twilio from '@/assets/logos/twilio.svg'
import vercel from '@/assets/logos/vercel.svg'
import { cn } from '@/lib/utils'

const LOGOS = { 'a-leads': aLeads, apollo, bluebox, claude, clay, cloudflare, cognism, deepseek, gemini, github, google, grok, groq, hunter, instantly, lusha, mailbox, mistral, ollama, openai, openrouter, perplexity, resend, rocketreach, 'sales-navigator': salesNavigator, supabase, twilio, vercel }
export type Brand = keyof typeof LOGOS
/** These are black, so they turn white on a dark screen. */
const BLACK: Brand[] = ['a-leads', 'github', 'grok', 'lusha', 'mailbox', 'ollama', 'openai', 'openrouter', 'perplexity', 'resend', 'vercel']

/** The tool behind each connection. */
export const CONNECTION_BRAND: Record<ConnectionKey, Brand> = { ...Object.fromEntries(COMPANIES.map(c => [c, c])) as Record<CompanyKey, CompanyKey>, supabase: 'supabase', google: 'google', resend: 'resend', smtp: 'mailbox', phone: 'twilio', bluebox: 'bluebox', cloud: 'cloudflare', vercel: 'vercel', github: 'github', search: 'perplexity' }

const PLACES = new Map<string, Brand>([['a-leads.co', 'a-leads'], ['apollo.io', 'apollo'], ['instantly.ai', 'instantly'], ['clay.com', 'clay'], ['linkedin.com', 'sales-navigator'], ['lusha.com', 'lusha'], ['cognism.com', 'cognism'], ['rocketreach.co', 'rocketreach'], ['hunter.io', 'hunter'], ['google.com', 'google']])
/** Whose page an address is, whatever it was called by hand. */
export function brandAt(address: string): Brand | undefined {
  const url = URL.parse(address), domain = url?.hostname.split('.').slice(-2).join('.') ?? ''
  // Only this part of LinkedIn is Sales Navigator.
  return domain === 'linkedin.com' && !/^\/sales\b/.test(url!.pathname) ? undefined : PLACES.get(domain)
}

/** The logo of an outside service, or the first letter of its name when there is none. Its name always stands next to it, so it is not read out. */
export function BrandLogo({ brand, name = '', className }: { brand?: Brand; name?: string; className?: string }) {
  if (!brand) return <svg aria-hidden viewBox="0 0 20 20" className={cn('size-5 shrink-0 rounded-[22%] bg-muted', className)}><text x="10" y="14.4" textAnchor="middle" fontSize="12" fontWeight="500" fill="currentColor">{[...name.trim()][0]?.toUpperCase()}</text></svg>
  // Cognism's and Groq's come without round corners, and Cloudflare's is so low that it looks small next to the others.
  return <img src={LOGOS[brand]} alt="" draggable={false} className={cn('size-5 shrink-0 object-contain', BLACK.includes(brand) && 'dark:brightness-0 dark:invert', (brand === 'cognism' || brand === 'groq') && 'rounded-[22%]', brand === 'cloudflare' && 'scale-120', className)} />
}
/** For the places that take an icon. */
export const GithubLogo = (props: { className?: string }) => <BrandLogo brand="github" {...props} />
export const GoogleLogo = (props: { className?: string }) => <BrandLogo brand="google" {...props} />
export const TwilioLogo = (props: { className?: string }) => <BrandLogo brand="twilio" {...props} />
/** The same on a tile, the size of the icons in lists and cards. */
export function BrandTile({ className, ...logo }: { brand?: Brand; name?: string; className?: string }) {
  return <span className={cn('grid size-9 shrink-0 place-items-center rounded-lg border bg-background', className)}><BrandLogo {...logo} className={cn('size-3/5', !logo.brand && 'bg-transparent')} /></span>
}
