import { createHash, timingSafeEqual } from 'node:crypto'

export const LEAST = 40, WHICH = 'x-homou-workspace', BESIDE = 'x-homou-beside'
export const same = (a: string, b: string) => { const [x, y] = [a, b].map(s => createHash('sha256').update(s).digest()); return timingSafeEqual(x, y) }
export const hasKey = (said: string | null | undefined, hostKey: string) => hostKey.length >= LEAST && same(said ?? '', `Bearer ${hostKey}`)
