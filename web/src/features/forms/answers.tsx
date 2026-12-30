import { Download, Inbox, Paperclip, Search, Trash2 } from 'lucide-react'
import { useEffect, useMemo, type ReactNode } from 'react'
import { toast } from 'sonner'
import { sayAnswer } from '@shared/form-kit/rules'
import type { FormAnswer, FormAnswerRow, FormView } from '@shared/forms'
import type { VisitSource } from '@shared/sites'
import { useConfirm } from '@/components/app/confirm'
import { ContactAvatar } from '@/components/app/contact'
import { EmptyState } from '@/components/app/page'
import { SearchInput } from '@/components/app/search-input'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { fileUrl, kindOf } from '@/features/files/files'
import { useMay } from '@/features/records/assign'
import { useSheet } from '@/features/records/sheets'
import { useSearchParams } from '@/hooks/use-search-params'
import { api, showError } from '@/lib/api'
import { dateTime, fileSize, plural, shortWhen } from '@/lib/format'
import { at } from '@/lib/place'
import { cn } from '@/lib/utils'
import { asksWho } from './content'
import { useAllAnswers } from './data'

const NOT_A_COLUMN = ['name', 'first_name', 'last_name', 'consent', 'accept', 'hidden'], MOST = 6
const textOf = (a: FormAnswer | undefined) => (a ? sayAnswer(a) : '')
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' } }
const cameFrom = (v: VisitSource | null) => { const from = v && (v.source || host(v.referrer)); return !v ? '' : from && from !== 'Direct' ? from : 'Typed the address' }
const how = (v: VisitSource) => (`${v.source} direct link`.toLowerCase().includes(v.medium.toLowerCase()) ? '' : v.medium)
const pageOf = (url: string) => { try { const u = new URL(url); return `${u.hostname}${u.pathname === '/' ? '' : u.pathname}` } catch { return url } }
const pathOf = (url: string) => { try { return new URL(url).pathname } catch { return url } }
const nameOf = (r: FormAnswerRow) => r.contactName || textOf(r.answers.find(a => ['name', 'first_name', 'email', 'phone'].includes(a.type))) || 'Somebody'

export function Answers({ form }: { form: FormView }) {
  const [params, setParams] = useSearchParams(), may = useMay(), q = params.get('q') ?? '', open = params.get('answer')
  const set = (patch: Record<string, string | null>) => setParams(prev => { const p = new URLSearchParams(prev); for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k); return p }, { replace: true })
  const { data, error, refetch, hasNextPage, isFetchingNextPage, fetchNextPage } = useAllAnswers(form.id, q), rows = useMemo(() => data?.pages.flatMap(p => p.rows), [data]), total = data?.pages[0]?.total ?? 0, row = rows?.find(r => r.id === open)
  useEffect(() => { if (open && rows && !row && hasNextPage && !isFetchingNextPage) void fetchNextPage() }, [open, rows, row, hasNextPage, isFetchingNextPage, fetchNextPage])
  const columns = useMemo(() => {
    const labels = new Map(form.content.steps.flatMap(s => s.fields).map(f => [f.id, f.label])), seen = new Map<string, string>()
    for (const r of rows ?? []) for (const a of r.answers) if (!NOT_A_COLUMN.includes(a.type) && !seen.has(a.field)) seen.set(a.field, labels.get(a.field) || a.label)
    const order = [...labels.keys()], place = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i }
    return [...seen].sort(([a], [b]) => place(a) - place(b)).slice(0, MOST)
  }, [rows, form.content]), scored = form.kind === 'quiz', from = rows?.some(r => r.visit)

  if (error && !rows) return <EmptyState icon={Inbox} title="The answers did not load" description={error.message}><Button variant="outline" onClick={() => void refetch()}>Try again</Button></EmptyState>
  if (!rows) return <Skeleton className="h-72 rounded-xl" />
  if (!total && !q) return <EmptyState icon={Inbox} title="No answers yet" description={!form.live ? 'Publish the form, then send its link or put it on your website. Everything people answer lands here.' : asksWho(form.content) ? 'Send the link to somebody, or fill it in yourself once. It takes up to a few minutes until an answer is here.' : 'It takes up to a few minutes until an answer is here.'}>{form.live ? <Button variant="outline" onClick={() => setParams({ view: 'share' })}>Share it</Button> : null}</EmptyState>
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput placeholder="Search answers" value={q} onChange={q => set({ q })} />
        <span role="status" className="text-[13px] text-muted-foreground tabular-nums">{q ? `${total.toLocaleString()} found` : plural(total, 'answer')}</span>
        {may('export') && <Button variant="outline" size="sm" className="ml-auto" asChild><a href={at(`/api/forms/${form.id}/answers.csv`)} download><Download />Save as a spreadsheet</a></Button>}
      </div>
      {!rows.length ? <EmptyState icon={Search} title={`Nothing matches "${q}"`}><Button variant="outline" onClick={() => set({ q: null })}>Clear search</Button></EmptyState> : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-[13px]">
            <thead><tr className="border-b text-left text-xs text-muted-foreground [&>th]:px-3 [&>th]:py-2 [&>th]:font-medium [&>th]:whitespace-nowrap"><th className="sticky left-0 z-[1] bg-background pl-4!">Who</th><th>When</th>{scored && <th>Result</th>}{columns.map(([id, label]) => <th key={id} title={label}><span className="block max-w-52 truncate">{label}</span></th>)}{from && <th>Came from</th>}</tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id} onClick={() => set({ answer: r.id })} className={cn('group/row cursor-pointer border-b last:border-b-0 hover:bg-muted/40 [&>td]:px-3 [&>td]:py-2.5 [&>td]:align-top', r.id === open && 'bg-muted/40')}>
                  <td className="sticky left-0 z-[1] bg-background pl-4! group-hover/row:bg-[color-mix(in_oklab,var(--muted)_40%,var(--background))]"><button type="button" onClick={e => { e.stopPropagation(); set({ answer: r.id }) }} className="block max-w-32 truncate rounded text-left text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring sm:max-w-52">{nameOf(r)}</button></td>
                  <td title={dateTime(r.createdAt)} className="whitespace-nowrap text-muted-foreground tabular-nums">{shortWhen(r.createdAt)}</td>
                  {scored && <td className="whitespace-nowrap">{r.result ?? ''}{r.score != null && <span className="ml-1.5 text-muted-foreground tabular-nums">{plural(r.score, 'point')}</span>}</td>}
                  {columns.map(([id]) => { const a = r.answers.find(x => x.field === id), text = textOf(a); return <td key={id} title={text}><span className="flex max-w-60 items-center gap-1">{!!a?.files?.length && <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />}<span className="truncate">{text}</span></span></td> })}
                  {from && <td className="whitespace-nowrap text-muted-foreground">{cameFrom(r.visit)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasNextPage && <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>Show more</Button>}
      <AnswerSheet form={form} row={row} open={!!open && (!!row || hasNextPage)} onClose={() => set({ answer: null })} mayDelete={may('delete')} />
    </div>
  )
}

