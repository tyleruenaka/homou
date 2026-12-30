import type { Agent, AgentToolSetting, AgentTrigger, AiRun, FileRow, Knowledge, SettingsPatch, ToolMode, WorkflowGraph } from './types.ts'

/** read: looks things up. write: changes the CRM. outbound: reaches a person. destructive: cannot be undone. */
export type ToolRisk = 'read' | 'write' | 'outbound' | 'destructive'
/** What the UI needs to list a tool on the agent screen. */
export type ToolInfo = { name: string; label: string; description: string; risk: ToolRisk; group: string; defaultMode: ToolMode }
/** What runs when a tool call was held for a yes. `args` is exactly what will run. `stale`: they have written again since this message was drafted. `sentSince`: what else went out to them since it was started. `workflow`: the one that asked, when no agent did. */
export type ApprovalView = { id: string; tool: string; toolLabel: string; risk: ToolRisk; title: string; args: Record<string, any>; status: string; result: string | null; stale: boolean; sentSince: string | null; /** Whether whoever looks may say yes to it. */ may: boolean; workflow: { id: string; name: string; runId: string } | null; /** With a team: who a message goes out from, where that is settled. */ from: string | null; /** Whom it asks. Null: whoever may decide. */ askedId: string | null; /** Who said yes or no. */ decidedId: string | null; contactId: string | null; contactName: string | null; agentId: string | null; agentName: string | null; runId: string | null; createdAt: number; decidedAt: number | null }

export type AiStatus = {
  /** Any company at all, for whoever asks. shared/models.ts has all of them one by one. */
  connected: boolean
  /** Why there is none for them, when they cannot change it themselves. */
  why: string | null
  /** How Claude is connected. */
  mode: 'signin' | 'key' | null
  /** A sign-in to Claude Code exists on this computer, so connecting is one click. */
  signinAvailable: boolean
  keyHint: string | null
  paused: boolean
  /** Added to messages an agent sends without a yes, so people know they are talking to AI. */
  disclosure: string
  /** For everybody together. A teammate who is no owner gets their own limit and what they used. Zero: no limit. */
  monthlyCapUsd: number
  spentThisMonthUsd: number
  /** For owners: the limit of each teammate, and what they used this month. Null: no limit of their own. Empty while you work alone. */
  people: { id: string; capUsd: number | null; spentUsd: number }[]
  /** Set while calls to the default model are failing for a reason the user can fix or wait out. */
  problem: { code: 'plan_limit' | 'credits' | 'signin' | 'key' | 'offline' | 'overloaded'; message: string; until: number | null } | null
}
/** `spentThisMonthUsd` is what the agent's use is worth at API prices. On the owner's Claude plan nothing is billed for it. */
/** The face an agent has, which it keeps until the owner picks another: one of `LOOKS.colors` and one of `LOOKS.faces`. */
export type AgentLook = { color: number; face: number }
export const LOOKS = { colors: 5, faces: 12 }
/** `last30`: the last 30 days, oldest first. Only messages that went out count as replies, and tests are not runs. `working`: busy right now, with a test too. `latest`: the last run that ended, with what the agent said about it, or why it failed. `missed`: people it could not look at because no AI was connected or it did not answer, and has not seen since. */
export type AgentView = Agent & { /** There is no AI it could work with. It goes by who made it, and not by who looks. */ waits: boolean; /** Why, when there is one and it does not work for whoever made it. */ why: string | null; look: AgentLook; working: boolean; missed: { id: string; name: string }[]; latest: { at: number; text: string | null; failed: boolean; contactName: string | null } | null; runsThisMonth: number; spentThisMonthUsd: number; pendingApprovals: number; last30: { replies: number; conversations: number; runs: number; repliesByDay: number[]; runsByDay: number[] } }
/** Something an agent left for the owner. Gone once it is marked as done or the owner has answered the person. */
export type AgentHandOver = { runId: string; at: number; title: string; body: string | null; contactId: string | null; contactName: string | null; conversationId: string | null }
export type AgentReport = {
  /** `approved`: messages that went out after a yes. `answered`: people who wrote back afterwards. `alone`: runs about a person that needed nothing from the owner, out of `finished`. */
  totals: { replies: number; approved: number; conversations: number; answered: number; runs: number; finished: number; alone: number; handedOver: number; /** Half of the answers went out faster than this. */ answerMs: number | null }
  byDay: { day: string; alone: number; approved: number; runs: number }[]
  needsYou: AgentHandOver[]
}
/** `progress`: pages or files read so far while it is being read. `total` is null until it is known. */
export type KnowledgeView = Knowledge & { tagKeys: string[]; progress: { done: number; total: number | null } | null }
/** One piece of knowledge that fits a question, with the text around it. */
export type KnowledgeHit = { sourceId: string; source: string; kind: Knowledge['kind']; /** Web address, page of a file or path in a repository. */ path: string; title: string; line: number | null; text: string }
export type GithubStatus = { connected: boolean; login: string | null; /** Connected through the GitHub tool on this computer, and not with a pasted token. */ viaMac: boolean; /** That tool is signed in, so connecting is one click. */ macAvailable: boolean; tokenUrl: string }
export type AgentTemplate = { key: string; name: string; description: string; instructions: string; model: Agent['model']; tools: AgentToolSetting[]; trigger: AgentTrigger } & Partial<Pick<Agent, 'tone' | 'length' | 'scope' | 'monthlyCapUsd'>>
/** `files`: what the owner added to the question, as far as it still exists. */
export type AiRunView = AiRun & { agentName: string | null; contactName: string | null; files?: Pick<FileRow, 'id' | 'name' | 'mime' | 'size'>[] }
/** An action AI suggests and the user can click to run. `quote` is the words that justify it. */
export type SuggestedAction = { tool: string; label: string; args: Record<string, any>; quote?: string }
/** Events an agent can be started by, a subset of the workflow triggers. */
export const AGENT_EVENTS = ['contact_created', 'tag_added', 'customer_replied', 'call_ended', 'opportunity_created', 'stage_changed', 'status_changed', 'stale_opportunity', 'appointment_booked', 'appointment_status', 'campaign_interested', 'campaign_finished'] as const
/** `notes` is what the draft leaves open, or what AI did not know, for the owner to read. Blank when there is nothing to say. */
export type ReplyDraft = { runId: string; body: string; subject?: string; notes: string; actions: SuggestedAction[] }
/** `list`: it is for a list of people, so it gets the sending settings of one. */
export type WorkflowDraft = { name: string; graph: WorkflowGraph; list: boolean; settings?: SettingsPatch; notes: string }
