import { COMPANY } from '../../shared/models.ts'
import { DICTATION } from '../../shared/needs.ts'
import { AppError } from '../lib/errors.ts'
import { assertReady, openRun, problemError, saveRun } from './client.ts'
import { accessOf, dictationCompany, modelAt } from './companies.ts'
import { ClaudeProblem as Problem } from './models.ts'
import { detailsOf, explain } from './providers/problems.ts'
import { postForm } from './providers/wire.ts'

export const MOST = { seconds: 300, bytes: 5_000_000 }
const BYTES_PER_SECOND = 4_000
const MODELS = { openai: { model: 'gpt-transcribe', dollarsPerMinute: 0.0045, leastSeconds: 0 }, groq: { model: 'whisper-large-v3-turbo', dollarsPerMinute: 0.04 / 60, leastSeconds: 10 } }

export async function listen({ audio, mime, seconds }: { audio: string; mime: string; seconds: number }) {
  const company = dictationCompany()
  if (!company) throw new AppError(DICTATION, { status: 409, code: 'not_connected', data: { company: 'openai', model: null } })
  const kind = /^(?:audio|video)\/(webm|mp4|ogg)\b/.exec(mime)?.[1]
  if (!kind) throw new AppError('That is not a recording that can be written down', { code: 'invalid' })
  assertReady({ model: modelAt(company, 'fast') ?? 'smart' })
  const { model, dollarsPerMinute, leastSeconds } = MODELS[company], { by } = COMPANY[company], form = new FormData()
  const sound = Buffer.from(audio, 'base64')
  form.set('model', model)
  form.set('file', new Blob([sound], { type: `audio/${kind}` }), `dictation.${kind}`)
  const run = openRun({ kind: 'other', title: 'Dictation', model: `${company}/${model}` })
  try {
    const { base, headers } = await accessOf(company)(), { text } = await postForm(`${base}/audio/transcriptions`, headers, form), costUsd = Math.max(seconds, leastSeconds, sound.length / BYTES_PER_SECOND) / 60 * dollarsPerMinute
    saveRun(run.id, { status: 'done', costUsd, valueUsd: costUsd, finishedAt: Date.now() })
    return { text: String(text ?? '').trim() }
  } catch (err) {
    const why = explain(company, err, model)
    if (!why) console.error(`[${by.toLowerCase()}]`, detailsOf(err))
    const message = why?.message.replace(/, or choose another model|(?<=\.) Choose another (one|model until then)\./, '') ?? `${by} could not write that down. Try again.`, data = { company, model: null }
    saveRun(run.id, { status: 'failed', error: message, finishedAt: Date.now() })
    throw why instanceof Problem ? problemError(new Problem(why.code, message, why.until), data) : new AppError(message, { status: 502, code: 'ai_failed', data })
  }
}
