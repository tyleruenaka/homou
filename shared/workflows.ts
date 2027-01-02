import { NO_VALUE_OPERATORS } from './conditions.ts'
import { formFields, type FieldDef, type FieldKind } from './fields.ts'
import type { Wording } from './campaigns.ts'
import type { NeedKey, UseKey } from './needs.ts'
import { FIRST_ID, type Give, type SendAs, type Who } from './team.ts'
import type { ConditionGroup, SettingsPatch, Workflow, WorkflowGraph, WorkflowSettings, WorkflowStep, WorkflowTrigger } from './types.ts'

/**
 * The one list of every trigger and step. The engine checks automations against it, the builder draws its forms
 * from it, and the AI reads it when it writes an automation from a sentence.
 */
export type Input =
  | 'text' | 'longtext' | 'html' | 'number' | 'money' | 'toggle' | 'time' | 'url'
  | 'select' | 'tag' | 'tags' | 'pipeline' | 'stage' | 'calendar' | 'workflow' | 'agent' | 'custom_value' | 'smart_list' | 'step' | 'phone_numbers'
  | 'duration' | 'days' | 'fields' | 'date_field' | 'field_values' | 'extract_fields' | 'key_values' | 'schedule' | 'conditions' | 'files' | 'wordings' | 'call_results' | 'model' | 'accounts' | 'form' | 'form_end' | 'form_score'
  /** Only with a team. `give`: a Give. `who`: a Who. `person`: a Who that means one. `send_as`: a SendAs. `people`: a list of teammates by id. */
  | 'give' | 'who' | 'person' | 'send_as' | 'people' | 'notify_to'
type When = { key: string; is: unknown[] | 'some' }
export type ConfigField = {
  key: string
  label: string
  input: Input
  /** Text inputs with merge tags get the { } menu, and the engine fills the tags in before the step runs. */
  merge?: boolean
  required?: boolean
  options?: { value: string; label: string }[]
  default?: unknown
  help?: string
  placeholder?: string
  /** Of files, only pictures, because a text cannot carry anything else. */
  pictures?: boolean
  /** Only show and check this field when another field has one of these values. `undefined` is one that was never set. */
  when?: When | When[]
}
/** What the richer inputs store. `tags` and `fields` are lists of ids or paths, `phone_numbers` is a list of your numbers (none is the default one, several take turns), `days` is a DayKey list, `date_field` is a path. */
export type FieldValue = { field: string; value: string } // 'field_values'. A blank value clears the field.
export type KeyValue = { key: string; value: string } // 'key_values'
/** One 'extract_fields' row. `saveTo` is a field path such as contact.city, and decides the kind when it is set. */
/** 'wordings' is a list of Wording: B, C and so on of an email. Wording A stays in the fields `subject` and `html`. */
export type ExtractField = { key: string; label: string; hint?: string; kind?: Extract<FieldKind, 'text' | 'number' | 'date' | 'checkbox'>; saveTo?: string }
export type Needs = 'contact' | 'opportunity' | 'appointment'
export type FilterScope = 'contact' | 'company' | 'opportunity' | 'appointment' | 'message' | 'form'

export type TriggerDef = {
  type: string; label: string; description: string; group: string; icon: string
  config: ConfigField[]
  /** Which record types this trigger brings along, for filters and merge tags. */
  scopes: FilterScope[]
  /** Not offered any more. Automations that have it keep working. */
  hidden?: boolean
}
export type StepDef = {
  type: string; label: string; description: string; group: string; icon: string
  config: ConfigField[]
  needs?: Needs[]
  /** Values later steps can use as {{steps.<step id>.<key>}}. */
  outputs?: { key: string; label: string }[]
  /**
   * filters: named branches with conditions, first match wins, the last branch is for everyone else and has no conditions.
   * results: the same, and every condition is only about how a call went.
   * described: AI picks a branch by its description, the last branch is the fallback.
   * percent: random split. fixed: the exact branches in `fixedBranches`.
   */
  branching?: 'filters' | 'results' | 'described' | 'percent' | 'fixed'
  fixedBranches?: { id: string; name: string }[]
  /** Leaves the CRM, so it follows the send window and do-not-disturb. */
  outbound?: boolean
  ai?: boolean
}

const o = (...pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }))
const c = (key: string, label: string, input: Input, extra: Partial<ConfigField> = {}): ConfigField => ({ key, label, input, ...extra })
const ANY = '__any'
const CHANNELS = o([ANY, 'Any channel'], ['sms', 'Text'], ['email', 'Email'])
export const ANY_VALUE = ANY

