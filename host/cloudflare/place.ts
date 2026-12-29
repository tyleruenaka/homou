import type { Reach } from '../../server/lib/inside.ts'

/**
 * Where this one CRM lives: the storage of its object, its settings, and what the program brought along to read. The object hands it over when it starts the
 * program (worker.ts), and every start gets its own. An object that was replaced can still be there for a moment, and must never write into the place of the next.
 */
export type Cursor = Iterable<Record<string, any>> & { toArray(): Record<string, any>[]; raw(): Iterable<unknown[]>; columnNames: string[]; rowsRead: number; rowsWritten: number }
export type Place = {
  storage: { sql: { exec(sql: string, ...values: unknown[]): Cursor; databaseSize: number }; transactionSync<T>(fn: () => T): T; sync(): Promise<void>; getCurrentBookmark?(): Promise<string> }
  env: Record<string, unknown>
  /** Files that belong to the program, by their path. */
  brought: Record<string, string>
  reach: Reach
  /** Takes a page or a PDF apart somewhere else. */
  read(job: unknown): Promise<unknown>
  /** Resolves at the next thing that happens to the object from outside, which is asked for right away. See outside.ts. */
  breathe(): Promise<void>
  /** Ends this start, and begins the next one right away. */
  restart(): void
  /** What went wrong while the data was brought up to date. Nothing was changed then. */
  failed?: Error
  meter?: (sql: string, cursor: Cursor) => void
  usedUpAt?: number
}
declare const __place: Place
export const place = __place
