import type { ConditionGroup, DayKey, SettingsPatch, WorkflowGraph, WorkflowStep, WorkflowTrigger } from './types.ts'
import { DEFAULT_WORKFLOW_SETTINGS, fromEmails, newStep, newTrigger } from './workflows.ts'

/** `list`: for a list of people, so it gets what fits emails to one. `more`: not among the first few. */
export type WorkflowTemplate = { key: string; name: string; description: string; icon: string; graph: WorkflowGraph; settings: SettingsPatch; list?: true; more?: true }

const on = (type: string, config: Record<string, any> = {}, filters?: ConditionGroup, id = 't_1'): WorkflowTrigger => { const t = newTrigger(type); return { ...t, id, config: { ...t.config, ...config }, ...(filters && { filters }) } }
/** A step with its default settings filled in. `paths` holds the steps inside each branch, in the order of the branches. */
const step = (id: string, config: Record<string, any> = {}, more: { name?: string; paths?: WorkflowStep[][] } = {}): WorkflowStep => {
  const s = newStep({ triggers: [], steps: [] }, id.replace(/_\d+$/, ''))
  return { ...s, id, config: { ...s.config, ...config }, ...(more.name && { name: more.name }), ...(s.branches && { branches: s.branches.map((b, i) => ({ ...b, steps: more.paths?.[i] ?? [] })) }) }
}
const EVERY_DAY: DayKey[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const settings = (more: SettingsPatch = {}): SettingsPatch => ({ ...DEFAULT_WORKFLOW_SETTINGS, ...more })
const days = (amount: number) => ({ amount, unit: 'days' }), hours = (amount: number) => ({ amount, unit: 'hours' }), minutes = (amount: number) => ({ amount, unit: 'minutes' })

/** One email as [days after the one before, subject, paragraphs]. Without a subject it is a reply in the same thread. */
const emails = (...all: [days: number, subject: string, ...paragraphs: string[]][]) => fromEmails(all.map(([waitDays, subject, ...lines]) => ({ waitDays, thread: subject ? 'new' : 'reply', wordings: [{ subject, html: ['Hi {{contact.first_name | there}},', ...lines].map(l => `<p>${l}</p>`).join('') }] })))
const list = (steps: WorkflowStep[]): Pick<WorkflowTemplate, 'graph' | 'list'> => ({ list: true, graph: { triggers: [], steps } })
/** For people who know the owner: customers are not left out, and it comes from the mailbox they know. */
const KNOWN: SettingsPatch = { sending: { includeCustomers: true, includeBusy: true, stopForCompany: false }, email: { mailboxes: [], textOnly: 'off' } }

/** Only with a team. */
export const TEAM_TEMPLATES: WorkflowTemplate[] = [
  {
    key: 'share_out', name: 'Share out new leads', icon: 'user-check', description: 'Answer within 5 minutes, or the next one gets it',
    settings: settings({ allowReentry: false }),
    graph: {
      triggers: [on('contact_created', {}, { match: 'all', conditions: [{ field: 'contact.type', op: 'includes_any', value: ['lead'] }] })],
      steps: [
        step('assign_1'),
        step('notify_me_1', { to: { kind: 'assigned' }, mail: true, title: 'New lead: {{contact.name}}', body: 'Answer within 5 minutes, or somebody else gets them.' }),
        { ...step('wait_reply_1', { from: 'teammate', timeout: minutes(5) }), branches: [
          { id: 'replied', name: 'Answered', steps: [] },
          { id: 'timeout', name: 'No answer', steps: [
            step('assign_2', { onlyFree: false }, { name: 'Give them to the next one' }),
            step('notify_me_2', { to: { kind: 'assigned' }, mail: true, title: '{{contact.name}} is yours now', body: 'Nobody answered within 5 minutes.' }),
          ] },
        ] },
      ],
    },
  },
]
/** Ready-made automations to start from. Whatever only the owner can know is left empty or in [square brackets], so it cannot be turned on without it. */
export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    key: 'cold_email', name: 'Cold email, 3 steps', icon: 'mail', description: 'Intro, follow-up, last note', settings: {},
    ...list(emails(
      [0, 'Question about {{contact.company_name | your team}}', 'I came across {{contact.company_name | your company}} and noticed [something specific about them].', 'We help [who you help] [the result you get them]. For [a customer like them], that meant [a number or an outcome].', 'Would it be worth a short call next week to see if the same would work for you?'],
      [3, '', 'I know things get buried, so here is the short version: [the result you get them, in one sentence].', 'Want me to send over a quick example?'],
      [5, '', 'Last email from me. If [the problem you solve] is not on your list right now, no problem at all.', 'If it is, just reply "yes" and I will send a couple of times.'],
    )),
  },
  {
    key: 'cold_calls', name: 'Cold email and calls', icon: 'phone', description: 'Two emails, then a call if they opened',
    // Opens can only be counted in emails with formatting.
    settings: { email: { trackOpens: true, textOnly: 'off' } },
    ...list([
      ...emails(
        [0, 'Question about {{contact.company_name | your team}}', 'I noticed [something specific about them], and wondered how you handle [the problem you solve] today.', 'We help [who you help] [the result you get them]. Is that something you are looking at this year?'],
        [3, '', 'One example, because it says more than I can: [a customer like them] went from [before] to [after].', 'Would ten minutes on the phone make sense?'],
      ),
      step('wait_2', { mode: 'duration', duration: days(2) }),
      { ...step('if_else_1', {}, { name: 'Did they open an email?' }), branches: [
        { id: 'b_yes', name: 'Yes', filters: { match: 'any', conditions: [{ field: 'emails.send_email_1.opened', op: 'is_true' }, { field: 'emails.send_email_2.opened', op: 'is_true' }] }, steps: [step('create_task_1', { title: 'Call {{contact.name}} at {{contact.company_name | their company}}', description: 'They opened your emails and did not reply.', type: 'call', due: days(1) })] },
        { id: 'none', name: 'No', steps: [] },
      ] },
    ]),
  },
  {
    key: 'new_lead', name: 'New lead greeting', icon: 'message-square',
    description: 'A text within a minute',
    settings: settings({ allowReentry: false, stopOnResponse: true }),
    graph: {
      // People who wrote first are in a conversation already.
      triggers: [on('contact_created', {}, { match: 'all', conditions: [{ field: 'contact.type', op: 'includes_any', value: ['lead'] }, { field: 'contact.last_inbound_at', op: 'is_empty' }] })],
      steps: [
        step('send_sms_1', { body: 'Hi {{contact.first_name | there}}, this is {{user.first_name}}. Thanks for your interest! What can I help you with?' }, { name: 'Say hello' }),
        step('wait_1', { mode: 'duration', duration: days(1) }),
        step('send_sms_2', { body: 'Hi {{contact.first_name | there}}, just checking in. Do you have a few minutes for a quick call this week?' }, { name: 'First follow-up' }),
        step('wait_2', { mode: 'duration', duration: days(3) }),
        step('send_sms_3', { body: 'Hi {{contact.first_name | there}}, I do not want to bother you, so this is my last note for now. Text me any time if you want to pick this up.' }, { name: 'Last follow-up' }),
        step('wait_reply_1', { timeout: days(2) }, { paths: [[], [step('create_task_1', { title: 'Call {{contact.name}}', description: 'They have not replied to three texts.', type: 'call' })]] }),
      ],
    },
  },
  {
    key: 'appointment_reminders', name: 'Booking reminders', icon: 'calendar-check',
    description: 'A day and an hour before',
    settings: settings({ window: null }),
    graph: {
      triggers: [on('appointment_booked'), on('appointment_moved', {}, undefined, 't_2')],
      steps: [
        step('send_sms_1', { body: 'Hi {{contact.first_name | there}}, you are booked with {{user.first_name}} for {{appointment.only_start_date}} at {{appointment.only_start_time}}. Reply here if you need to change it.' }, { name: 'Confirm the time' }),
        step('wait_1', { mode: 'appointment', direction: 'before', offset: days(1), ifPassed: 'skip' }),
        step('send_sms_2', { body: 'Hi {{contact.first_name | there}}, a reminder that we meet tomorrow at {{appointment.only_start_time}}. Does that still work?' }, { name: 'Day before' }),
        step('wait_2', { mode: 'appointment', direction: 'before', offset: hours(1), ifPassed: 'skip' }),
        step('send_sms_3', { body: 'See you at {{appointment.only_start_time}}, {{contact.first_name | there}}!' }, { name: 'Hour before' }),
      ],
    },
  },
  {
    key: 'campaign_answers', name: 'Answer campaign replies', icon: 'message-square-reply', description: 'AI drafts, you approve',
    settings: settings({ window: null }),
    graph: {
      triggers: [on('automation_event', { what: 'replied' })],
      steps: [
        step('ai_write_1', { prompt: 'They replied to one of my emails. Write my answer in at most 80 words, without a greeting line longer than their first name and without a signature.\nIf they are interested or ask something, answer it and offer a short call. If they say not now, thank them and say when I will write again. If they are the wrong person, ask who is the right one. If they say no, thank them in one friendly sentence.\nIf you do not know something, say I will check and get back to them.', maxWords: 100 }, { name: 'Draft an answer' }),
        step('send_email_1', { thread: 'reply', html: '<p>{{steps.ai_write_1.text}}</p>', approve: true }, { name: 'Send it after my yes' }),
      ],
    },
  },
  {
    key: 'win_back', name: 'Win back old customers', icon: 'tag', description: 'One email and an offer', settings: KNOWN,
    ...list(emails(
      [0, 'Checking in', 'It has been a while since we worked together on [what you did for them]. How has it been going since?', 'If anything about it could be better, I would like to hear it.'],
      [5, '', 'One more thing: for people we worked with before, I have [your offer] until [the last day].', 'Want me to set it up for you?'],
    )),
  },
  {
    more: true, key: 'ai_reply', name: 'AI reply to new texts', icon: 'sparkles',
    description: 'AI drafts, you approve each one',
    settings: settings({ window: null }),
    graph: {
      triggers: [on('customer_replied', { channel: 'sms' })],
      steps: [
        step('wait_1', { mode: 'duration', duration: minutes(1) }, { name: 'Let them finish typing' }),
        step('ai_write_1', { prompt: 'Write a text that answers their last message. Keep it short and friendly, answer the question first, and ask at most one question back. If you do not know something, say I will check and get back to them.', maxWords: 60 }, { name: 'Draft a reply' }),
        step('send_sms_1', { body: '{{steps.ai_write_1.text}}', approve: true }, { name: 'Send it after my yes' }),
      ],
    },
  },
  {
    more: true, key: 'email_sequence', name: 'Follow-up emails', icon: 'mail',
    description: 'Three emails to people who asked before', settings: KNOWN,
    ...list(emails(
      [0, 'Quick question', 'You asked about working with us a while ago, and I wanted to check whether that is still on your mind.', 'What would help you most right now?'],
      [3, '', 'If it is easier to talk it through, tell me a day that suits you and I will call.', 'And if someone else looks after this now, who should I ask?'],
      [4, '', 'I do not want to fill up your inbox, so this is my last note for now. Just reply whenever it suits you and we pick it up from there.'],
    )),
  },
  {
    more: true, key: 'no_answer', name: 'Quote without a reply', icon: 'mail-open',
    description: 'Three nudges, each with a new reason', settings: KNOWN,
    ...list(emails(
      [0, 'Next step on [the quote]', 'Did you get a chance to look at [the quote] I sent? Happy to go through it or change anything that does not fit.'],
      [3, '', 'One thing I forgot to mention: [something useful that was not in the quote].', 'Does the timing still work on your side?'],
      [6, '', 'I do not want to keep filling your inbox. Should I keep this open for you, or close it for now?', 'Either answer is fine.'],
    )),
  },
  {
    more: true, key: 'no_show', name: 'No-show follow-up', icon: 'calendar-x',
    description: 'Checks in and offers a new time',
    settings: settings(),
    graph: {
      triggers: [on('appointment_status', { status: 'no_show' })],
      steps: [
        step('send_sms_1', { body: 'Hi {{contact.first_name | there}}, sorry we missed each other today. Is everything okay? Happy to find another time.' }, { name: 'Check in' }),
        step('wait_reply_1', { timeout: days(2) }, { paths: [
          [step('notify_me_1', { title: '{{contact.name}} replied after a missed appointment', body: '{{steps.wait_reply_1.body}}' })],
          [step('send_sms_2', { body: 'Hi {{contact.first_name | there}}, would you still like to meet? Tell me a day that suits you and I will set it up.' }, { name: 'Offer a new time' })],
        ] }),
      ],
    },
  },
  {
    more: true, key: 'missed_call', name: 'Missed call text back', icon: 'phone-missed',
    description: 'Texts at once, reminds you to call',
    settings: settings({ window: { start: '07:00', end: '21:00', days: EVERY_DAY } }),
    graph: {
      triggers: [on('call_ended', { direction: 'in', status: 'missed' })],
      steps: [
        step('send_sms_1', { body: 'Hi, this is {{user.first_name}}. Sorry I missed your call. How can I help? You can text me right here.' }, { name: 'Text back' }),
        step('wait_reply_1', { timeout: hours(4) }, { paths: [
          [step('notify_me_1', { title: '{{contact.name}} replied to your missed call text', body: '{{steps.wait_reply_1.body}}' })],
          [step('create_task_1', { title: 'Call back {{contact.name}}', type: 'call', due: hours(1), priority: 'high' })],
        ] }),
      ],
    },
  },
  {
    more: true, key: 'stuck_deal', name: 'Stuck opportunity nudge', icon: 'hourglass',
    description: 'AI drafts a check-in after a quiet week',
    settings: settings({ window: { start: '09:00', end: '18:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] } }),
    graph: {
      triggers: [on('stale_opportunity', { days: 7 })],
      steps: [
        step('ai_write_1', { prompt: 'Write a friendly check-in text about "{{opportunity.name}}", which has gone quiet. Refer to the last thing we talked about if there is one, and ask one easy question that moves it forward. No pressure.', maxWords: 50 }, { name: 'Draft a check-in' }),
        step('send_sms_1', { body: '{{steps.ai_write_1.text}}', approve: true }, { name: 'Send it after my yes' }),
        step('wait_reply_1', { timeout: days(3) }, { paths: [[], [step('create_task_1', { title: 'Call {{contact.name}} about {{opportunity.name}}', type: 'call' })]] }),
      ],
    },
  },
  {
    more: true, key: 'won_deal', name: 'Thank you and review after a win', icon: 'trophy',
    description: 'Says thanks, asks for a review later',
    settings: settings(),
    graph: {
      triggers: [on('status_changed', { status: 'won' })],
      steps: [
        step('send_sms_1', { body: 'Hi {{contact.first_name | there}}, thank you for choosing to work with us. I am looking forward to it! Text me any time if you need something.' }, { name: 'Say thank you' }),
        step('wait_1', { mode: 'duration', duration: days(7) }),
        step('send_sms_2', { body: '' }, { name: 'Ask for a review, with your link' }),
      ],
    },
  },
  {
    more: true, key: 'birthday', name: 'Birthday note', icon: 'cake',
    description: 'A warm text in the morning',
    settings: settings(),
    graph: {
      triggers: [on('birthday', { daysBefore: 0, time: '09:30' })],
      steps: [step('send_sms_1', { body: 'Happy birthday, {{contact.first_name | there}}! Hope you have a great day. {{user.first_name}}' }, { name: 'Send birthday wishes' })],
    },
  },
]
