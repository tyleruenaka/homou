import type { Context } from 'hono'
import type { z } from 'zod'
import { AppError } from './errors.ts'

/** Reads the JSON body and checks it against a schema, dropping anything the schema does not list. */
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  return checked(schema, await c.req.json().catch(() => ({})))
}
export function checked<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  // Our own words say enough. Where it was is only for the ones that come with the library.
  throw new AppError(/^(Invalid|Too|Unrecognized)/.test(issue.message) ? `${issue.path.join('.') || 'Request'}: ${issue.message}` : issue.message, { code: 'invalid' })
}
export const num = (c: Context, name: string) => { const v = c.req.query(name); return v ? Number(v) : undefined }
