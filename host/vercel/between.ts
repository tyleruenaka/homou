import { refusal } from '../../server/host/page.ts'

export type News = { port?: number; before?: string; open?: string[]; stopped?: true }
export type Order = { go?: true; leave?: true }
export type Alive = { open: boolean; needed: boolean | null; workspaces: string[] | null; left?: number }
export const AGAIN = 75, REPLACED = 3, DONE = 0
export const away = (data: boolean, why?: string | null, error = why ?? 'The CRM is starting. One moment.') => (data ? Response.json({ error, code: 'away' }, { status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '3' } }) : refusal(false, 503, 'Your CRM is starting', why ?? 'This page opens it by itself in a moment.', 'away', { again: 3, small: undefined }))