export const TRIGGERS: TriggerDef[] = [
  { type: 'contact_created', label: 'Contact added', description: 'When a new contact is added', group: 'Contacts', icon: 'user-plus', config: [], scopes: ['contact', 'company'] },
  { type: 'contact_changed', label: 'Contact changed', description: 'When chosen fields on a contact change', group: 'Contacts', icon: 'user-pen', config: [c('fields', 'Fields', 'fields', { help: 'Leave empty for any field' })], scopes: ['contact', 'company'] },
  { type: 'tag_added', label: 'Tag added', description: 'When a contact gets a tag', group: 'Contacts', icon: 'tag', config: [c('tagIds', 'Any of these tags', 'tags', { help: 'Leave empty for any tag' })], scopes: ['contact', 'company'] },
  { type: 'tag_removed', label: 'Tag removed', description: 'When a contact loses a tag', group: 'Contacts', icon: 'tag', config: [c('tagIds', 'Any of these tags', 'tags', { help: 'Leave empty for any tag' })], scopes: ['contact', 'company'] },
  { type: 'dnd_changed', label: 'Do not disturb changed', description: 'When a contact opts out or back in', group: 'Contacts', icon: 'bell-off', config: [], scopes: ['contact', 'company'] },
  { type: 'birthday', label: 'Birthday', description: 'On or before a contact\'s birthday', group: 'Contacts', icon: 'cake', config: [c('daysBefore', 'Days before', 'number', { default: 0 }), c('time', 'At', 'time', { default: '09:00' })], scopes: ['contact', 'company'] },
  { type: 'date_reminder', label: 'Date reminder', description: 'Before or after a date saved on the contact', group: 'Contacts', icon: 'calendar-clock', config: [c('field', 'Date field', 'date_field', { required: true }), c('offsetDays', 'Days from that date', 'number', { default: 0, help: 'Use -7 for a week before' }), c('time', 'At', 'time', { default: '09:00' })], scopes: ['contact', 'company'] },
  { type: 'note_added', label: 'Note added', description: 'When a note is added to a contact', group: 'Contacts', icon: 'sticky-note', config: [], scopes: ['contact', 'company'] },
  { type: 'task_completed', label: 'Task done', description: 'When a task for a contact is completed', group: 'Contacts', icon: 'circle-check-big', config: [], scopes: ['contact', 'company'] },
  { type: 'file_added', label: 'File added', description: 'When a file is added to a contact', group: 'Contacts', icon: 'paperclip', config: [], scopes: ['contact', 'company'] },

  { type: 'customer_replied', label: 'Customer replied', description: 'When a contact texts or emails you, or writes in the chat on your website', group: 'Conversations', icon: 'message-square-reply', config: [c('channel', 'Channel', 'select', { options: CHANNELS, default: ANY }), c('contains', 'Message contains', 'text', { placeholder: 'price, demo, call me', help: 'Any of these words or phrases, separated by commas. Leave empty for any message' })], scopes: ['contact', 'company', 'message'] },
  { type: 'call_ended', label: 'Call ended', description: 'After a call, a missed call or a voicemail', group: 'Conversations', icon: 'phone', config: [c('direction', 'Direction', 'select', { options: o([ANY, 'In or out'], ['in', 'Incoming'], ['out', 'Outgoing']), default: ANY }), c('status', 'Result', 'select', { options: o([ANY, 'Any result'], ['completed', 'Answered'], ['missed', 'Missed or voicemail'], ['voicemail', 'Voicemail left'], ['no_answer', 'They did not answer'], ['picked', 'How you say it went']), default: ANY }), c('results', 'Any of these results', 'call_results', { required: true, when: { key: 'status', is: ['picked'] }, help: 'It starts a few seconds after you pick one, and once for each call' })], scopes: ['contact', 'company'] },
  { type: 'message_failed', label: 'Message failed', description: 'When a text or email could not be delivered', group: 'Conversations', icon: 'message-square-warning', config: [c('channel', 'Channel', 'select', { options: CHANNELS, default: ANY })], scopes: ['contact', 'company', 'message'] },

  { type: 'form_submitted', label: 'Form filled in', description: 'When someone sends one of your forms, surveys or quizzes', group: 'Websites', icon: 'clipboard-list', config: [
    c('formId', 'Form', 'form', { help: 'Leave empty for any form' }), c('endId', 'Result', 'form_end', { when: { key: 'formId', is: 'some' } }),
    c('scoreFrom', 'Score of at least', 'form_score', { when: { key: 'formId', is: 'some' } }), c('scoreTo', 'Score of at most', 'form_score', { when: { key: 'formId', is: 'some' } }),
  ], scopes: ['contact', 'company', 'form'] },

  { type: 'automation_event', label: 'Something in an automation', description: 'When someone in an automation gets the first email, opens, clicks, replies, is interested and more', group: 'Automations', icon: 'zap', config: [
    c('workflowId', 'Automation', 'workflow', { help: 'Leave empty for any other automation' }),
    c('what', 'What happens', 'select', { required: true, default: 'replied', options: o(['started', 'They get the first email'], ['opened', 'They open an email'], ['clicked', 'They click a link'], ['replied', 'They reply'], ['interested', 'They are interested'], ['not_interested', 'They are not interested'], ['bounced', 'An email bounces'], ['unsubscribed', 'They unsubscribe'], ['finished', 'They got every email and did not reply']) }),
    c('contains', 'Link contains', 'text', { placeholder: 'pricing', help: 'Part of the address. Leave empty for any link', when: { key: 'what', is: ['clicked'] } }),
    c('lists', 'Emails to a list count too', 'toggle', { default: false, help: 'Off, opens and clicks in emails to a list of people only count when you choose that automation above. So nobody who does not know you gets a text because they opened an email', when: { key: 'what', is: ['opened', 'clicked'] } }),
  ], scopes: ['contact', 'company', 'message'] },

  { type: 'opportunity_created', label: 'Opportunity added', description: 'When an opportunity is added', group: 'Opportunities', icon: 'circle-dollar-sign', config: [c('pipelineId', 'Pipeline', 'pipeline'), c('stageId', 'Stage', 'stage')], scopes: ['contact', 'company', 'opportunity'] },
  { type: 'stage_changed', label: 'Stage changed', description: 'When an opportunity moves to another stage', group: 'Opportunities', icon: 'square-kanban', config: [c('pipelineId', 'Pipeline', 'pipeline'), c('stageId', 'Moved to', 'stage'), c('fromStageId', 'Moved from', 'stage')], scopes: ['contact', 'company', 'opportunity'] },
  { type: 'status_changed', label: 'Won, lost or reopened', description: 'When an opportunity\'s status changes', group: 'Opportunities', icon: 'trophy', config: [c('status', 'New status', 'select', { options: o([ANY, 'Any status'], ['won', 'Won'], ['lost', 'Lost'], ['abandoned', 'Abandoned'], ['open', 'Open']), default: 'won' }), c('pipelineId', 'Pipeline', 'pipeline')], scopes: ['contact', 'company', 'opportunity'] },
  { type: 'stale_opportunity', label: 'Opportunity stuck', description: 'When an open opportunity has sat in a stage too long', group: 'Opportunities', icon: 'hourglass', config: [c('days', 'Days in the same stage', 'number', { default: 7, required: true, help: 'Opportunities already past this when you turn it on are left alone.' }), c('pipelineId', 'Pipeline', 'pipeline'), c('stageId', 'Stage', 'stage')], scopes: ['contact', 'company', 'opportunity'] },

  { type: 'appointment_booked', label: 'Appointment booked', description: 'When an appointment is booked', group: 'Appointments', icon: 'calendar-plus', config: [c('calendarId', 'Calendar', 'calendar')], scopes: ['contact', 'company', 'appointment'] },
  { type: 'appointment_status', label: 'Appointment status changed', description: 'When an appointment is confirmed, showed, missed or cancelled', group: 'Appointments', icon: 'calendar-check', config: [c('status', 'New status', 'select', { options: o([ANY, 'Any status'], ['confirmed', 'Confirmed'], ['showed', 'Showed'], ['no_show', 'No show'], ['cancelled', 'Cancelled']), default: ANY }), c('calendarId', 'Calendar', 'calendar')], scopes: ['contact', 'company', 'appointment'] },
  { type: 'appointment_moved', label: 'Appointment moved', description: 'When an appointment gets a new time', group: 'Appointments', icon: 'calendar-sync', config: [c('calendarId', 'Calendar', 'calendar')], scopes: ['contact', 'company', 'appointment'] },

  { type: 'schedule', label: 'On a schedule', description: 'Every hour, day, week or month, on its own or for each contact in a list', group: 'Other', icon: 'clock', config: [c('schedule', 'Repeat', 'schedule', { required: true, default: { every: 'day', time: '09:00' } }), c('smartListId', 'Run for each contact in', 'smart_list', { help: 'Without a list there is no contact to text or tag' })], scopes: ['contact', 'company'] },
  { type: 'manual', label: 'Added by hand', description: 'Only when you add someone yourself, or another automation does', group: 'Other', icon: 'hand', config: [], scopes: ['contact', 'company'], hidden: true },
]

/** Holds a ModelChoice: one of these three, or a model by its id. */
const MODEL = c('model', 'Model', 'model', { options: o(['smart', 'Default'], ['fast', 'Quick jobs'], ['best', 'Best']), default: 'smart' })
const ON_WHEN_MISSING = ['goOn', 'includeKnowledge']
export const isSwitchedOn = (config: Record<string, any>, key: string): boolean => config[key] ?? ON_WHEN_MISSING.includes(key)
const CONTEXT = [
  c('includeConversation', 'Give it the recent conversation', 'toggle', { default: true }),
  c('includeNotes', 'Give it notes and open opportunities', 'toggle', { default: true }),
  c('includeKnowledge', 'Give it your business knowledge', 'toggle', { default: true }),
]

