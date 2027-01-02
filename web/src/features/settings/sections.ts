import { Bell, BookOpen, Braces, Building2, CalendarDays, Database, FileText, FolderKanban, KanbanSquare, KeyRound, MessageCircle, Palette, Phone, Plug, Sparkles, Tag, Target, TextCursorInput, UserRound, UsersRound, type LucideIcon } from 'lucide-react'
import type { Me, Right } from '@shared/team'
import { useMe } from '@/lib/queries'

/** `words` are other names people search for. `for`: whom it is for, once there is a team. Left out: everybody. */
export type Section = { key: string; group: string; label: string; description: string; icon: LucideIcon; words: string; for?: 'owner' | 'admin' | Right }
/** Every settings screen, in menu order. What somebody gets of it is `sectionsFor`. */
export const SETTINGS_SECTIONS: Section[] = [
  { key: 'business', group: 'General', label: 'Your business', description: 'Used in messages, bookings and everything AI writes.', icon: Building2, words: 'name logo picture address website timezone currency about voice writing', for: 'admin' },
  { key: 'team', group: 'General', label: 'Team', description: 'Everyone who works in this CRM.', icon: UsersRound, words: 'users members people teammates my staff employees invite add colleague role rights permissions access audit logs login as assign contact owner round robin', for: 'admin' },
  { key: 'connections', group: 'General', label: 'Connections', description: 'All of it is optional. Contacts, companies, opportunities, tasks, your calendar, files and reports work without any of it.', icon: Plug, words: 'integrations accounts set up setup missing online offline hosting server', for: 'owner' },
  { key: 'phone', group: 'General', label: 'Phone numbers', description: 'The numbers you text and call from. Get as many as you like.', icon: Phone, words: 'twilio sms text call voicemail greeting recording record calls consent transcript transcription call intelligence rename friendly name assign own voice forwarding ring my mobile cell transfer buy cancel call results outcomes dispositions area code toll-free registration a2p 10dlc', for: 'admin' },
  { key: 'appearance', group: 'General', label: 'Appearance', description: 'How the CRM looks.', icon: Palette, words: 'theme dark light mode glass transparent see-through blur color picture background wallpaper' },
  { key: 'tags', group: 'Contacts', label: 'Tags', description: 'Labels for grouping people.', icon: Tag, words: 'labels', for: 'setup' },
  { key: 'segments', group: 'Contacts', label: 'Segments', description: 'The kinds of customers you go after.', icon: Target, words: 'kinds of customers groups' },
  { key: 'projects', group: 'Contacts', label: 'Projects', description: 'Your products or lines of business, each with its own contacts, companies and opportunities.', icon: FolderKanban, words: 'products lines of business brands' },
  { key: 'fields', group: 'Contacts', label: 'Fields', description: 'Extra details to keep on contacts, companies and opportunities.', icon: TextCursorInput, words: 'custom fields', for: 'setup' },
  { key: 'values', group: 'Contacts', label: 'Custom values', description: 'Text you reuse in messages, changed in one place.', icon: Braces, words: 'variables merge', for: 'setup' },
  { key: 'pipelines', group: 'Selling', label: 'Pipelines', description: 'The stages an opportunity moves through.', icon: KanbanSquare, words: 'stages deals opportunities', for: 'setup' },
  { key: 'calendars', group: 'Selling', label: 'Calendars', description: 'What people can book, and when.', icon: CalendarDays, words: 'appointments availability working hours round robin booking link page schedule google calendars days off', for: 'setup' },
  { key: 'widget', group: 'Messages and AI', label: 'Website chat', description: 'Let people write to you from your website, and agree to get texts.', icon: MessageCircle, words: 'widget chat bubble website form consent opt in sms texting privacy policy terms join a2p compliance', for: 'setup' },
  { key: 'templates', group: 'Messages and AI', label: 'Templates', description: 'Texts and emails you send often.', icon: FileText, words: 'snippets texts emails' },
  { key: 'ai', group: 'Messages and AI', label: 'AI', description: 'Which model does what, what it may cost, and how it behaves.', icon: Sparkles, words: 'model models default claude chatgpt gemini grok spending limit cost budget pause suggested replies disclosure', for: 'owner' },
  { key: 'knowledge', group: 'Messages and AI', label: 'Company knowledge', description: 'What AI knows about your business.', icon: BookOpen, words: 'ai faq facts answers notes links files github code help center', for: 'setup' },
  { key: 'api-mcp', group: 'System', label: 'API & MCP', description: 'Let an AI app such as Claude, or a script of your own, work with your CRM.', icon: KeyRound, words: 'api token key bearer mcp claude codex cursor vs code connect ai app script developer' },
  { key: 'data', group: 'System', label: 'Data', description: 'What you deleted, practice mode, sample data and backups.', icon: Database, words: 'deleted trash bin bring back undelete recover practice mode sample backup restore storage delete workspace remove', for: 'delete' },
]
const PROFILE: Section = { key: 'profile', group: 'You', label: 'My profile', description: 'Your name, your accounts, your hours, and how you sign in.', icon: UserRound, words: 'me you name email phone account picture photo signature gmail google mailbox calendar two-way sync working hours away vacation password code two-step devices sign out' }
const NOTIFICATIONS: Section = { key: 'notifications', group: 'You', label: 'Notifications', description: 'What you hear about, and how it reaches you.', icon: Bell, words: 'notices alerts push desktop mobile phone in-app email sms text bell sound reminders summary' }
/** With a team, or once the CRM can be opened from other computers. Before that nobody signs in. */
export const signsIn = (me: Me | undefined) => !!me && (!me.alone || me.online)
export function sectionsFor(me: Me | undefined): Section[] {
  if (!me || me.alone) return [signsIn(me) ? PROFILE : { ...PROFILE, description: 'Your name and signature, and your own email and calendar.' }, NOTIFICATIONS, ...SETTINGS_SECTIONS]
  return [PROFILE, NOTIFICATIONS, ...SETTINGS_SECTIONS.filter(({ for: who }) => !who || (who === 'owner' ? me.role === 'owner' : who === 'admin' ? me.role !== 'member' : me.rights[who]))
    // The rest of it is about the computer the CRM runs on.
    .map(s => (s.key === 'data' && me.role !== 'owner' ? { ...s, description: 'What was deleted in the last 30 days.' } : s))]
}
/** Alone you are. For what is about the CRM itself: the accounts it runs on, backups, turning it on again. */
export const useIsOwner = () => (useMe()?.role ?? 'owner') === 'owner'
