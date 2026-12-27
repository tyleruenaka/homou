import type { Measure, Query, Widget } from './metrics.ts'

export type DashboardTemplate = { key: string; name: string; description: string; icon: string; range: string; widgets: Omit<Widget, 'id'>[] }

const m = (...keys: string[]): Measure[] => keys.map(metric => ({ metric }))
const number = (title: string, source: string, metric: string, more: Partial<Query> = {}): Omit<Widget, 'id'> => ({ title, type: 'number', w: 3, h: 2, query: { source, measures: m(metric), ...more } })
const over = { groupBy: { field: 'date' } }
const cold = { filters: { match: 'all' as const, conditions: [{ field: 'email.kind', op: 'includes_any' as const, value: ['campaign'] }] } }
const fromCold = { filters: { match: 'all' as const, conditions: [{ field: 'result.list', op: 'is_true' as const }] } }

/** Starting points. Four numbers on top, then how things went over time, then what is behind them. */
export const DASHBOARD_TEMPLATES: DashboardTemplate[] = [
  {
    key: 'sales', name: 'Sales', description: 'What you won, what is open, and where deals come from or get stuck', icon: 'trophy', range: '90d',
    widgets: [
      number('Won', 'opportunities', 'won_value'), number('Win rate', 'opportunities', 'win_rate'), number('Open pipeline', 'opportunities', 'open_value'), number('Time to win', 'opportunities', 'days_to_win'),
      { title: 'Won over time', type: 'bar', w: 8, h: 5, query: { source: 'opportunities', measures: m('won_value'), ...over } },
      { title: 'Why opportunities were lost', type: 'bar', w: 4, h: 5, query: { source: 'opportunities', measures: m('lost'), groupBy: { field: 'opportunity.lost_reason' }, limit: 6 } },
      { title: 'How far new opportunities got', type: 'funnel', w: 6, h: 6, query: { source: 'opportunities', measures: m('new'), groupBy: { field: 'opportunity.stages_reached' } } },
      { title: 'Where they come from', type: 'table', w: 6, h: 6, query: { source: 'opportunities', measures: m('new', 'won', 'won_value', 'win_rate'), groupBy: { field: 'opportunity.lead_source' } } },
      { title: 'Open right now, by stage', type: 'table', w: 12, h: 6, query: { source: 'opportunities', measures: m('open', 'open_value', 'forecast'), groupBy: { field: 'opportunity.stage_id' } } },
    ],
  },
  {
    key: 'cold_email', name: 'Cold email', description: 'Sends, opens, replies and good replies, per automation, email and mailbox', icon: 'send', range: '30d',
    widgets: [
      number('Emails sent', 'emails', 'sent', cold), number('Open rate', 'emails', 'open_rate', cold), number('Reply rate', 'emails', 'reply_rate', cold), number('Good replies', 'emails', 'positive', cold),
      number('Opportunities', 'automation_results', 'opportunities', fromCold), number('Meetings', 'automation_results', 'meetings', fromCold), number('Won', 'automation_results', 'won', fromCold), number('Won value', 'automation_results', 'won_value', fromCold),
      { title: 'Sent over time', type: 'bar', w: 6, h: 5, query: { source: 'emails', measures: m('sent'), ...over, ...cold } },
      { title: 'Opened and replied', type: 'line', w: 6, h: 5, query: { source: 'emails', measures: m('opened', 'replied', 'positive'), ...over, ...cold } },
      { title: 'Email campaigns', type: 'table', w: 12, h: 5, query: { source: 'emails', measures: m('contacted', 'sent', 'open_rate', 'reply_rate', 'positive_rate', 'bounce_rate'), groupBy: { field: 'email.workflow_id' }, ...cold } },
      { title: 'From first email to good reply', type: 'funnel', w: 4, h: 5, query: { source: 'emails', measures: m('contacted', 'opened', 'replied', 'positive'), ...cold } },
      { title: 'Reply rate per email', type: 'bar', w: 4, h: 5, query: { source: 'emails', measures: m('reply_rate'), groupBy: { field: 'email.step' }, ...cold } },
      { title: 'Mailboxes', type: 'table', w: 4, h: 5, query: { source: 'emails', measures: m('sent', 'reply_rate', 'bounce_rate'), groupBy: { field: 'email.mailbox_id' }, ...cold } },
    ],
  },
  {
    key: 'automations', name: 'Automations', description: 'What your automations did, for how many people, and which steps go wrong', icon: 'zap', range: '30d',
    widgets: [
      number('Automation runs', 'workflow_runs', 'runs'), number('People reached', 'workflow_runs', 'people'), number('Steps done', 'workflow_steps', 'done'), number('Steps failed', 'workflow_steps', 'failed'),
      { title: 'Runs over time', type: 'bar', w: 8, h: 5, query: { source: 'workflow_runs', measures: m('runs'), ...over, splitBy: 'run.status' } },
      { title: 'What they did', type: 'bar', w: 4, h: 5, query: { source: 'workflow_steps', measures: m('done'), groupBy: { field: 'step.type' }, limit: 6 } },
      { title: 'Automations', type: 'table', w: 6, h: 6, query: { source: 'workflow_runs', measures: m('runs', 'people', 'finished', 'going', 'failed'), groupBy: { field: 'run.workflow_id' } } },
      { title: 'Steps that fail most', type: 'table', w: 6, h: 6, query: { source: 'workflow_steps', measures: m('failed', 'failure_rate', 'done'), groupBy: { field: 'step.name' }, limit: 10 } },
    ],
  },
  {
    key: 'agents', name: 'Team of agents', description: 'What each AI agent did, what it cost, and how often you said yes', icon: 'bot', range: '30d',
    widgets: [
      number('Agent runs', 'ai_runs', 'agent_runs'), number('Messages they sent', 'messages', 'sent', { filters: { match: 'all', conditions: [{ field: 'message.sent_by', op: 'includes_any', value: ['agent'] }] } }), number('Share you approved', 'approvals', 'approval_rate'), number('Worth at API prices', 'ai_runs', 'value'),
      { title: 'Runs per agent', type: 'bar', w: 8, h: 5, query: { source: 'ai_runs', measures: m('agent_runs'), ...over, splitBy: 'ai.agent_id' } },
      { title: 'What you said to their requests', type: 'pie', w: 4, h: 5, query: { source: 'approvals', measures: m('asked'), groupBy: { field: 'approval.status' } } },
      { title: 'Agents', type: 'table', w: 6, h: 5, query: { source: 'ai_runs', measures: m('agent_runs', 'people', 'failed', 'value'), groupBy: { field: 'ai.agent_id' }, filters: { match: 'all', conditions: [{ field: 'ai.kind', op: 'includes_any', value: ['agent'] }] } } },
      { title: 'What they asked to do', type: 'table', w: 6, h: 5, query: { source: 'approvals', measures: m('asked', 'approved', 'denied'), groupBy: { field: 'approval.action' } } },
    ],
  },
  {
    key: 'calls', name: 'Calls and meetings', description: 'Answered and missed calls, when people call, and who shows up', icon: 'phone', range: '30d',
    widgets: [
      number('Calls answered', 'calls', 'answered'), number('Calls missed', 'calls', 'missed'), number('Appointments', 'appointments', 'appointments'), number('Show rate', 'appointments', 'show_rate'),
      { title: 'Calls over time', type: 'bar', w: 8, h: 5, stacked: true, query: { source: 'calls', measures: m('answered', 'missed'), ...over } },
      { title: 'How meetings turned out', type: 'pie', w: 4, h: 5, query: { source: 'appointments', measures: m('appointments'), groupBy: { field: 'appointment.status' } } },
      { title: 'When calls are missed', type: 'bar', w: 6, h: 5, query: { source: 'calls', measures: m('missed'), groupBy: { field: 'date', by: 'hour' } } },
      { title: 'Calendars', type: 'table', w: 6, h: 5, query: { source: 'appointments', measures: m('appointments', 'showed', 'no_show', 'cancelled', 'show_rate'), groupBy: { field: 'appointment.calendar_id' } } },
    ],
  },
]
/** What each of them did and won, side by side. Also on the overview, as soon as there is a team. */
export const TEAMMATES: Query = { source: 'team', measures: m('calls', 'texts', 'emails', 'answers', 'reply_time', 'meetings', 'won', 'won_value'), groupBy: { field: 'team.member_id' }, limit: 200 }
/** Only offered with a team. */
export const TEAM_TEMPLATE: DashboardTemplate = {
  key: 'team', name: 'Team', description: 'What each teammate did and won: calls, texts, emails, answers, meetings and money', icon: 'users', range: '30d',
  widgets: [
    number('Answers', 'team', 'answers'), number('Usual reply time', 'team', 'reply_time'), number('Meetings', 'team', 'meetings'), number('Won', 'team', 'won_value'),
    { title: 'Teammates', type: 'table', w: 12, h: 5, query: TEAMMATES },
    { title: 'Won value per teammate', type: 'bar', w: 6, h: 5, query: { source: 'team', measures: m('won_value'), groupBy: { field: 'team.member_id' }, limit: 10 } },
    { title: 'Answers over time', type: 'bar', w: 6, h: 5, query: { source: 'team', measures: m('answers'), ...over, splitBy: 'team.member_id' } },
  ],
}
