import { useQuery } from '@tanstack/react-query'
import type { AgentTemplate, AgentView, AiRunView, AiStatus, ApprovalView, ToolInfo } from '@shared/ai'
import type { ModelChoice } from '@shared/models'
import type { AiStep, ContactView } from '@shared/types'
import { api, ApiError, offline, qs } from '@/lib/api'
import { at, FROM_HERE } from '@/lib/place'
import { queryClient, useAccount, useConnections, useMe, usePref } from '@/lib/queries'

export const STATUS = ['ai', 'status']
export const useAiStatus = () => useQuery({ queryKey: STATUS, queryFn: () => api.get<AiStatus>('/ai/status'), refetchOnMount: 'always' })
/** Whether AI can be connected and changed by whoever looks. Alone that is you. */
export const useOwnsAi = () => { const me = useMe(); return !me || me.role === 'owner' }
/** Whoever may not use AI sees none of it. */
export const useMayAsk = () => useMe()?.rights.ai !== false
/** With a team: why no AI works for whoever looks, although it may work for others. */
export function useWhyOff() { const me = useMe(); return useQuery({ queryKey: STATUS, queryFn: () => api.get<AiStatus>('/ai/status'), enabled: !!me && !me.alone }).data?.why ?? null }
/** Whether any AI works for whoever looks, whichever it is. Undefined while loading. */
export const useAiConnected = () => useConnections().data?.ai.connected
export const useTools = () => useQuery({ queryKey: ['ai', 'tools'], queryFn: () => api.get<ToolInfo[]>('/ai/tools') })
/** Only for whoever may use automations and agents. */
export const useAgents = () => useQuery({ queryKey: ['agents', 'list'], queryFn: () => api.get<AgentView[]>('/ai/agents'), enabled: useMe()?.rights.automations !== false })
export const useAgent = (id: string) => useQuery({ queryKey: ['agents', 'one', id], queryFn: () => api.get<AgentView>(`/ai/agents/${id}`), placeholderData: () => queryClient.getQueryData<AgentView[]>(['agents', 'list'])?.find(a => a.id === id) })
export const useAgentTemplates = () => useQuery({ queryKey: ['agents', 'templates'], queryFn: () => api.get<AgentTemplate[]>('/ai/agents/templates') })
export const useAgentRuns = (agentId: string) => useQuery({ queryKey: ['ai-runs', 'agent', agentId], queryFn: () => api.get<AiRunView[]>(`/ai/runs${qs({ agentId, limit: 200 })}`) })
export const useRun = (id: string | null | undefined) => useQuery({ queryKey: ['ai-runs', 'one', id], queryFn: () => api.get<AiRunView>(`/ai/runs/${id}`), enabled: !!id })
export const useApprovals = (status?: 'pending') => useQuery({ queryKey: ['approvals', status ?? 'all'], queryFn: () => api.get<ApprovalView[]>(`/ai/approvals${qs({ status })}`) })
export const useApproval = (id: string) => useQuery({ queryKey: ['approvals', 'one', id], queryFn: () => api.get<ApprovalView>(`/ai/approvals/${id}`) })

export type SuggestMode = 'off' | 'ask' | 'auto'
/** Whether a reply is suggested in conversations: never, when asked, or for every new message. */
export const useSuggestMode = () => usePref<SuggestMode>('ai_suggest_reply', 'ask')
export const SUGGEST_MODES: { value: SuggestMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'Nothing is offered.' },
  { value: 'ask', label: 'On request', hint: 'A button above the message box. AI is only used when you click it.' },
  { value: 'auto', label: 'Automatic', hint: 'A draft is waiting whenever you open a conversation with a new message. Uses more AI.' },
]

/** Messages to this person are only saved here, because they are a sample or nothing is connected yet. */
export function usePractice(contact: ContactView | undefined, channel: 'sms' | 'email') {
  const { data: account } = useAccount(), { data: connections } = useConnections()
  return !!contact && (contact.sample || (!!account?.practiceMode && !!connections && !(channel === 'sms' ? connections.phone : connections.google).connected))
}

/** What is asked. `context` is the screen it is about, `replaces` the question it takes the place of. */
export type ChatQuestion = { threadId: string | null; message: string; context?: { path: string }; model?: ModelChoice; fileIds?: string[]; replaces?: string }
type ChatEvents = { onStart: (ids: { runId: string; threadId: string }) => void; onText: (delta: string) => void; onStep: (step: AiStep) => void; /** AI takes the owner to a screen. */ onOpen?: (path: string) => void }
/** Asks one question and reads the answer as it is written. */
export async function streamChat(input: ChatQuestion, on: ChatEvents): Promise<AiRunView> {
  const res = await fetch(at('/api/ai/chat'), { method: 'POST', headers: { ...FROM_HERE, 'content-type': 'application/json' }, body: JSON.stringify(input) }).catch(() => { throw offline() })
  if (!res.ok || !res.body) { const json = await res.json().catch(() => null); throw new ApiError(json?.error ?? 'Something went wrong', json?.code ?? 'internal', json?.data) }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read().catch(() => { throw offline() })
    if (done) throw offline()
    buffer += value
    const events = buffer.split('\n\n')
    buffer = events.pop()!
    for (const event of events) {
      const lines = event.split('\n'), name = lines.find(l => l.startsWith('event:'))?.slice(6).trim(), text = lines.filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n')
      if (!name || !text) continue
      const data = JSON.parse(text)
      if (name === 'start') on.onStart(data)
      else if (name === 'text') on.onText(data.delta)
      else if (name === 'step') on.onStep(data)
      else if (name === 'open') on.onOpen?.(data.path)
      else if (name === 'done') return data
      else if (name === 'error') throw new ApiError(data.error, data.code, data.data)
    }
  }
}

/** Dollars, for what AI costs. */
export const usd = (n: number) => (n > 0 && n < 0.01 ? 'under $0.01' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }))
