import fs from 'node:fs'
import path from 'node:path'
import { baseOf } from '../../shared/workspaces.ts'

export const ROOT = path.resolve(import.meta.dirname, '../..')
export const DATA_DIR = path.resolve(ROOT, process.env.CRM_DATA_DIR ?? 'data')
export const FILES_DIR = path.join(DATA_DIR, 'files')
export const BACKUP_DIR = path.join(DATA_DIR, 'backups')
export const DB_FILE = path.join(DATA_DIR, 'crm.db')
export const WORKSPACE = process.env.CRM_WORKSPACE ?? ''
export const BASE = baseOf(WORKSPACE)
export const PORT = Number(process.env.CRM_PORT ?? 4747)
/** Where teammates come in, and always have to sign in. Only open while there are any. */
export const TEAM_PORT = Number(process.env.CRM_TEAM_PORT ?? PORT + 2)
/** `home`: nobody signs in, because whoever gets there sits at this computer. A server on the internet has no such door. */
export const DOORS = (process.env.CRM_DOORS ?? 'home,team').split(',')

for (const dir of [DATA_DIR, FILES_DIR, BACKUP_DIR]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
