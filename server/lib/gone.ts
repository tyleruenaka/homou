import { like } from 'drizzle-orm'
import { GONE, WAS } from '../../shared/workspaces.ts'
import { db, settings } from '../db/index.ts'
import { getSetting, removeSetting, setSetting } from './settings.ts'

type Why = number | 'moved'
export const isGone = (id: string) => getSetting<Why>(GONE + id) !== null
export const hasMoved = (id: string) => getSetting<Why>(GONE + id) === 'moved'
export const allGone = () => db.select().from(settings).where(like(settings.key, `${GONE}%`)).all().map(r => [r.key.slice(GONE.length), r.value as Why] as const)
export const noteGone = (id: string, why: Why = Date.now()) => setSetting(GONE + id, why)
export const forgetGone = (id: string) => { if (isGone(id)) removeSetting(GONE + id) }
export const idBefore = () => getSetting<string>(WAS) ?? ''
