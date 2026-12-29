import type { FREE, HostUsage } from '../../shared/host.ts'

export const usage = (): HostUsage | null => null
export type Count = Record<keyof typeof FREE, number>
export const counted = (): Count | null => null
export const countOthers = (_counts: (Count | null)[]) => {}
