import { useMutation } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import { Link } from 'react-router'
import type { ModelId } from '@shared/models'
import { NEEDS, needText } from '@shared/needs'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { failedModel, UseInstead } from '@/features/models/instead'
import { useGo } from '@/features/needs/use-need'
import { api, type ApiError } from '@/lib/api'
import { dateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useOwnsAi, useWhyOff } from './data'

export const NOT_CONNECTED = { code: 'not_connected', message: '' }
export type AiProblem = Pick<ApiError, 'code' | 'message'> & { data?: unknown }
export function asProblem(err: unknown): AiProblem {
  const { code = 'internal', data } = (err ?? {}) as Partial<ApiError>, message = err instanceof Error ? err.message : 'Something went wrong'
  return { code, data, message: data?.until ? `${message} It works again ${dateTime(data.until).replace(/^To/, 'to')}.` : message }
}

/** Why AI cannot help right now, with the buttons that solve it. `use` finishes the sentence "Connect an AI to ...". `onSwitch`: where the model is chosen in one place. Without it another AI becomes the default. */
export function AiNotice({ problem: { code: given, message, data }, use = 'use AI here', onRetry, onSwitch, className }: { problem: AiProblem; use?: string; onRetry?: () => void; onSwitch?: (model: ModelId) => void; className?: string }) {
  const resume = useMutation({ mutationFn: () => api.patch('/ai/settings', { paused: false }), onSuccess: () => onRetry?.() })
  // A test of a workflow step only passes on the words.
  const go = useGo(), code = message === needText('ai') ? 'not_connected' : given
  // One company does not answer. Without it, nothing is connected at all or your own limit is reached.
  const company = failedModel(data)?.company, none = code === 'not_connected' && !company, mine = useOwnsAi(), why = useWhyOff()
  return (
    <div role="status" className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]', className)}>
      <p className="flex min-w-40 flex-1 items-start gap-2 text-pretty text-muted-foreground"><Sparkles className="mt-0.5 size-3.5 shrink-0" />{none ? why ?? `${NEEDS.ai.action} to ${use}.` : code === 'ai_paused' ? (mine ? 'AI is paused.' : 'AI is paused for the whole team. An owner can turn it back on.') : message}</p>
      <UseInstead code={code} data={data} onSwitch={onSwitch} onRetry={onRetry} />
      {!mine && ['ai_paused', 'not_connected', 'ai_limit'].includes(code) ? data === 'agent' && <Button size="xs" variant="outline" asChild><Link to="/agents">See your agents</Link></Button>
        : code === 'ai_paused' ? <Button type="button" size="xs" variant="outline" disabled={resume.isPending} onClick={() => resume.mutate()}>{resume.isPending && <Spinner />}Turn back on</Button>
        : none ? <Button type="button" size="xs" variant="outline" onClick={() => go('ai')}>{NEEDS.ai.action}</Button>
        : code === 'not_connected' || code === 'ai_limit' ? <Button size="xs" variant="outline" asChild><Link to={company ? `/settings/connections#${company}` : data === 'agent' ? '/agents' : '/settings/ai'}>{data === 'agent' ? 'See your agents' : 'Open settings'}</Link></Button>
        : onRetry && !/^model_(gone|closed)$/.test(code) && <Button type="button" size="xs" variant="outline" onClick={onRetry}>Try again</Button>}
    </div>
  )
}