const IN_APP: When = { key: 'type', is: ['notification', undefined] }, BY_EMAIL: When = { key: 'type', is: ['email'] }, BY_SMS: When = { key: 'type', is: ['sms'] }, CUSTOM: When = { key: 'custom', is: [true] }
export const STEPS: StepDef[] = [
  { type: 'send_sms', label: 'Send text', description: 'Text the contact', group: 'Messages', icon: 'message-square', needs: ['contact'], outbound: true, config: [c('body', 'Message', 'longtext', { merge: true, required: true }), c('fileIds', 'Pictures', 'files', { pictures: true }), c('about', 'What it is', 'select', { default: 'info', options: o(['info', 'Reminder or answer'], ['offer', 'Offer']), help: 'An offer only goes to people who agreed to marketing, anything else to people who agreed to information' }), c('fromNumbers', 'Send from', 'phone_numbers'), c('approve', 'Ask me before sending', 'toggle', { default: false })], outputs: [{ key: 'body', label: 'Text that was sent' }] },
  { type: 'ai_call', label: 'AI call', description: 'Have Bluebox call the contact with an AI voice', group: 'Messages', icon: 'phone-call', needs: ['contact'], outbound: true, config: [c('prompt', 'What should the call be about?', 'longtext', { merge: true, required: true, placeholder: 'Follow up on their request and offer a time to meet' })], outputs: [{ key: 'callId', label: 'Call ID' }, { key: 'status', label: 'Call status' }] },
  { type: 'send_email', label: 'Send email', description: 'Email the contact, new or in the same thread', group: 'Messages', icon: 'mail', needs: ['contact'], outbound: true, config: [
    c('thread', 'Thread', 'select', { default: 'new', options: o(['reply', 'Reply in the same thread'], ['new', 'Start a new email']), help: 'A reply follows the last email they got from this automation and has no subject of its own' }),
    c('subject', 'Subject', 'text', { merge: true, required: true, when: { key: 'thread', is: ['new', undefined] } }), c('html', 'Email', 'html', { merge: true, required: true }), c('others', 'Other wordings', 'wordings', { merge: true, help: 'Each person gets one of them, and the numbers say which does best' }),
    c('cc', 'Cc', 'text', { merge: true }), c('fileIds', 'Attachments', 'files'), c('approve', 'Ask me before sending', 'toggle', { default: false }),
  ], outputs: [{ key: 'subject', label: 'Subject that was sent' }] },
  { type: 'notify_me', label: 'Internal notification', description: 'Tell yourself or your team in the app, by email or by SMS', group: 'Messages', icon: 'bell', config: [
    c('type', 'Type of notification', 'select', { default: 'notification', options: o(['notification', 'Notification'], ['email', 'Email'], ['sms', 'SMS']) }),
    c('to', 'To', 'notify_to', { when: { key: 'type', is: ['email', 'sms'] } }), c('address', 'Email address', 'text', { required: true, placeholder: 'name@example.com', when: [BY_EMAIL, CUSTOM] }), c('phone', 'Phone number', 'text', { required: true, placeholder: '(415) 555-0123', when: [BY_SMS, CUSTOM] }),
    c('subject', 'Subject', 'text', { merge: true, required: true, when: BY_EMAIL }), c('html', 'Message', 'html', { merge: true, required: true, when: BY_EMAIL }), c('cc', 'Cc', 'text', { placeholder: 'name@example.com', when: BY_EMAIL }), c('bcc', 'Bcc', 'text', { placeholder: 'name@example.com', when: BY_EMAIL }),
    c('message', 'Message', 'longtext', { merge: true, required: true, when: BY_SMS }), c('fileIds', 'Attachments', 'files', { when: BY_EMAIL }), c('fileIds', 'Pictures', 'files', { pictures: true, when: BY_SMS }),
    c('title', 'Title', 'text', { merge: true, required: true, when: IN_APP }), c('body', 'Message', 'longtext', { merge: true, when: IN_APP }), c('page', 'Redirect page', 'select', { default: 'contact', options: o(['contact', 'Contact'], ['conversation', 'Conversation'], ['opportunity', 'Opportunity']), help: 'What opens when somebody clicks it', when: IN_APP }),
  ] },
  { type: 'add_comment', label: 'Internal comment', description: 'Add a private comment to the conversation', group: 'Messages', icon: 'message-square-lock', needs: ['contact'], config: [c('body', 'Comment', 'longtext', { merge: true, required: true })] },
  { type: 'update_conversation', label: 'Update conversation', description: 'Close, open, star or mark as read', group: 'Messages', icon: 'inbox', needs: ['contact'], config: [c('action', 'Do this', 'select', { required: true, default: 'close', options: o(['close', 'Close it'], ['open', 'Open it'], ['read', 'Mark as read'], ['unread', 'Mark as unread'], ['star', 'Star it'], ['unstar', 'Remove the star']) })] },

  { type: 'ai_write', label: 'AI write', description: 'AI writes text you can use in later steps', group: 'AI', icon: 'sparkles', ai: true, config: [c('prompt', 'What should it write?', 'longtext', { merge: true, required: true, placeholder: 'Write a short, friendly text that answers their question and offers a call' }), MODEL, c('maxWords', 'Longest reply, in words', 'number', { default: 80 }), ...CONTEXT, c('fallback', 'If AI is unavailable, use', 'longtext', { merge: true, help: 'Leave empty to wait until AI is back' })], outputs: [{ key: 'text', label: 'AI text' }] },
  { type: 'ai_decide', label: 'AI decide', description: 'AI reads the situation and picks a path', group: 'AI', icon: 'split', ai: true, branching: 'described', config: [c('prompt', 'What should it decide?', 'longtext', { merge: true, required: true, placeholder: 'Is this person ready to buy, asking a question, or not interested?' }), c('input', 'Text to look at', 'longtext', { merge: true, default: '{{message.body}}' }), MODEL, ...CONTEXT], outputs: [{ key: 'branch', label: 'Path it picked' }, { key: 'reason', label: 'Why' }] },
  { type: 'ai_extract', label: 'AI extract', description: 'AI pulls out details and can save them to fields', group: 'AI', icon: 'scan-text', ai: true, config: [c('input', 'Text to read', 'longtext', { merge: true, required: true, default: '{{message.body}}' }), c('fields', 'Details to find', 'extract_fields', { required: true, help: 'Each one can be saved to a field, and is available to later steps' }), MODEL, CONTEXT[0]], outputs: [] },
  { type: 'ai_agent', label: 'Run AI agent', description: 'Hand the contact to one of your AI agents', group: 'AI', icon: 'bot', ai: true, config: [c('agentId', 'Agent', 'agent', { required: true }), c('task', 'What should it do this time?', 'longtext', { merge: true })], outputs: [{ key: 'text', label: 'What the agent said' }] },
  { type: 'ai_research', label: 'AI research', description: 'AI looks things up on the web for later steps', group: 'AI', icon: 'globe', ai: true, config: [c('prompt', 'What should it find out?', 'longtext', { merge: true, required: true, placeholder: 'Look up {{contact.name}} at {{company.name}}. Find recent news, posts and podcasts, and what the company is working on' }), c('output', 'What should it give you?', 'longtext', { merge: true, placeholder: '3 short facts I could open an email with, newest first, each with a link' }), c('accounts', 'Accounts it can use', 'accounts'), c('goOn', 'Go on by itself when your computer is back', 'toggle', { default: true, when: { key: 'accounts', is: 'some' } }), c('depth', 'How deep?', 'select', { default: 'normal', help: 'Quick is one search and opens no public pages. Thorough looks longest and costs most.', options: o(['quick', 'Quick'], ['normal', 'Normal'], ['thorough', 'Thorough']) }), { ...MODEL, default: 'fast' }, CONTEXT[2]], outputs: [{ key: 'text', label: 'What it found' }] },

  { type: 'add_tag', label: 'Add tag', description: 'Add tags to the contact', group: 'Contact', icon: 'tag', needs: ['contact'], config: [c('tagIds', 'Tags', 'tags', { required: true })] },
  { type: 'remove_tag', label: 'Remove tag', description: 'Take tags off the contact', group: 'Contact', icon: 'tag', needs: ['contact'], config: [c('tagIds', 'Tags', 'tags', { required: true })] },
  { type: 'update_fields', label: 'Update fields', description: 'Change contact, company or opportunity fields', group: 'Contact', icon: 'pen-line', config: [c('values', 'Set these fields', 'field_values', { required: true, merge: true })] },
  { type: 'create_contact', label: 'Find or add contact', description: 'Look someone up by email or phone, and add them if new', group: 'Contact', icon: 'user-plus', config: [c('email', 'Email', 'text', { merge: true }), c('phone', 'Phone', 'text', { merge: true }), c('name', 'Name', 'text', { merge: true }), c('switch', 'Carry on with this contact', 'toggle', { default: false })], outputs: [{ key: 'id', label: 'Contact ID' }, { key: 'name', label: 'Contact name' }] },
  { type: 'add_note', label: 'Add note', description: 'Save a note on the contact', group: 'Contact', icon: 'sticky-note', needs: ['contact'], config: [c('body', 'Note', 'longtext', { merge: true, required: true })] },
  { type: 'create_task', label: 'Add task', description: 'Put something on your to-do list', group: 'Contact', icon: 'circle-check-big', config: [c('title', 'Task', 'text', { merge: true, required: true }), c('description', 'Details', 'longtext', { merge: true }), c('type', 'Type', 'select', { default: 'todo', options: o(['todo', 'To-do'], ['call', 'Call'], ['sms', 'Text'], ['email', 'Email']) }), c('due', 'Due in', 'duration', { default: { amount: 1, unit: 'days' }, help: '0 days is today' }), c('priority', 'Priority', 'select', { default: 'none', options: o(['none', 'None'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']) })] },
  { type: 'set_dnd', label: 'Do not disturb', description: 'Turn contact by text, email or call off or on', group: 'Contact', icon: 'bell-off', needs: ['contact'], config: [c('channel', 'Channel', 'select', { required: true, default: 'all', options: o(['all', 'Everything'], ['sms', 'Texts'], ['email', 'Emails'], ['call', 'Calls']) }), c('on', 'Do not contact them', 'toggle', { default: true })] },
  { type: 'delete_contact', label: 'Delete contact', description: 'Delete the contact and end here. For 30 days you can bring them back', group: 'Contact', icon: 'trash-2', needs: ['contact'], config: [] },

  { type: 'create_opportunity', label: 'Add opportunity', description: 'Add an opportunity, or update the open one', group: 'Opportunity', icon: 'circle-dollar-sign', needs: ['contact'], config: [c('pipelineId', 'Pipeline', 'pipeline', { required: true }), c('stageId', 'Stage', 'stage', { required: true }), c('name', 'Name', 'text', { merge: true, default: '{{contact.name}}' }), c('value', 'Value', 'text', { merge: true, placeholder: '0' }), c('duplicates', 'Add another even if one is already open', 'toggle', { default: false })], outputs: [{ key: 'id', label: 'Opportunity ID' }] },
  { type: 'move_opportunity', label: 'Move opportunity', description: 'Move the opportunity to another stage', group: 'Opportunity', icon: 'square-kanban', needs: ['contact'], config: [c('pipelineId', 'Pipeline', 'pipeline', { required: true }), c('stageId', 'Stage', 'stage', { required: true })] },
  { type: 'opportunity_status', label: 'Mark won or lost', description: 'Change the opportunity\'s status', group: 'Opportunity', icon: 'trophy', needs: ['contact'], config: [c('status', 'Status', 'select', { required: true, default: 'won', options: o(['won', 'Won'], ['lost', 'Lost'], ['abandoned', 'Abandoned'], ['open', 'Open']) }), c('lostReason', 'Reason', 'text', { merge: true, when: { key: 'status', is: ['lost'] } })] },

  { type: 'book_appointment', label: 'Book appointment', description: 'Book the next open time on a calendar', group: 'Appointment', icon: 'calendar-plus', needs: ['contact'], config: [c('calendarId', 'Calendar', 'calendar', { required: true }), c('after', 'No sooner than', 'duration', { default: { amount: 1, unit: 'days' } })], outputs: [{ key: 'time', label: 'Booked time' }] },
  { type: 'appointment_status_set', label: 'Set appointment status', description: 'Confirm, cancel or mark as showed. Uses the appointment this is about, or their next one', group: 'Appointment', icon: 'calendar-check', needs: ['contact'], config: [c('status', 'Status', 'select', { required: true, default: 'confirmed', options: o(['confirmed', 'Confirmed'], ['showed', 'Showed'], ['no_show', 'No show'], ['cancelled', 'Cancelled']) })] },

  { type: 'wait', label: 'Wait', description: 'Pause for a while or until a time', group: 'Flow', icon: 'clock', config: [
    c('mode', 'Wait', 'select', { required: true, default: 'duration', options: o(['duration', 'For a set time'], ['time', 'Until a time of day'], ['date', 'Until a date on the record'], ['appointment', 'Around the appointment']) }),
    c('duration', 'How long', 'duration', { required: true, default: { amount: 1, unit: 'days' }, when: { key: 'mode', is: ['duration'] } }),
    c('time', 'Time', 'time', { required: true, default: '09:00', when: { key: 'mode', is: ['time'] } }), c('days', 'On these days', 'days', { when: { key: 'mode', is: ['time'] }, help: 'Leave empty for any day' }),
    c('field', 'Date field', 'date_field', { required: true, when: { key: 'mode', is: ['date'] }, help: 'A date without a time counts as 9:00 AM' }),
    c('direction', 'When', 'select', { default: 'before', options: o(['before', 'Before'], ['after', 'After']), when: { key: 'mode', is: ['date', 'appointment'] }, help: 'Before an appointment starts, or after it ends' }), c('offset', 'By', 'duration', { default: { amount: 1, unit: 'hours' }, when: { key: 'mode', is: ['date', 'appointment'] } }),
    c('ifPassed', 'If that time already passed', 'select', { default: 'continue', options: o(['continue', 'Carry on'], ['skip', 'Skip messages until the next wait'], ['end', 'End here']), when: { key: 'mode', is: ['date', 'appointment'] } }),
  ] },
  { type: 'wait_reply', label: 'Wait for reply', description: 'Pause until they reply, or time runs out', group: 'Flow', icon: 'message-square-reply', needs: ['contact'], branching: 'fixed', fixedBranches: [{ id: 'replied', name: 'Replied' }, { id: 'timeout', name: 'No reply' }], config: [c('channel', 'Channel', 'select', { options: CHANNELS, default: ANY }), c('timeout', 'Give up after', 'duration', { required: true, default: { amount: 2, unit: 'days' } })], outputs: [{ key: 'body', label: 'Their reply' }] },
  { type: 'wait_call', label: 'Wait for the call', description: 'Pause until you called them, then go on by how it went', group: 'Flow', icon: 'phone-call', needs: ['contact'], branching: 'results', config: [c('timeout', 'Give up after', 'duration', { required: true, default: { amount: 7, unit: 'days' } })], outputs: [{ key: 'result', label: 'How the call went' }] },
  { type: 'wait_until', label: 'Wait for condition', description: 'Pause until something becomes true', group: 'Flow', icon: 'hourglass', branching: 'fixed', fixedBranches: [{ id: 'met', name: 'Became true' }, { id: 'timeout', name: 'Time ran out' }], config: [c('filters', 'Until', 'conditions', { required: true }), c('timeout', 'Give up after', 'duration', { required: true, default: { amount: 7, unit: 'days' } })] },
  { type: 'if_else', label: 'If / else', description: 'Take a different path depending on the contact', group: 'Flow', icon: 'git-branch', branching: 'filters', config: [] },
  { type: 'split', label: 'Random split', description: 'Send people down different paths by percentage', group: 'Flow', icon: 'shuffle', branching: 'percent', config: [] },
  { type: 'goal', label: 'Goal', description: 'Jump here as soon as something happens, skipping the steps before it', group: 'Flow', icon: 'target', needs: ['contact'], config: [c('event', 'When', 'select', { required: true, default: 'replied', options: o(['replied', 'They reply'], ['booked', 'They book an appointment'], ['tag', 'They get a tag'], ['won', 'An opportunity is won'], ['stage', 'An opportunity reaches a stage']) }), c('tagIds', 'Tags', 'tags', { required: true, when: { key: 'event', is: ['tag'] } }), c('pipelineId', 'Pipeline', 'pipeline', { when: { key: 'event', is: ['stage'] } }), c('stageId', 'Stage', 'stage', { required: true, when: { key: 'event', is: ['stage'] } }), c('otherwise', 'If they get here without it', 'select', { default: 'wait', options: o(['wait', 'Wait for it'], ['continue', 'Carry on'], ['end', 'End here']) })] },
  { type: 'drip', label: 'Drip', description: 'Let people through in small batches', group: 'Flow', icon: 'droplets', config: [c('batch', 'How many at a time', 'number', { required: true, default: 10 }), c('every', 'Every', 'duration', { required: true, default: { amount: 1, unit: 'hours' } })] },
  { type: 'go_to', label: 'Go to step', description: 'Jump to another step of this automation', group: 'Flow', icon: 'corner-up-left', config: [c('stepId', 'Step', 'step', { required: true })] },
  { type: 'add_to_workflow', label: 'Add to automation', description: 'Start another automation for this contact', group: 'Flow', icon: 'zap', needs: ['contact'], config: [c('workflowId', 'Automation', 'workflow', { required: true })] },
  { type: 'remove_from_workflow', label: 'Remove from automation', description: 'Stop another automation for this contact', group: 'Flow', icon: 'log-out', needs: ['contact'], config: [c('scope', 'Which', 'select', { required: true, default: 'one', options: o(['one', 'One automation'], ['campaigns', 'All email campaigns'], ['others', 'All others']) }), c('workflowId', 'Automation', 'workflow', { required: true, when: { key: 'scope', is: ['one'] } })] },
  { type: 'end', label: 'End here', description: 'The automation is over for this person', group: 'Flow', icon: 'circle-stop', config: [] },

  { type: 'set_value', label: 'Format or calculate', description: 'Do math, or clean up text, numbers and dates', group: 'Data', icon: 'calculator', config: [
    c('operation', 'Do this', 'select', { required: true, default: 'text', options: o(['text', 'Combine text'], ['uppercase', 'UPPERCASE'], ['lowercase', 'lowercase'], ['titlecase', 'Title Case'], ['first_word', 'First word'], ['replace', 'Find and replace'], ['add', 'Add'], ['subtract', 'Subtract'], ['multiply', 'Multiply'], ['divide', 'Divide'], ['round', 'Round'], ['currency', 'Format as money'], ['phone', 'Format as phone'], ['date', 'Format a date'], ['add_days', 'Add days to a date']) }),
    c('input', 'Value', 'text', { merge: true, required: true }), c('second', 'Second value', 'text', { merge: true, when: { key: 'operation', is: ['add', 'subtract', 'multiply', 'divide', 'replace', 'add_days'] }, help: 'For find and replace, this is the text to find' }), c('third', 'Replace with', 'text', { merge: true, when: { key: 'operation', is: ['replace'] } }), c('format', 'Date format', 'text', { default: 'MMMM d, yyyy', when: { key: 'operation', is: ['date', 'add_days'] } }),
  ], outputs: [{ key: 'value', label: 'Result' }] },
  { type: 'update_custom_value', label: 'Update custom value', description: 'Change one of your account-wide values', group: 'Data', icon: 'braces', config: [c('key', 'Custom value', 'custom_value', { required: true }), c('value', 'New value', 'longtext', { merge: true })] },
  { type: 'webhook', label: 'Webhook', description: 'Send data to another app and use its reply', group: 'Data', icon: 'webhook', config: [c('method', 'Method', 'select', { default: 'POST', options: o(['POST', 'POST'], ['GET', 'GET'], ['PUT', 'PUT'], ['PATCH', 'PATCH'], ['DELETE', 'DELETE']) }), c('url', 'URL', 'url', { merge: true, required: true, placeholder: 'https://' }), c('headers', 'Headers', 'key_values', { merge: true }), c('data', 'Data to send', 'key_values', { merge: true, help: 'Leave empty to send the contact' })], outputs: [{ key: 'status', label: 'Status code' }, { key: 'body', label: 'Reply' }] },
]

// ---- With a team ----

const TEAM_TRIGGERS: TriggerDef[] = [
  { type: 'assigned_changed', label: 'Assigned person changed', description: 'When a contact is given to somebody, or to nobody', group: 'Contacts', icon: 'user-check', config: [c('to', 'Given to', 'select', { default: ANY, options: o([ANY, 'Anybody, or nobody'], ['somebody', 'Somebody'], ['nobody', 'Nobody']) }), c('people', 'Any of these teammates', 'people', { when: { key: 'to', is: ['somebody'] }, help: 'Leave empty for any teammate' })], scopes: ['contact', 'company'] },
  { type: 'teammate_answered', label: 'Teammate answered', description: 'When a teammate texts or emails a contact by hand', group: 'Conversations', icon: 'message-square-share', config: [c('people', 'Any of these teammates', 'people', { help: 'Leave empty for any teammate' }), c('channel', 'Channel', 'select', { options: CHANNELS, default: ANY }), c('contains', 'Message contains', 'text', { placeholder: 'price, demo, call me', help: 'Any of these words or phrases, separated by commas. Leave empty for any message' })], scopes: ['contact', 'company', 'message'] },
]
export const TEAM_STEPS: StepDef[] = [
  { type: 'assign', label: 'Assign', description: 'Give the contact to a teammate, or share contacts out', group: 'Team', icon: 'user-check', needs: ['contact'], config: [
    c('to', 'Assign to', 'give', { required: true, default: { kind: 'shared', people: 'everyone', skipAway: true } satisfies Give }), c('onlyFree', 'Only if nobody has it', 'toggle', { default: true }), c('deal', 'Also their open opportunity', 'toggle', { default: true }),
  ], outputs: [{ key: 'name', label: 'Who got it' }] },
  { type: 'followers', label: 'Followers', description: 'Let teammates see the contact without giving it to them', group: 'Team', icon: 'users', needs: ['contact'], config: [c('action', 'Do this', 'select', { required: true, default: 'add', options: o(['add', 'Add'], ['remove', 'Take away']) }), c('who', 'Whom', 'who', { required: true, default: { kind: 'members', ids: [] } satisfies Who })] },
]
const FOR = c('for', 'For', 'person'), ASK_WHOM = c('askWho', 'Ask whom', 'person', { when: { key: 'approve', is: [true] } }), WHOSE = c('whose', 'With any of these teammates', 'people', { help: 'Leave empty for any teammate' }), BY = c('by', 'Changed by', 'people', { help: 'Leave empty for anybody' })
/** What a trigger or a step can say besides, once there is a team. Left out, a person is the assigned one, and of "Notify" whoever made the automation, as before there was a team. */
export const TEAM_FIELDS: Record<string, ConfigField[]> = {
  send_sms: [c('sendAs', 'From', 'send_as'), ASK_WHOM], send_email: [ASK_WHOM], notify_me: [c('to', 'To', 'notify_to', { default: { kind: 'assigned' } satisfies Who }), c('followers', 'Also tell followers of the contact', 'toggle'), c('mail', 'Also by email', 'toggle', { default: true, when: IN_APP })],
  add_comment: [c('names', 'Name with @', 'who', { help: 'They hear of it, if they see the contact' })], create_task: [FOR], create_opportunity: [FOR], split: [c('turns', 'Even turns instead of chance', 'toggle')],
  task_completed: [c('by', 'Done by', 'people', { help: 'Leave empty for anybody' }), c('whose', 'Whose task', 'people', { help: 'Leave empty for any teammate' })],
  appointment_booked: [WHOSE, { ...BY, label: 'Booked by' }], appointment_status: [WHOSE, BY], appointment_moved: [WHOSE, { ...BY, label: 'Moved by' }],
}
const TEAM_LABELS: Record<string, string> = { approve: 'Ask before sending' }
const WHOSE_IT_IS = ['assigned_changed', 'assign', 'create_task', 'create_opportunity']
export const teamTriggers = (team: boolean) => (team ? TEAM_TRIGGERS : TEAM_TRIGGERS.filter(t => WHOSE_IT_IS.includes(t.type)))
export const teamSteps = (team: boolean) => (team ? TEAM_STEPS : TEAM_STEPS.filter(s => WHOSE_IT_IS.includes(s.type)))
/** The settings of a trigger or a step, as they are shown. Whom something is for comes first. */
export function fieldsOf(def: Pick<StepDef, 'type' | 'config'>, team: boolean): ConfigField[] {
  if (!team) return WHOSE_IT_IS.includes(def.type) ? [...def.config.filter(f => f.input !== 'people'), ...(TEAM_FIELDS[def.type] ?? [])] : def.config
  const extra = TEAM_FIELDS[def.type] ?? [], instead = (f: ConfigField) => extra.find(x => x.key === f.key), more = extra.filter(x => !def.config.some(f => f.key === x.key)), own = def.config.map(f => instead(f) ?? (TEAM_LABELS[f.key] ? { ...f, label: TEAM_LABELS[f.key] } : def.type === 'goal' && f.key === 'event' ? { ...f, options: [...f.options!, { value: 'answered', label: 'A teammate answers' }] } : f))
  return [...more.filter(f => f.input === 'who'), ...own, ...more.filter(f => f.input !== 'who')]
}
/** "Wait for reply", the other way round. */
export const waitForTeammate = (graph: WorkflowGraph): WorkflowStep => { const step = newStep(graph, 'wait_reply'); return { ...step, config: { ...step.config, from: 'teammate', timeout: { amount: 5, unit: 'minutes' } satisfies Duration }, branches: [{ id: 'replied', name: 'Answered', steps: [] }, { id: 'timeout', name: 'No answer', steps: [] }] } }
/** Nobody is chosen yet. */
const noOne = (v: Give | Who | SendAs) => (v.kind === 'members' ? !v.ids.length : v.kind === 'member' ? !v.id : v.kind === 'field' ? !v.path : v.kind === 'shared' && v.people !== 'everyone' && !v.people.length)
/** Everybody a trigger or a step names, by id. */
export function peopleIn(config: Record<string, any>): string[] {
  const of = (v: any): string[] => (Array.isArray(v) ? v.flatMap(x => (typeof x === 'string' ? [x] : x?.id ? [x.id] : [])) : !v || typeof v !== 'object' ? [] : [...(v.kind === 'members' ? v.ids : v.kind === 'member' ? [v.id] : []), ...of(v.people), ...(v.otherwise?.id ? [v.otherwise.id] : [])])
  return ['to', 'who', 'names', 'for', 'askWho', 'sendAs', 'people', 'by', 'whose'].flatMap(k => of(config[k]))
}
/** Percent that were set and do not add up. Everybody the same is 1 each. */
const sharesOff = (v: Give | undefined) => { if (v?.kind !== 'shared' || v.people === 'everyone' || v.people.every(p => p.share === 1)) return null; const sum = v.people.reduce((n, p) => n + p.share, 0); return sum === 100 ? null : sum }

export type Duration = { amount: number; unit: 'minutes' | 'hours' | 'days' | 'weeks' }
export const durationMs = (d: Duration | null | undefined) => (d ? Number(d.amount) * { minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 }[d.unit] : 0)

export const triggerDef = (type: string) => TRIGGERS.find(t => t.type === type) ?? TEAM_TRIGGERS.find(t => t.type === type)
export const stepDef = (type: string) => STEPS.find(s => s.type === type) ?? TEAM_STEPS.find(s => s.type === type)
/** When a new automation may text and email. Nobody wants a text at 2 AM. */
export const DAYTIME: NonNullable<WorkflowSettings['window']> = { start: '08:00', end: '20:00', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }
export const DEFAULT_WORKFLOW_SETTINGS: WorkflowSettings = { allowReentry: true, stopOnResponse: false, window: DAYTIME }

const defaults = (fields: ConfigField[]) => Object.fromEntries(fields.filter(f => f.default !== undefined).map(f => [f.key, structuredClone(f.default)]))
/** Visits every step, including the ones inside branches, top to bottom. */
export function eachStep(steps: WorkflowStep[], visit: (step: WorkflowStep, list: WorkflowStep[], index: number) => void) {
  steps.forEach((s, i) => { visit(s, steps, i); for (const b of s.branches ?? []) eachStep(b.steps, visit) })
}
/** Readable ids such as "ai_write_2", because they show up in merge tags. Never reused within a workflow. */
export function newStepId(graph: WorkflowGraph, type: string) {
  let max = 0
  eachStep(graph.steps, s => { const m = s.id.match(/^(.*)_(\d+)$/); if (m?.[1] === type) max = Math.max(max, Number(m[2])) })
  return `${type}_${max + 1}`
}
/** Who takes a path of "Wait for the call", and back. */
export const byResult = (ids: string[]): ConditionGroup => ({ match: 'all', conditions: [{ field: 'call.result', op: 'includes_any', value: ids }] })
export const resultsOf = (b: { filters?: ConditionGroup }): string[] => (b.filters?.conditions[0]?.value as string[] | undefined) ?? []
/** The step "Add task" for a call. It has an entry of its own where steps are picked, because that is what people look for. */
export const callTask = (graph: WorkflowGraph): WorkflowStep => { const step = newStep(graph, 'create_task'); return { ...step, config: { ...step.config, type: 'call', title: 'Call {{contact.name}}', due: { amount: 0, unit: 'days' } } } }
export const branchId = () => `b_${crypto.randomUUID().slice(0, 8)}`
export function newStep(graph: WorkflowGraph, type: string, team?: boolean): WorkflowStep {
  const def = stepDef(type)!
  const step: WorkflowStep = { id: newStepId(graph, type), type, config: defaults(fieldsOf(def, !!team)) }
  if (team === false && type === 'assign') step.config.to = { kind: 'member', id: FIRST_ID } satisfies Give
  if (def.branching === 'fixed') step.branches = def.fixedBranches!.map(b => ({ ...b, steps: [] }))
  if (def.branching === 'filters') step.branches = [{ id: branchId(), name: 'Path 1', filters: { match: 'all', conditions: [] }, steps: [] }, { id: 'none', name: 'Everyone else', steps: [] }]
  if (def.branching === 'results') step.branches = [{ id: branchId(), name: 'Reached', filters: byResult(['answered', 'meeting_booked', 'not_interested']), steps: [] }, { id: 'none', name: 'Not reached', steps: [] }]
  if (def.branching === 'described') step.branches = [{ id: branchId(), name: 'Yes', description: '', steps: [] }, { id: 'none', name: 'Not sure', steps: [] }]
  if (def.branching === 'percent') step.branches = [{ id: branchId(), name: 'Path A', percent: 50, steps: [] }, { id: branchId(), name: 'Path B', percent: 50, steps: [] }]
  return step
}
export const newTrigger = (type: string): WorkflowTrigger => ({ id: `t_${crypto.randomUUID().slice(0, 8)}`, type, config: defaults(triggerDef(type)!.config) })

/** Outputs of the steps that run before `stepId`, as merge tag fields. */
export function outputsBefore(graph: WorkflowGraph, stepId: string): FieldDef[] {
  const out: FieldDef[] = graph.triggers.some(t => triggerDef(t.type)?.scopes.includes('form')) ? [...formFields] : []
  let done = false
  eachStep(graph.steps, s => {
    if (s.id === stepId) done = true
    if (done) return
    const def = stepDef(s.type)
    const keys = s.type === 'ai_extract' ? ((s.config.fields ?? []) as { key: string; label: string }[]) : def?.outputs ?? []
    for (const k of keys) out.push({ path: `steps.${s.id}.${k.key}`, label: `${s.name || def?.label}: ${k.label || k.key}`, kind: 'text' })
  })
  return out
}

// ---- Emails in an automation ----

/** Every wording of an email step, A first. */
export const wordingsOf = ({ config: c }: WorkflowStep): Wording[] => [{ id: c.wordingId ?? 'a', subject: c.subject ?? '', html: c.html ?? '' }, ...((c.others ?? []) as Wording[])]
/** Puts them back into the step. Whoever comes first is wording A and keeps its own id. */
export function withWordings(step: WorkflowStep, [first = { id: 'a', subject: '', html: '' }, ...others]: Wording[]): WorkflowStep {
  const { wordingId: _id, others: _others, ...config } = step.config
  return { ...step, config: { ...config, subject: first.subject, html: first.html, ...(first.id !== 'a' && { wordingId: first.id }), ...(others.length && { others }) } }
}
export const wordingLetter = (i: number) => String.fromCharCode(65 + i)

/** In reading order. Named "Email 1", or by the step's own name. */
export function emailSteps(graph: WorkflowGraph): { step: WorkflowStep; number: number; name: string }[] {
  const out: { step: WorkflowStep; number: number; name: string }[] = []
  eachStep(graph.steps, step => { if (step.type === 'send_email') out.push({ step, number: out.length + 1, name: step.name || `Email ${out.length + 1}` }) })
  return out
}
/** It writes to a list of people: its emails go out a few at a time. */
export const emailsAList = (w: Pick<Workflow, 'settings' | 'draft'>) => !!w.settings.sending && emailSteps(w.draft).length > 0

/** Which emails somebody may have had on arriving at a step. `without`: the paths that lead there and bring none. */
type Had = { ids: Set<string>; always: boolean; without: Set<string> }
const join = (a: Had | null | undefined, b: Had | null | undefined): Had | null => (a && b ? { ids: a.ids.union(b.ids), always: a.always && b.always, without: a.without.union(b.without) } : a ?? b ?? null)
function arrivals(graph: WorkflowGraph) {
  const at = new Map<string, Had>(), jumps = new Map<string, Had>()
  /** `above`: every email that somebody who jumps ahead to a goal may have had, wherever they stood. Null is a path that ended. */
  const walk = (list: WorkflowStep[], start: Had | null, above: Set<string>): Had | null => {
    let had = start
    for (const step of list) {
      had = join(had, jumps.get(step.id))
      if (step.type === 'goal' && !step.disabled) had = { ids: above.union(had?.ids ?? new Set()), always: false, without: new Set(had?.without).add(step.name || 'Goal') }
      if (had) at.set(step.id, had)
      if (step.disabled) continue
      if (step.branches?.length) {
        // Walked even when nobody gets here from above, because someone may jump right into a path.
        const before = had, ends = step.branches.flatMap(b => { const end = walk(b.steps, before, above); return end ? [{ name: b.name, always: end.always, end, inside: [...end.without.difference(before?.without ?? new Set())] }] : [] })
        had = ends.reduce<Had | null>((all, e) => join(all, e.end), null)
        // A path without an email is only worth naming when another one does bring one.
        if (had && !before?.always && ends.some(e => e.always || e.inside.length)) had = { ...had, without: new Set(ends.filter(e => !e.always).flatMap(e => (e.inside.length ? e.inside : [e.name]))) }
        for (const b of step.branches) eachStep(b.steps, s => { if (s.type === 'send_email' && !s.disabled) above = new Set(above).add(s.id) })
      } else if (!had) continue
      else if (step.type === 'send_email') { had = { ids: new Set(had.ids).add(step.id), always: true, without: new Set() }; above = new Set(above).add(step.id) }
      else if (step.type === 'go_to') { jumps.set(step.config.stepId, join(jumps.get(step.config.stepId), had)!); had = null }
      else if (step.type === 'end' || step.type === 'delete_contact') had = null
    }
    return had
  }
  // A jump back brings its emails along, so it is walked again until nothing new turns up.
  const seen = () => JSON.stringify([...jumps].map(([id, h]) => [id, h.ids.size, h.always, h.without.size]))
  for (let last = ''; ;) { walk(graph.steps, { ids: new Set(), always: false, without: new Set() }, new Set()); const now = seen(); if (now === last) return at; last = now }
}
/** `ids`: emails that can come before this step. `always`: there is one on every way here. `without`: names of the paths that bring none. */
export function emailsBefore(graph: WorkflowGraph, stepId: string): { ids: string[]; always: boolean; without: string[] } {
  const had = arrivals(graph).get(stepId)
  return { ids: emailSteps(graph).map(e => e.step.id).filter(id => had?.ids.has(id)), always: !!had?.always, without: [...had?.without ?? []] }
}
/** An email from the person sets it off, so the very first email here already has one to answer. */
export const startsWithEmail = (graph: WorkflowGraph) => graph.triggers.some(t => (t.type === 'customer_replied' && t.config.channel === 'email') || (t.type === 'automation_event' && ['replied', 'interested', 'not_interested'].includes(t.config.what)))
/** What really happens: a reply with nothing to answer on any path is a new email. Undefined for a step made before there was a choice. */
export const threadOf = (graph: WorkflowGraph, step: WorkflowStep): 'reply' | 'new' | undefined => (step.config.thread === 'reply' && !emailsBefore(graph, step.id).ids.length && !startsWithEmail(graph) ? 'new' : step.config.thread)

/** Everything that comes after a step: what is inside it, the rest of its list and of the lists around it. Null when it is not in here. */
function rest(list: WorkflowStep[], id: string): WorkflowStep[] | null {
  for (const [i, step] of list.entries()) {
    if (step.id === id) return [...(step.branches ?? []).flatMap(b => b.steps), ...list.slice(i + 1)]
    for (const b of step.branches ?? []) { const inside = rest(b.steps, id); if (inside) return [...inside, ...list.slice(i + 1)] }
  }
  return null
}
const ONLY_EMAIL = ['send_email', 'wait', 'wait_reply', 'wait_call', 'wait_until', 'if_else', 'split', 'goal', 'go_to', 'drip', 'end']
/** Nothing after this step can reach someone who gets no email. */
export function onlyEmailsAhead(graph: WorkflowGraph, stepId: string) {
  const types = (list: WorkflowStep[]) => { const out = new Set<string>(); eachStep(list, s => { if (!s.disabled) out.add(s.type) }); return out }
  let ahead = types(rest(graph.steps, stepId) ?? [])
  if (ahead.has('go_to')) ahead = types(graph.steps)
  return [...ahead].every(type => ONLY_EMAIL.includes(type))
}

/** What became of the emails before a step, for conditions: emails.<step id>.opened and so on, in this run. */
export function emailFields(graph: WorkflowGraph, stepId: string): FieldDef[] {
  const { ids } = emailsBefore(graph, stepId)
  return emailSteps(graph).filter(e => ids.includes(e.step.id)).flatMap(({ step, name }) => ([['opened', 'They opened'], ['clicked', 'They clicked a link in'], ['answered', 'They replied to'], ['sent', 'They got']] as const).map(([key, what]): FieldDef => ({ path: `emails.${step.id}.${key}`, label: `${what} ${name}`, kind: 'checkbox', filterOnly: true })))
}

/** Said another way once it is about teammates. */
export const teamTitle = (s: WorkflowStep) => (s.type === 'wait_reply' && s.config.from === 'teammate' ? 'Wait for a teammate' : null)
const TASKS: Record<string, string> = { call: 'Call task', sms: 'Text task', email: 'Email task' }
const DID: Record<string, string> = { opened: 'open', clicked: 'click a link in', answered: 'reply to', sent: 'get' }
/** "Did they open Email 1?", when that is all an If / else asks. */
export function questionOf(step: WorkflowStep, emails: { step: WorkflowStep; name: string }[]): string | null {
  const asked = step.type === 'if_else' && step.branches?.length === 2 && step.branches[0].filters?.conditions.length === 1 ? step.branches[0].filters.conditions[0] : null
  const [, id, what] = (asked?.op === 'is_true' && /^emails\.(.+)\.(opened|clicked|answered|sent)$/.exec(asked.field)) || [], email = emails.find(e => e.step.id === id)
  return email ? `Did they ${DID[what!]} ${email.name}?` : null
}
/** What a step is called on its card: its own name, or "Email 2", "Call task", "Did they open Email 1?". */
export const titleOfStep = (step: WorkflowStep, emails: { step: WorkflowStep; name: string }[]): string =>
  step.name || (emails.find(e => e.step.id === step.id)?.name ?? teamTitle(step) ?? (step.type === 'create_task' ? TASKS[step.config.type] : questionOf(step, emails)) ?? stepDef(step.type)?.label ?? step.type)

export type EmailIn = { id?: string; /** Days after the email before it. Ignored for the first one. */ waitDays: number; /** Left out, one without a subject is a reply. */ thread?: 'reply' | 'new'; wordings: { id?: string; subject: string; html: string }[] }
/** Emails with days between them, as steps. For ready-made ones, AI, samples, an import from Instantly and tests. */
export function fromEmails(emails: EmailIn[]): WorkflowStep[] {
  const steps: WorkflowStep[] = [], add = (type: string, id?: string) => { const step = newStep({ triggers: [], steps }, type); if (id) step.id = id; steps.push(step); return step }
  emails.forEach((e, i) => {
    if (i && e.waitDays > 0) add('wait').config.duration = { amount: e.waitDays, unit: 'days' } satisfies Duration
    const step = add('send_email', e.id)
    Object.assign(step.config, withWordings(step, e.wordings.map((w, n) => ({ id: w.id ?? wordingLetter(n).toLowerCase(), subject: w.subject, html: w.html }))).config, { thread: e.thread ?? (i && !e.wordings.some(w => w.subject.trim()) ? 'reply' : 'new') })
  })
  return steps
}

// ---- What is missing ----

/** One click that puts it right. */
export type Fix = { label: string; settings?: SettingsPatch; step?: { id: string; config: Record<string, unknown> } }
/**
 * `tab`: where to look, when it is not about a step or a trigger. `at`: the settings it is about, its own or those of your business.
 * `need`: what it is waiting for, from shared/needs.ts. `link`: where that is put right, when it is another place than the usual one.
 */
export type Problem = { message: string; stepId?: string; triggerId?: string; tab?: 'steps' | 'people' | 'settings' | 'mailboxes'; at?: 'tracking' | 'business'; need?: UseKey | NeedKey; link?: string; fix?: Fix }
const blank = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && 'conditions' in v! && !(v as ConditionGroup).conditions.length) || (typeof v === 'object' && 'amount' in v! && !(Number((v as Duration).amount) > 0)) || (typeof v === 'object' && 'kind' in v! && noOne(v as Give))
export const conditionsOf = (f: ConfigField) => [f.when ?? []].flat()
export const visible = (f: ConfigField, config: Record<string, any>) => conditionsOf(f).every(w => (w.is === 'some' ? !blank(config[w.key]) : w.is.includes(config[w.key])))
/** Pictures count: some emails are only one. */
const noText = (html: string) => !/<img/i.test(html) && !html.replace(/<[^>]*>|&nbsp;/g, '').trim()
/** A condition without a value fits everyone or nobody, depending on its operator. Never what was meant. */
export const unfinished = (group: ConditionGroup | undefined) => !!group?.conditions.some(c => !NO_VALUE_OPERATORS.includes(c.op) && blank(c.value))
function missing(fields: ConfigField[], config: Record<string, any>) { return fields.filter(f => f.required && visible(f, config) && blank(config[f.key])).map(f => f.label) }

/** What is missing in the steps. What depends on settings, people and mailboxes is in server/workflows/check.ts. */
export function findProblems(graph: WorkflowGraph): Problem[] {
  const out: Problem[] = []
  if (!graph.steps.length) out.push({ message: 'Add at least one step' })
  for (const t of graph.triggers) {
    const def = triggerDef(t.type)
    if (!def) out.push({ triggerId: t.id, message: `Unknown trigger "${t.type}"` })
    else for (const label of missing(def.config, t.config)) out.push({ triggerId: t.id, message: `${def.label}: "${label}" is empty` })
    if (unfinished(t.filters)) out.push({ triggerId: t.id, message: `${def?.label}: a condition has no value yet` })
  }
  const ids = new Set<string>(), emails = emailSteps(graph)
  // A schedule without a list starts with nobody in it, so there is no one to text or tag.
  let nobody = graph.triggers.length > 0 && graph.triggers.every(t => t.type === 'schedule' && !t.config.smartListId)
  eachStep(graph.steps, s => { if (ids.has(s.id)) out.push({ stepId: s.id, message: `Two steps share the id ${s.id}` }); ids.add(s.id) })
  eachStep(graph.steps, s => {
    if (s.disabled) return
    const def = stepDef(s.type)
    const name = s.name || teamTitle(s) || def?.label
    if (!def) return void out.push({ stepId: s.id, message: `Unknown step "${s.type}"` })
    if (s.type === 'create_contact' && s.config.switch) nobody = false
    if (nobody && def.needs?.includes('contact')) out.push({ stepId: s.id, message: `${name}: needs a contact. Pick a list on the schedule, or add "Find or add contact" first` })
    if (s.type === 'send_email') {
      const all = wordingsOf(s), email = emails.find(e => e.step === s)!.name, needsSubject = threadOf(graph, s) !== 'reply'
      all.forEach((w, i) => { const which = `${email}${all.length > 1 ? `, wording ${wordingLetter(i)},` : ''}`; if (needsSubject && !w.subject.trim()) out.push({ stepId: s.id, message: `${which} has no subject` }); if (noText(w.html)) out.push({ stepId: s.id, message: `${which} has no text` }) })
    } else for (const label of missing(def.config, s.config)) out.push({ stepId: s.id, message: `${name}: "${label}" is empty` })
    for (const f of TEAM_FIELDS[s.type] ?? []) if (s.config[f.key] != null && f.input !== 'toggle' && f.input !== 'people' && visible(f, s.config) && blank(s.config[f.key])) out.push({ stepId: s.id, message: `${name}: "${f.label}" is empty` })
    if (s.type === 'assign' && sharesOff(s.config.to) != null) out.push({ stepId: s.id, message: `${name}: the shares add up to ${sharesOff(s.config.to)}, not to 100` })
    if (unfinished(s.config.filters)) out.push({ stepId: s.id, message: `${name}: a condition has no value yet` })
    if (def.branching !== 'results') for (const b of s.branches ?? []) if (unfinished(b.filters)) out.push({ stepId: s.id, message: `${name}: a condition in "${b.name}" has no value yet` })
    if (s.type === 'go_to' && s.config.stepId && !ids.has(s.config.stepId)) out.push({ stepId: s.id, message: `${name}: the step it jumps to was deleted` })
    if (s.type === 'ai_extract' && s.config.fields?.some((f: ExtractField) => !f.key?.trim())) out.push({ stepId: s.id, message: `${name}: every detail needs a name` })
    if (def.branching && !(s.branches?.length)) out.push({ stepId: s.id, message: `${name}: has no paths` })
    if (def.branching === 'filters' || def.branching === 'results') for (const b of s.branches?.slice(0, -1) ?? []) if (!b.filters?.conditions.length || (def.branching === 'results' && !resultsOf(b).length)) out.push({ stepId: s.id, message: `${name}: say who goes to "${b.name}"` })
    if (def.branching === 'described') for (const b of s.branches?.slice(0, -1) ?? []) if (!b.description?.trim()) out.push({ stepId: s.id, message: `${name}: describe when to pick "${b.name}"` })
    if (def.branching === 'percent' && s.branches?.reduce((n, b) => n + (b.percent ?? 0), 0) !== 100) out.push({ stepId: s.id, message: `${name}: the paths must add up to 100%` })
  })
  return out
}
