import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { visitorOf } from '../lib/door.ts'
import { body } from '../lib/http.ts'
import { note } from '../services/audit.ts'
import { answersCsv, bringBackForm, copyForm, deleteAnswer, deleteForm, formInput, formOffline, formPatch, formStats, getForm, listAnswers, listForms, makeForm, previewForm, publishForm, TEMPLATES, updateForm, writeInput } from '../services/forms.ts'
import { acting } from '../services/members.ts'

export const formsRoutes = new Hono()
formsRoutes.get('/', c => c.json(listForms()))
formsRoutes.post('/', async c => c.json(makeForm(await body(c, formInput)), 201))
formsRoutes.get('/templates', c => c.json(TEMPLATES))
formsRoutes.post('/write', async c => {
  const { ask, kind } = await body(c, writeInput), { writeForm } = await import('../services/site-writer.ts')
  return c.json(await writeForm(ask, kind), 201)
})
formsRoutes.get('/:id', c => c.json(getForm(c.req.param('id'))))
formsRoutes.patch('/:id', async c => c.json(updateForm(c.req.param('id'), await body(c, formPatch))))
formsRoutes.delete('/:id', c => { deleteForm(c.req.param('id')); return c.json({ ok: true }) })
formsRoutes.post('/:id/back', c => c.json(bringBackForm(c.req.param('id'))))
formsRoutes.post('/:id/copy', c => c.json(copyForm(c.req.param('id')), 201))
formsRoutes.post('/:id/publish', c => c.json(publishForm(c.req.param('id'))))
formsRoutes.post('/:id/offline', c => c.json(formOffline(c.req.param('id'))))
formsRoutes.get('/:id/preview', c => {
  const nonce = randomBytes(16).toString('base64url'), theme = (['light', 'dark', 'auto'] as const).find(t => t === c.req.query('theme'))
  c.header('Content-Security-Policy', `sandbox allow-scripts allow-popups allow-forms; default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' https: data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`)
  return c.html(previewForm(c.req.param('id'), nonce, { theme, show: c.req.query('show') }))
})
formsRoutes.get('/:id/answers', c => c.json(listAnswers(c.req.param('id'), { search: c.req.query('search'), skip: Number(c.req.query('skip')) || 0 })))
formsRoutes.get('/:id/answers.csv', c => {
  const { name, text } = answersCsv(c.req.param('id'))
  if (acting()) note('exported', { memberId: visitorOf(c).person.id, detail: { text: `the answers to "${name}"` } })
  return c.body(text, 200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.csv`)}` })
})
formsRoutes.delete('/:id/answers/:answerId', c => { deleteAnswer(c.req.param('id'), c.req.param('answerId')); return c.json({ ok: true }) })
formsRoutes.get('/:id/stats', async c => c.json(await formStats(c.req.param('id'), c.req.query('range'))))
