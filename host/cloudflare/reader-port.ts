import { AsyncLocalStorage } from 'node:async_hooks'

const jobs = new AsyncLocalStorage<(value: unknown) => void>()
let hear: (job: unknown) => Promise<void>
/** page-reader.ts listens to a thread. Here it is asked directly. */
export const parentPort = { on: (_: string, fn: typeof hear) => { hear = fn }, postMessage: (value: unknown) => jobs.getStore()!(value) }
export const read = (job: unknown) => new Promise((resolve, reject) => { jobs.run(resolve, () => hear(job).catch(reject)) })
