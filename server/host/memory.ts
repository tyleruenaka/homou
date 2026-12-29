import type { HostMemory } from '../../shared/host.ts'
import { changed } from '../lib/bus.ts'
import { AppError } from '../lib/errors.ts'
import type { Host, Made, Size } from './types.ts'

let asked: { gb: number; machine: number } | null = null, next: number | null = null, why: string | null = null, lost: { gb: number; why: string; at: number } | null = null, at = 0, turn = 0, looking = false

export const shown = (now: Pick<Size, 'gb' | 'region'> | undefined): HostMemory | undefined => now && {
  gb: now.gb, region: now.region, next: next === now.gb ? null : next,
  problem: lost && lost.gb !== now.gb && Date.now() - lost.at < 60 * 60_000 ? `The machine with ${lost.gb} GB did not come. ${lost.why} Nothing has changed. Try again in a few minutes.` : null,
}

function learn(now: Size) {
  if (now.next === undefined) return
  if (now.next) { next = now.next.gb; why = now.next.trouble; lost = null; return }
  if (asked && now.machine! < asked.machine) lost = { gb: asked.gb, why: why ?? 'It stopped before it could take over.', at: Date.now() }
  asked = next = why = null
}
export function lookAt({ memory }: Host, made?: Made, tell = (_: Size) => {}) {
  if (!memory || looking || Date.now() - at < (asked ? 2_000 : 10_000)) return
  const mine = turn, before = JSON.stringify([next, lost])
  looking = true
  void memory.look(made).then(now => { if (mine !== turn) return; tell(now); learn(now); if (JSON.stringify([next, lost]) !== before) changed('host') }, () => {}).finally(() => { looking = false; at = Date.now() })
}
export async function change({ memory }: Host, gb: number, made?: Made, tell = (_: Size) => {}) {
  if (!memory) throw new AppError('Where your CRM runs, its memory is not yours to choose', { status: 404, code: 'not_found' })
  const now = await memory.change(gb, made)
  turn++
  lost = why = null
  asked = now.next ?? null
  next = asked?.gb ?? null
  tell(now)
  at = Date.now()
  changed('host')
}
