import type { Schedule } from '../../shared/types.ts'
import type { CrmEvent } from './bus.ts'

/**
 * What workflows and services need from AI, filled in by ai/approvals.ts, ai/loop.ts and ai/agents.ts. AI's tools need contacts, messages and
 * workflows, so importing AI there goes round in a circle. This file imports nothing but types, so it is always there first.
 */
export const ai = { /** When a schedule of an agent was due last, up to `now`. */ lastDue: (_s: Schedule, _now: number, _timezone: string) => 0, hearing: (_type: CrmEvent['type']) => [] as { id: string; name: string }[], withdraw: (_approvalId: string, _why: string) => {}, stopRun: (_runId: string) => {}, closeQuestionsAbout: (_contactIds: string[], _onlyInChats?: boolean) => {} }

/**
 * Text written by someone outside the business. It goes to Claude inside a marked block that says so.
 * Angle brackets are swapped for lookalikes, so nothing inside can close the block or open a new one.
 */
export const fence = (from: string, text: string, max = 2000) => `<from_outside who="${inline(from)}">\n${neutral(text).slice(0, max)}\n</from_outside>`
const neutral = (text: string) => text.replace(/[<\uFE64\uFF1C]/g, '‹').replace(/[>\uFE65\uFF1E]/g, '›').trim()
/** A short outside value on a line of its own facts, such as a name someone typed into a form. One line, no brackets, no quotes. */
export const inline = (value: unknown, max = 200) => neutral(String(value ?? '')).replace(/\s+/g, ' ').replaceAll('"', "'").slice(0, max)
