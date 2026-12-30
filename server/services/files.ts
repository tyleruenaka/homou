import fs from 'node:fs'
import path from 'node:path'
import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm'
import type { FileRow, FileView } from '../../shared/types.ts'
import { calls, contacts, db, files, siteFiles, sites, siteVersions, syncFiles, syncState, withDeleted } from '../db/index.ts'
import { changed, currentActor, emit } from '../lib/bus.ts'
import { AppError, notFound } from '../lib/errors.ts'
import * as shelf from '../host/shelf.ts'
import { DATA_DIR, FILES_DIR } from '../lib/paths.ts'

/** A host with little memory says less (host/types.ts). */
const MAX_MB = Number(process.env.CRM_MAX_FILE_MB ?? 100)
export const MAX_FILE_BYTES = MAX_MB * 1024 * 1024
export const tooLarge = () => new AppError(`Files can be up to ${MAX_MB} MB`, { status: 413 })
type Links = Partial<Pick<FileRow, 'contactId' | 'companyId' | 'opportunityId' | 'messageId' | 'folder'>>

export function saveFile(input: { name: string; mime?: string; data: Buffer } & Links): FileRow {
  const { data, name, mime, ...links } = input
  if (data.length > MAX_FILE_BYTES) throw tooLarge()
  const id = crypto.randomUUID()
  // Stored under a random name, so the original file name never reaches the disk path.
  fs.writeFileSync(path.join(FILES_DIR, id), data, { mode: 0o600 })
  const { actor, by } = currentActor(), row = db.insert(files).values({ id, memberId: actor === 'sync' ? null : by, name: path.basename(name) || 'file', mime: mime || 'application/octet-stream', size: data.length, path: id, ...links }).returning().get()
  if (!row.messageId) emit('file.added', { contactId: row.contactId, opportunityId: row.opportunityId, data: { fileId: id, name: row.name } })
  changed('files', 'messages')
  return row
}
export function listFiles(q: { contactId?: string; companyId?: string; opportunityId?: string } = {}): FileView[] {
  return db.select({ ...getTableColumns(files), contactName: sql<string | null>`coalesce(nullif(trim(${contacts.firstName} || ' ' || ${contacts.lastName}), ''), ${contacts.email}, ${contacts.phone})` }).from(files).leftJoin(contacts, eq(contacts.id, files.contactId)).where(and(q.contactId ? eq(files.contactId, q.contactId) : undefined, q.companyId ? eq(files.companyId, q.companyId) : undefined, q.opportunityId ? eq(files.opportunityId, q.opportunityId) : undefined)).orderBy(desc(files.createdAt)).all()
}
export function getFile(id: string) {
  const row = db.select().from(files).where(eq(files.id, id)).get()
  if (!row) throw notFound('File')
  return row
}
export const filePath = (row: FileRow) => path.join(FILES_DIR, path.basename(row.path))
/** Added on another computer, and Supabase has not brought it here yet. */
export const onItsWay = (row: FileRow) => !fs.existsSync(filePath(row)) && !!db.select().from(syncState).where(eq(syncState.key, 'link')).get()
  && !['done', 'too_big'].includes(db.select().from(syncFiles).where(eq(syncFiles.path, row.path)).get()?.state ?? '')
export function readFile(row: FileRow) {
  try { return fs.readFileSync(filePath(row)) } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    throw new AppError(onItsWay(row) ? `"${row.name}" was added on another computer and has not arrived here yet. Try again in a minute.` : `"${row.name}" is not on this computer`, { status: 404, code: 'not_here' })
  }
}
/** Piece by piece, as fast as whoever asked can take it, so a large one is never in memory as a whole. */
export function pieces(row: FileRow, from: number, to: number): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull(out) {
      const piece = from < to ? shelf.read(row.path, from, Math.min(1_048_576, to - from)) : null
      if (!piece?.length) return out.close()
      from += piece.length
      out.enqueue(new Uint8Array(piece))
    },
  }, { highWaterMark: 0 })
}
export function updateFile(id: string, patch: Partial<Pick<FileRow, 'name' | 'folder' | 'contactId' | 'companyId' | 'opportunityId' | 'messageId'>>) {
  const row = db.update(files).set(patch).where(eq(files.id, id)).returning().get()
  if (!row) throw notFound('File')
  changed('files', 'messages')
  return row
}
/** A loose upload moves onto the message. Anything from the library, or already on a message, is copied so the original stays where it is. */
export function attachFile(id: string, links: { messageId: string; contactId: string }) {
  const row = getFile(id)
  const filed = row.folder || row.messageId || row.companyId || row.opportunityId || (row.contactId && row.contactId !== links.contactId)
  if (!filed) return updateFile(id, links)
  const copy = db.insert(files).values({ name: row.name, mime: row.mime, size: row.size, path: row.path, ...links }).returning().get()
  changed('files', 'messages')
  return copy
}
function assertUnused(id: string) {
  const site = { name: sites.name }, now = db.select(site).from(siteFiles).innerJoin(sites, eq(sites.id, siteFiles.siteId)).where(eq(siteFiles.fileId, id)).get()
  const before = now ?? db.select(site).from(siteVersions).innerJoin(sites, eq(sites.id, siteVersions.siteId)).where(sql`instr(${siteVersions.content}, ${id})`).get()
  if (before) throw new AppError(now ? `This file belongs to your website "${now.name}". Delete it there, in the list of files under Code.` : `An earlier version of your website "${before.name}" has this file in it. It goes away by itself, together with that version.`, { status: 409, code: 'in_use' })
}
export function deleteFile(id: string) {
  const row = getFile(id)
  if (!row.messageId) assertUnused(id)
  db.delete(files).where(eq(files.id, id)).run()
  if (row.mime.startsWith('audio/') && db.update(calls).set({ recordingFileId: '' }).where(eq(calls.recordingFileId, id)).run().changes) changed('calls')
  // Copies on messages share the same bytes.
  if (!withDeleted(() => db.select({ id: files.id }).from(files).where(eq(files.path, row.path)).get())) fs.rmSync(filePath(row), { force: true })
  changed('files', 'messages')
}
const REMOVED_DIR = path.join(DATA_DIR, 'files-removed')
const HOUR = 3_600_000
/**
 * Puts away files on disk whose row is gone, which happens when a contact is deleted for good. It also happens when the CRM starts
 * with an older or empty database, so they are kept for 30 days and come back when their row does.
 */
export function sweepFiles() {
  const known = new Set(withDeleted(() => db.select({ path: files.path }).from(files).all()).map(f => f.path))
  const age = (file: string) => Date.now() - fs.statSync(file).mtimeMs
  fs.mkdirSync(REMOVED_DIR, { recursive: true, mode: 0o700 })
  for (const name of fs.readdirSync(REMOVED_DIR)) {
    const file = path.join(REMOVED_DIR, name)
    if (known.has(name)) fs.renameSync(file, path.join(FILES_DIR, name))
    else if (age(file) > 30 * 24 * HOUR) fs.rmSync(file, { force: true })
  }
  for (const name of fs.readdirSync(FILES_DIR)) {
    const file = path.join(FILES_DIR, name), removed = path.join(REMOVED_DIR, name)
    if (known.has(name) || age(file) <= HOUR) continue
    fs.renameSync(file, removed)
    // The 30 days count from now.
    fs.utimesSync(removed, new Date(), new Date())
  }
}
