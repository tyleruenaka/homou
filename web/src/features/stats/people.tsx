import type { AutomationStats } from '@shared/campaigns'
import type { TeammateStats } from '@shared/metrics'
import { Link } from 'react-router'
import { PersonAvatar, PersonName } from '@/components/app/person'
import { Stats } from '@/features/reports/parts'
import { percent } from '@/features/workflows/email-text'
import { money, plural } from '@/lib/format'
import { Both, Count, countChange, people, StepTable, Tile } from './parts'

/** What came of the whole automation, whatever it did for them. */
export function PeopleTiles({ stats: { people: now, previous, now: state }, currency }: { stats: AutomationStats; currency: string }) {
  const change = (key: 'people' | 'answered' | 'interested' | 'meetings' | 'won') => (previous ? countChange(now[key], previous[key]) : null)
  // With dates, the ones who started and the ones who answered are different people.
  const share = (n: number) => { const p = previous || n > now.reached ? null : percent(n, now.reached); return p ? `${p} of ${plural(now.reached, 'person', 'people')}` : now.reached ? 'in this time' : 'Nobody reached yet' }
  // What was won in this time may have been added long before.
  const added = plural(now.opportunities, previous ? 'new opportunity' : 'opportunity', previous ? 'new opportunities' : 'opportunities')
  const worth = previous ? [now.won > 0 && money(now.wonCents, currency), now.opportunities > 0 && `${added}, ${money(now.opportunityCents, currency)}`].filter(Boolean).join(', ') || 'in this time' : now.opportunities ? `${money(now.wonCents, currency)} of ${added}, ${money(now.opportunityCents, currency)}` : 'No opportunities yet'
  return (
    <Stats className="grid-cols-2 @xl:grid-cols-[1.4fr_1fr_1fr_1fr_1.4fr] [&>:first-child]:col-span-2 @xl:[&>:first-child]:col-span-1 [&>:last-child:nth-child(odd)]:col-span-1!">
      <Tile label="People" value={now.people.toLocaleString()} change={change('people')} explain="Everyone who started. Below it is where all of them are right now, whatever dates you pick. Tests are left out."
        note={`${state.going.toLocaleString()} in it now, ${state.waiting.toLocaleString()} waiting, ${(state.over - state.leftOut).toLocaleString()} through${state.leftOut ? `, ${state.leftOut.toLocaleString()} left out` : ''}`} />
      <Tile label="Replied" value={now.answered.toLocaleString()} note={share(now.answered)} change={change('answered')} explain="People who wrote back, texted back, called you, or picked up when you called them for one of its tasks. By the day of the first time. Whoever still waits for their turn is not in the percent." />
      <Tile label="Interested" value={now.interested.toLocaleString()} note={share(now.interested)} change={change('interested')} explain="People with the label Interested, Wants to meet or Has a question, set by a rule, by AI or by you. By the day of the label." />
      <Tile label="Meetings" value={now.meetings.toLocaleString()} note={now.meetings === 1 ? 'person booked' : 'people booked'} change={change('meetings')} explain="People who booked an appointment after this was the last to reach them, for 90 days. Cancelled ones do not count." />
      <Tile label="Won" value={now.won.toLocaleString()} note={worth} change={change('won')} explain="People whose opportunity was won after this was the last to reach them, by the day it was won. Automations that email a list are only compared with each other, so a reminder never takes a win from them." />
    </Stats>
  )
}
export const FailedLine = ({ id, failed }: { id: string; failed: number }) => (failed ? <p className="text-[13px]"><span className="text-destructive">{people(failed)} stopped because a step failed.</span> <Link to={`/workflows/${id}?tab=people&show=failed`} className="rounded text-brand underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">Show them</Link></p> : null)

/** The same people by whose they are, and what went out in the name of each teammate. */
export function ByTeammate({ rows, currency }: { rows: TeammateStats[]; currency: string }) {
  return (
    <StepTable title="By teammate" explain="People in this automation by whose they are now." first="Teammate" wide={false}
      columns={[
        { label: 'People', explain: 'Their people who started.', cell: (r: TeammateStats) => <Count n={r.people} /> }, { label: 'Replied', explain: 'How many of them replied, by the day of the first time.', cell: r => <Both n={r.answered} of={r.people} /> },
        { label: 'Meetings', explain: 'How many of them booked an appointment after this was the last to reach them.', cell: r => <Count n={r.meetings} /> }, { label: 'Won', explain: 'How many of them had an opportunity that was won after this was the last to reach them.', cell: r => <span title={r.wonCents ? money(r.wonCents, currency) : undefined}><Count n={r.won} /></span> },
        { label: 'Sent as', explain: 'Emails and texts that went out in the name of this teammate, whoever the person belongs to.', cell: r => <Count n={r.sent} /> },
      ]}
      rows={rows.map(r => ({ key: r.memberId ?? '', row: r, name: r.memberId ? <PersonName id={r.memberId} /> : <span className="flex items-center gap-2 text-muted-foreground"><PersonAvatar id={null} />Unassigned</span> }))} />
  )
}
