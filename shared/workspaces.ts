import type { MemberLite, Role } from './team.ts'

export type WorkspaceView = { id: string; name: string; logo: string; people: number; unread: number; here: boolean }
export type PersonWorkspace = { id: string; name: string; here: boolean; role: Role | null; status: MemberLite['status'] | null; mayAdd: boolean }

export type LeavingView = { name: string; only: boolean; stop: { text: string; link: string | null } | null; takesOver: string | null; goes: string[]; stays: string[] }

export const GONE = 'workspace_gone:', WAS = 'workspace_was'
export const TODAYS = `(key glob '${GONE}*' or key in ('${WAS}', 'supabase_dead', 'supabase_left'))`

export const isWorkspaceId = (id: string) => /^[a-z0-9]{8}$/.test(id)
export const baseOf = (id: string) => (id ? `/w/${id}` : '')
export const nameFor = (id: string, name: string) => (id ? `${name}-${id}` : name)

const COMES_BACK: Record<string, string> = { '/api/google/callback': 'state', '/auth/callback': 'state', '/api/google/go': 'ticket' }

export function addressedTo(address: string): { id: string; path: string } {
  const named = /^\/w\/([a-z0-9]{8})(?=[/?]|$)(.*)$/s.exec(address)
  if (named) return { id: named[1], path: named[2].startsWith('/') ? named[2] : `/${named[2]}` }
  const [path, query = ''] = address.split('?', 2), carrier = COMES_BACK[path]
  return { id: (carrier && /^([a-z0-9]{8})\./.exec(new URLSearchParams(query).get(carrier) ?? '')?.[1]) || '', path: address }
}
