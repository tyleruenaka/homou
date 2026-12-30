import {
  Bell, BellOff, Bot, Braces, Cake, Calculator, CalendarCheck, CalendarClock, CalendarPlus, CalendarSync, CalendarX, CircleCheckBig, CircleDollarSign, CircleStop, ClipboardList, Clock, CornerUpLeft, Droplets, GitBranch, Globe, Hand, Hourglass, Inbox, LogOut, Mail, MailOpen, Megaphone, MegaphoneOff,
  MessageSquare, MessageSquareLock, MessageSquareShare, MessageSquareReply, MessageSquareWarning, MousePointerClick, Paperclip, PenLine, Phone, PhoneCall, PhoneMissed, ScanText, Shuffle, Sparkles, Split, SquareKanban, StickyNote, Tag, Target, Trash2, Trophy, UserCheck, UserPen, UserPlus, Users, Webhook, Workflow, Zap, type LucideIcon,
} from 'lucide-react'
import type { WorkflowStep } from '@shared/types'
import { stepDef } from '@shared/workflows'

/** The icon names used in the catalog and the templates. */
export const ICONS: Record<string, LucideIcon> = {
  bell: Bell, 'bell-off': BellOff, bot: Bot, braces: Braces, cake: Cake, calculator: Calculator, 'calendar-check': CalendarCheck, 'calendar-clock': CalendarClock, 'calendar-plus': CalendarPlus, 'calendar-sync': CalendarSync, 'calendar-x': CalendarX,
  'circle-check-big': CircleCheckBig, 'circle-dollar-sign': CircleDollarSign, 'circle-stop': CircleStop, 'clipboard-list': ClipboardList, clock: Clock, 'corner-up-left': CornerUpLeft, droplets: Droplets, 'git-branch': GitBranch, globe: Globe, hand: Hand, hourglass: Hourglass, inbox: Inbox, 'log-out': LogOut, mail: Mail, 'mail-open': MailOpen, megaphone: Megaphone, 'megaphone-off': MegaphoneOff,
  'message-square': MessageSquare, 'message-square-lock': MessageSquareLock, 'message-square-reply': MessageSquareReply, 'message-square-share': MessageSquareShare, 'message-square-warning': MessageSquareWarning, 'mouse-pointer-click': MousePointerClick, paperclip: Paperclip, 'pen-line': PenLine, phone: Phone, 'phone-call': PhoneCall, 'phone-missed': PhoneMissed,
  'scan-text': ScanText, shuffle: Shuffle, sparkles: Sparkles, split: Split, 'square-kanban': SquareKanban, 'sticky-note': StickyNote, tag: Tag, target: Target, 'trash-2': Trash2, trophy: Trophy, 'user-check': UserCheck, users: Users, 'user-pen': UserPen, 'user-plus': UserPlus, webhook: Webhook, workflow: Workflow, zap: Zap,
}
/** A task to call someone looks like a call. */
export const stepIcon = (s: WorkflowStep) => (s.type === 'create_task' && s.config.type === 'call' ? 'phone' : stepDef(s.type)?.icon)
export const iconOf = (name: string | undefined): LucideIcon => ICONS[name ?? ''] ?? Zap
