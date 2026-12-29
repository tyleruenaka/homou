import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'

if (process.env.HOMOU_CHILD) { fs.mkdirSync(process.env.CRM_DATA_DIR!, { recursive: true }); fs.writeFileSync(path.join(process.env.CRM_DATA_DIR!, 'pid'), String(process.pid)) }

/**
 * For a machine at the stand-in for Vercel. The Supabase and the Claude the CRM talks to are stand-ins on this computer, and practice messages really go somewhere: to SINK, which counts
 * them, and hears about each one a moment before. Changed in the source, because nothing may load the database before host/vercel/keep.ts does.
 */
registerHooks({
  load(url, context, next) {
    const got = next(url, context)
    if (url.endsWith('/server/sync/supabase.ts')) return { ...got, source: String(got.source).replace('`https://${ref}.supabase.co`', '`${process.env.FAKE_SUPABASE}/project/${ref}`') }
    // As if there were far more of everything: the log is folded and its pieces are put together again and again.
    if (process.env.QUICK_FOLD && url.endsWith('/host/vercel/keep.ts')) return { ...got, source: String(got.source).replace('fold: 32 * MB', 'fold: MB').replace('Math.max(pace.fold, sizeOf(DB_FILE))', 'pace.fold').replace('PART = 8 * MB, SEGMENT = MB / 8, MANY = 48', 'PART = MB / 4, SEGMENT = MB / 64, MANY = 6') }
    if (url.endsWith('/server/ai/models.ts')) return { ...got, source: String(got.source).replace("baseURL: 'https://api.anthropic.com'", 'baseURL: process.env.FAKE_CLAUDE') }
    if (url.endsWith('/server/providers/test.ts')) return { ...got, source: `${got.source}
testProvider.send = async message => {
  await fetch(process.env.SINK + '/about/' + message.id)
  const res = await fetch(process.env.SINK + '/' + message.id, { method: 'POST', headers: { from: 'online' } })
  if (!res.ok) throw new Error('The carrier did not answer')
  return { providerId: crypto.randomUUID(), threadId: message.threadId ?? crypto.randomUUID(), simulated: true }
}` }
    return got
  },
})
