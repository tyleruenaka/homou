import fs from 'node:fs'

/**
 * The server inside the downloaded app: the same one as always, in a process of its own (server.ts starts it). An app has no Terminal, so what
 * it says goes into a file, and it stops when the app tells it to, because Windows has no signal for that.
 */
const log = fs.openSync(process.env.CRM_LOG!, 'a')
for (const out of [process.stdout, process.stderr]) out.write = (text: string | Uint8Array) => { try { fs.writeSync(log, text as string) } catch { /* A full disk is no reason to stop. */ } return true }
process.on('uncaughtExceptionMonitor', err => console.error(err))

try { await import('../server/index.ts') } catch (err) { console.error(err); process.exit(1) }
// Heard only now, so an update of the data gets done first.
process.parentPort.once('message', () => process.emit('SIGTERM'))
