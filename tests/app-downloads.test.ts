import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DownloadItem } from 'electron'
import { afterAll, expect, it, vi } from 'vitest'
import type { AppNews } from '../shared/leads.ts'

// What the window of the app does with a download, without a window.
const place = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-app-downloads-'))
vi.mock('electron', () => ({ app: { getPath: () => place }, BrowserWindow: class {}, dialog: {}, session: { fromPartition: () => ({ setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {}, on: () => {} }) }, WebContentsView: class { webContents = page; setVisible() {} setBackgroundColor() {} } }))
const { catchDownload, openSite, startSites } = await import('../desktop/sites.ts')
afterAll(() => fs.rmSync(place, { recursive: true, force: true }))

const heard: AppNews[] = []
const asked: string[] = [], shown = { place: '' }, page = Object.assign(new EventEmitter(), { loadURL: async () => {}, setWindowOpenHandler: () => {} })
const ask = async (place: string, at: string) => { asked.push(place + at.split('?')[0]); return Response.json({ id: 'f1' }) }
startSites({ window: () => ({ contentView: { addChildView: () => {} } }) as never, place: () => shown.place, ask, isCrm: () => false, tell: news => { heard.push(news) }, outside: () => {}, menu: () => {} })
function download(name: string, site = 'a') {
  const item = Object.assign(new EventEmitter(), { getFilename: () => name, getMimeType: () => 'application/pdf', setSavePath: (to: string) => { fs.writeFileSync(to, 'Email\nava@example.com\n') }, cancel: vi.fn(() => { item.emit('done', {}, 'cancelled') }) })
  catchDownload(item as unknown as DownloadItem, site)
  return item
}

it('says when a download broke off, and nothing when somebody stopped it', async () => {
  const broken = download('report.pdf')
  broken.emit('updated', {}, 'progressing')
  expect(broken.cancel).not.toHaveBeenCalled()
  // The system leaves it like this for good. "done" only comes when it is given up.
  broken.emit('updated', {}, 'interrupted')
  await vi.waitFor(() => expect(heard).toEqual([{ on: 'failed', text: 'report.pdf did not finish downloading. Try the export again.' }]))
  download('other.pdf').emit('done', {}, 'cancelled')
  await new Promise(done => setTimeout(done, 20))
  expect(heard).toHaveLength(1)
})
it('brings a list of people to the workspace its platform belongs to, whichever is in the window by then', async () => {
  heard.length = 0
  shown.place = '/w/aaaaaaaa'
  openSite('clients', 'https://leads.example.com/')
  shown.place = '/w/bbbbbbbb'
  download('clients.csv', 'clients').emit('done', {}, 'completed')
  await vi.waitFor(() => expect(heard).toContainEqual({ on: 'export', fileId: 'f1', name: 'clients.csv', place: '/w/aaaaaaaa' }))
  expect(asked).toEqual(['/w/aaaaaaaa/leads/files'])
})
