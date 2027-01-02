import fs from 'node:fs'
import path from 'node:path'
import { buildPage } from '../cloud/build.ts'
import { db, formAnswers, sqlite } from '../server/db/index.ts'
import { addSampleData } from '../server/db/sample.ts'
import { seed } from '../server/db/seed.ts'
import { FILES_DIR } from '../server/lib/paths.ts'
import { setAccount, setSecret, setSetting } from '../server/lib/settings.ts'
import { createContact } from '../server/services/contacts.ts'
import { saveFile } from '../server/services/files.ts'
import { listForms } from '../server/services/forms.ts'
import { sendMessage } from '../server/services/messages.ts'
import { createSite, saveVersion } from '../server/services/sites.ts'
import { deleteContacts } from '../server/services/trash.ts'

/** Fills the folder in CRM_DATA_DIR with made-up data: `node tests/host-fill.ts '{"people":200,"texts":20,"big":3000000}'`. `texts` go out one after the other, `from` ms from now, `every` ms apart. */
const { people = 200, texts = 0, from = 0, every = 500, big = 0, bare = 0 } = JSON.parse(process.argv[2] ?? '{}') as Record<string, number>
seed()
setAccount({ businessName: 'Example Studio', ownerName: 'Olive Owner', ownerEmail: 'olive@example.com', timezone: 'America/Los_Angeles' })
db.transaction(() => addSampleData())
setSecret('github_token', 'made-up-secret')
setSetting('bluebox', { url: 'http://127.0.0.1:1', mode: 'Rehearsal', voice: null })
// Cloudflare is connected, with the page for customers that comes with it. `bare`: nothing is connected yet.
if (!bare) setSecret('cloud', { token: 'good-token', accountId: 'one', accountName: 'Example Studio', workerId: 'w', workerName: 'go', databaseId: 'd', url: 'https://go.example.workers.dev', signKey: 'sign', syncKey: 'sync', hash: buildPage().hash, liveAt: Date.now() })
const all = db.transaction(() => Array.from({ length: people }, (_, i) => createContact({ firstName: `Person ${i}`, lastName: 'Example', email: `person${i}@example.com`, phone: `+1415555${String(1000 + i).slice(-4)}` })))
const now = Date.now(), put = sqlite.prepare(`insert into messages (id, conversation_id, contact_id, channel, direction, status, body, html, source, created_at) values (?, (select id from conversations where contact_id = ?), ?, 'email', 'in', 'received', ?, ?, 'contact', ?)`)
sqlite.transaction(() => { for (const [i, c] of all.entries()) { sqlite.prepare('insert or ignore into conversations (id, contact_id, created_at) values (?, ?, ?)').run(`conv-${i}`, c.id, now); for (let k = 0; k < 3; k++) put.run(`mail-${i}-${k}`, c.id, c.id, `Umlaute äöü, an emoji 🙂, "quotes" and\na second line ${i}`, `<p>${'word '.repeat(i % 50 === 0 ? 40_000 : 60)}</p>`, now - k * 60_000) } })()
saveFile({ name: 'empty.txt', data: Buffer.alloc(0) })
for (let i = 0; i < 12; i++) saveFile({ name: `note ${i}.txt`, mime: 'text/plain', data: Buffer.from(`File ${i} `.repeat(100 + i)), contactId: all[i]?.id })
if (big) saveFile({ name: 'large.bin', data: Buffer.from(Array.from({ length: big }, (_, i) => (i * 31 + (i >> 8)) & 255)), contactId: all[0].id })
// One whose bytes are not on this computer.
fs.rmSync(path.join(FILES_DIR, saveFile({ name: 'gone.txt', data: Buffer.from('gone') }).path))
if (people > 3) deleteContacts([all[3].id])
saveVersion(createSite({ name: 'Example Studio', template: 'home-services' }).id, 'hand', 'Before the move')
db.insert(formAnswers).values({ formId: listForms()[0].id, contactId: all[0].id, answers: [{ field: 'name', label: 'Name', type: 'name', value: 'Person 0' }] }).run()
const ids: string[] = []
for (let i = 0; i < texts; i++) { const c = all[10 + i]; const m = await sendMessage({ contactId: c.id, channel: 'sms', body: `Planned ${i}`, scheduledAt: Math.max(now + 1_000, now + from + i * every) }); ids.push(m.id) }
console.log(JSON.stringify({ ids }))
sqlite.close()
process.exit(0)
