import { eq, like } from 'drizzle-orm'
import { db, settings } from '../db/index.ts'
import { setQuietly } from './settings.ts'

/** Undo has to mean it never happened, so automations only hear about a change made by hand once it has stood this long. */
export const undoWindow = { ms: Number(process.env.CRM_UNDO_MS ?? 6_000) }

export function heldBefore<T>(name: string) {
  return {
    all: () => Object.fromEntries(db.select().from(settings).where(like(settings.key, `${name}:%`)).all().map(row => [row.key.slice(name.length + 1), row.value as T])),
    keep(id: string, before: T | null) { if (before) setQuietly(`${name}:${id}`, before); else db.delete(settings).where(eq(settings.key, `${name}:${id}`)).run() },
  }
}