const Pair = ({ label, children }: { label: string; children: ReactNode }) => <div className="space-y-0.5"><dt className="text-[13px] text-pretty text-muted-foreground">{label}</dt><dd className="whitespace-pre-wrap wrap-anywhere">{children}</dd></div>
function AnswerSheet({ form, row, open, onClose, mayDelete }: { form: FormView; row: FormAnswerRow | undefined; open: boolean; onClose: () => void; mayDelete: boolean }) {
  const confirm = useConfirm(), sheet = useSheet(), v = row?.visit
  const remove = async () => {
    if (!row || !await confirm({ title: 'Delete this answer?', description: `What ${nameOf(row)} answered is deleted for good. ${row.contactId ? 'The contact stays.' : ''}`.trim(), action: 'Delete', destructive: true })) return
    onClose()
    try { await api.del(`/forms/${form.id}/answers/${row.id}`); toast('Answer deleted') } catch (err) { showError(err) }
  }
  const where = v && [['Came from', [cameFrom(v), how(v)].filter(Boolean).join(', ')], ['Link tag', v.tag], ['Filled in on', pageOf(v.page)], ['First page they saw', v.landing && pathOf(v.landing) !== pathOf(v.page) ? pageOf(v.landing) : ''], ['Place', [v.city, v.country].filter(Boolean).join(', ')], ['Device', v.device]].filter(([, text]) => text) as [string, string][] | null | undefined
  return (
    <Sheet open={open} onOpenChange={o => { if (!o) onClose() }}>
      <SheetContent className="w-full gap-0 sm:max-w-md" onOpenAutoFocus={e => e.preventDefault()}>
        {!row ? <div className="space-y-4 p-4"><SheetTitle className="sr-only">Answer</SheetTitle><SheetDescription className="sr-only">Loading</SheetDescription><Skeleton className="h-10 w-48" /><Skeleton className="h-40" /></div> : (
          <>
            <SheetHeader className="flex-row items-center gap-3 border-b pr-12"><ContactAvatar name={nameOf(row)} /><div className="min-w-0"><SheetTitle className="truncate">{nameOf(row)}</SheetTitle><SheetDescription className="text-[13px]">{dateTime(row.createdAt)}</SheetDescription></div></SheetHeader>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
              {(row.result || row.score != null) && <div className="flex items-baseline justify-between gap-3 rounded-lg bg-muted px-3.5 py-2.5"><span className="font-medium">{row.result ?? 'Score'}</span>{row.score != null && <span className="shrink-0 text-[13px] text-muted-foreground tabular-nums">{plural(row.score, 'point')}</span>}</div>}
              <dl className="space-y-4">{row.answers.map(a => <Pair key={a.field} label={a.label}>{a.files?.length ? <span className="flex flex-col items-start gap-1">{a.files.map(f => <a key={f.id} href={fileUrl(f)} target="_blank" rel="noreferrer" className="flex flex-col items-start gap-1.5 text-brand hover:underline">{kindOf(f) === 'image' && <img src={fileUrl(f)} alt="" loading="lazy" className="mt-1 max-h-40 max-w-full rounded-md border" />}<span className="inline-flex items-center gap-1.5"><Paperclip className="size-3.5 shrink-0" />{f.name}<span className="text-xs text-muted-foreground">{fileSize(f.size)}</span></span></a>)}</span> : textOf(a) || <span className="text-muted-foreground">Left empty</span>}</Pair>)}</dl>
              {!!where?.length && <section aria-label="Where from" className="space-y-1.5 border-t pt-4 text-[13px]">{where.map(([k, text]) => <p key={k} className="flex justify-between gap-4"><span className="shrink-0 text-muted-foreground">{k}</span><span className="min-w-0 truncate text-right" title={text}>{text}</span></p>)}</section>}
            </div>
            <SheetFooter className="flex-row items-center border-t">
              {row.contactId ? <Button variant="outline" size="sm" onClick={() => sheet.open('contact', row.contactId!)}>Open contact</Button> : <p className="text-[13px] text-pretty text-muted-foreground">Not a contact, because there is no email or phone.</p>}
              {mayDelete && <Button variant="ghost" size="icon-sm" className="ml-auto text-muted-foreground" aria-label="Delete this answer" title="Delete" onClick={() => void remove()}><Trash2 /></Button>}
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}
