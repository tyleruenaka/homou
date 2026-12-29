/** The few things of Cloudflare's runtime that worker.ts uses. Written out here, because the package with all of them is larger than this project. */
declare module 'cloudflare:workers' {
  export type Storage = import('./place.ts').Place['storage'] & {
    getAlarm(): Promise<number | null>
    setAlarm(at: number): Promise<void>
    deleteAlarm(): Promise<void>
  }
  export type ObjectState = { id: { name?: string }; storage: Storage; blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>; abort(reason?: string): void; waitUntil(job: Promise<unknown>): void }
  export class DurableObject<Env = unknown> { constructor(ctx: ObjectState, env: Env); protected ctx: ObjectState; protected env: Env }
}
declare module 'crm:files' { const files: Record<string, string>; export default files }
declare module 'crm:program' { const start: (place: import('./place.ts').Place) => typeof import('./program.ts'); export default start }
declare module 'crm:reader' { export const read: (job: unknown) => Promise<unknown> }
