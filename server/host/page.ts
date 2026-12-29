import { TAB_ICON, WORD } from '../../shared/logo.ts'

type More = { again?: number; small?: string; script?: string; headers?: Record<string, string> }
export function page(title: string, text: string, { again, small, script, headers }: More = {}): Response {
  const nonce = crypto.randomUUID()
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">${again ? `<meta http-equiv="refresh" content="${again}">` : ''}<title>${title.replace(/<[^>]*>/g, '')}</title><link rel="icon" href="${TAB_ICON}"><style>:root{--back:oklch(1 0 0);--text:oklch(.21 .006 285.9);--quiet:oklch(.52 .014 285.9);--brand:oklch(.545 .2 260)}@media(prefers-color-scheme:dark){:root{--back:oklch(.165 .004 285.8);--text:oklch(.965 .001 286.4);--quiet:oklch(.7 .013 286);--brand:oklch(.66 .17 256)}}body{font:14px/1.45 system-ui,sans-serif;display:grid;place-content:center;min-height:100svh;margin:0;background:var(--back);color:var(--text)}main{box-sizing:border-box;max-width:384px;padding:40px 16px}svg{display:block;height:16px;margin-bottom:24px}h1{font-size:20px;line-height:1.4;font-weight:600;letter-spacing:-.025em;margin:0 0 6px}p{margin:0;color:var(--quiet)}p+p{font-size:13px;margin-top:24px}h1,p{text-wrap:pretty}</style><main><svg role="img" aria-label="Homou" viewBox="0 0 ${WORD.width} ${WORD.height}" fill="currentColor"><circle cx="${WORD.dot[0]}" cy="${WORD.dot[1]}" r="${WORD.dot[2]}" fill="var(--brand)"/><path d="${WORD.h}"/><path transform="translate(${WORD.start} 0)" d="${WORD.letters}"/></svg><h1>${title}</h1><p>${text}</p>${small ? `<p>${small}</p>` : ''}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ''}</html>`, {
    status: 503,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex', ...(again && { 'retry-after': String(again) }),
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; ${script ? `script-src 'nonce-${nonce}'; ` : ''}frame-ancestors 'none'`, ...headers,
    },
  })
}
const plainly = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
export const wantsData = (path: string, accept: string | null | undefined) => /^(\/w\/[^/]+)?\/api\//.test(path) && !accept?.includes('text/html')
export function refusal(data: boolean, status: number, title: string, text: string, code: string, more: More = {}): Response {
  const { body, headers } = data ? Response.json({ error: `${title}. ${text}`, code }, { headers: { 'cache-control': 'no-store' } }) : page(title, plainly(text), { small: '<a href="/">Open Homou</a>', ...more })
  return new Response(body, { status, headers })
}
export const nowhere = (data: boolean) => refusal(data, 404, 'There is no workspace at this address', 'Part of the address may be missing, or it was typed wrong.', 'not_found')
export const onItsWay = (data: boolean) => refusal(data, 503, 'One moment', 'This workspace is being moved. This page comes back by itself.', 'away', { again: 5, small: undefined })
