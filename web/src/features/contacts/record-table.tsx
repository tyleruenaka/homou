import { columnResizingFeature, columnSizingFeature, functionalUpdate, tableFeatures, useTable, type ColumnDef, type ColumnSizingState } from '@tanstack/react-table'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { ListSort } from '@shared/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'

/** `descFirst` columns (dates, amounts) sort newest or largest first on the first click. `bare` cells fill the whole box, for values you change in place. `min` is how narrow a column may get before the table scrolls sideways. */
export type RecordColumn<T> = { id: string; label: string; folder?: string | null; width: number; min?: number; right?: boolean; descFirst?: boolean; bare?: boolean; cell: (row: T) => ReactNode }
const features = tableFeatures({ columnSizingFeature, columnResizingFeature })
const EXTRA = 10, HEADER = 36, STEP = 50
const places = new Map<string, { top: number; cursor: number; from: number; n: number }>()
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
const overlayOpen = () => !!document.querySelector('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')
/** Single-key shortcuts must not fire while someone is typing or a menu is open. */
export const keysBusy = (e: KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typing(e.target) || overlayOpen()

type Props<T> = {
  /** Names this exact list (filters included). Scroll position is remembered per value. */
  place: string
  /** Column widths are saved under this name. */
  name: string
  columns: RecordColumn<T>[]
  /** Every id in order, including rows that are not loaded yet. */
  ids: string[]
  rowAt: (index: number) => T | undefined
  onRange?: (first: number, last: number) => void
  sort: ListSort
  onSort: (sort: ListSort) => void
  onOpen: (id: string) => void
  onPeek?: (id: string) => void
  /** The key A, with the row that has the focus. */
  onAssign?: (id: string) => void
  /** The one that is open in the sheet. It is marked, and scrolled into view when it changes. */
  openId?: string | null
  selected?: Set<string>
  onSelect?: (next: Set<string>) => void
  rowHeight?: number
  loading?: boolean
  empty?: ReactNode
  /** For ids that are no record: a line across the whole table, such as a heading, or null for a row that is still being filled in. */
  band?: (id: string) => ReactNode
  /** More for one row, such as how it stands out or what its keys do. */
  rowProps?: (id: string) => ComponentProps<'tr'> | undefined
}
export function RecordTable<T extends { id: string } & ({ name: string } | { title: string })>({ place, name, columns, ids: all, rowAt, onRange, sort, onSort, onOpen, onPeek, onAssign, openId, selected, onSelect, rowHeight = 44, loading = false, empty, band, rowProps }: Props<T>) {
  const box = useRef<HTMLDivElement>(null)
  const paged = !band, start = { from: 0, n: STEP, ...places.get(place) }, [held, setHeld] = useState({ place, from: start.from, n: start.n }), at = openId ? all.indexOf(openId) : -1
  const { from: asked, n } = held.place === place ? held : start, from = Math.min(asked, Math.max(0, Math.floor((all.length - 1) / STEP) * STEP))
  const [followed, setFollowed] = useState<string | null>(null), isNew = at >= 0 && openId !== followed
  if (isNew || (followed && !openId)) setFollowed(openId ?? null)
  if ((isNew || !paged) && (at >= from + n || (at >= 0 && at < from))) setHeld({ place, from: paged ? Math.floor(at / STEP) * STEP : 0, n: paged ? STEP : at + STEP })
  const ids = useMemo(() => all.slice(from, from + n), [all, from, n]), total = ids.length, more = !paged && total < all.length, records = useMemo(() => (band ? all.filter(id => band(id) === undefined) : ids), [all, ids, band])
  const [view, setView] = useState({ first: 0, count: 30 })
  const [focus, setCursor] = useState(-1), cursor = Math.min(focus, total - 1)
  const anchor = useRef(-1), topOfPage = useRef<number | null>(null)
  useEffect(() => { anchor.current = -1 }, [place, from, sort.by, sort.dir])
  useLayoutEffect(() => { if (topOfPage.current !== null) box.current!.scrollTop = topOfPage.current; topOfPage.current = null }, [from])
  const first = Math.max(0, Math.min(view.first, total - view.count) - EXTRA), last = Math.min(total, view.first + view.count + EXTRA)
  useEffect(() => { onRange?.(from + first, from + last) }, [from, first, last, onRange])
  useEffect(() => { if (more && view.first + view.count > n - EXTRA) setHeld({ place, from: 0, n: n + STEP }) }, [more, view, n, place])

  // Without the 4px that the handle of the last column reaches past it, or the table scrolls sideways by a hair.
  const [width, setWidth] = useState(0)
  const measure = () => { const el = box.current; if (el) setWidth(el.clientWidth - 4); if (el) setView(v => { const next = { first: Math.floor(el.scrollTop / rowHeight), count: Math.ceil(el.clientHeight / rowHeight) }; return next.first === v.first && next.count === v.count ? v : next }) }
  const blank = !loading && !total && !!empty
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const saved = places.get(place)
    el.scrollTop = loading ? 0 : saved?.top ?? 0
    setCursor(saved?.cursor ?? -1)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [place, loading, rowHeight, blank])
  const remember = (at: number) => places.set(place, { top: box.current?.scrollTop ?? 0, cursor: at, from, n })

  const [savedWidths, saveWidths] = usePref<ColumnSizingState>(`${name}_widths`, {})
  const [dragWidths, setDragWidths] = useState<ColumnSizingState | null>(null)
  const columnSizing = dragWidths ?? savedWidths
  const pad = onSelect ? 44 : 12
  // Room to spare goes to the columns, so less text is cut off.
  const full = columns.reduce((n, c) => n + c.width, 0), slack = columns.reduce((n, c) => n + c.width - (c.min ?? c.width), 0)
  const grow = Math.max(1, (width - pad) / full), tight = slack ? Math.min(1, Math.max(0, (full + pad - width) / slack)) : 0
  const defs = useMemo(() => columns.map((c): ColumnDef<typeof features, T> => ({ id: c.id, header: c.label, size: Math.floor(c.width * grow - (c.width - (c.min ?? c.width)) * tight), minSize: 72, maxSize: 640, cell: ({ row }) => c.cell(row.original) })), [columns, grow, tight])
  const slots = useMemo(() => Array.from({ length: Math.max(0, last - first) }, (_, i) => rowAt(from + first + i)), [from, first, last, rowAt])
  const data = useMemo(() => slots.filter(r => r !== undefined), [slots])
  const table = useTable({ features, columns: defs, data, getRowId: r => r.id, columnResizeMode: 'onChange', state: { columnSizing }, onColumnSizingChange: next => setDragWidths(functionalUpdate(next, columnSizing)) })
  const resizing = table.state.columnResizing.isResizingColumn
  useEffect(() => { if (!resizing && dragWidths) { saveWidths(dragWidths); setDragWidths(null) } }, [resizing, dragWidths, saveWidths])

  const toggle = (index: number, range: boolean) => {
    if (!selected || !onSelect) return
    const next = new Set(selected), on = !selected.has(ids[index])
    const [from, to] = range && anchor.current >= 0 ? [Math.min(anchor.current, index), Math.max(anchor.current, index)] : [index, index]
    for (const id of ids.slice(from, to + 1)) if (!on) next.delete(id); else if (band?.(id) === undefined) next.add(id)
    anchor.current = index
    onSelect(next)
  }
  const open = (index: number) => { setCursor(index); remember(index); onOpen(ids[index]) }
  const reveal = (index: number) => {
    const el = box.current!, top = index * rowHeight
    setCursor(index)
    if (top < el.scrollTop) el.scrollTop = top
    if (top + rowHeight + HEADER > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight + HEADER - el.clientHeight
    remember(index)
  }
  const turnTo = (to: number, cursor = -1) => { setHeld({ place, from: to, n: STEP }); setCursor(cursor); box.current!.scrollTop = Math.max(0, cursor) * rowHeight; if (to !== from) topOfPage.current = Math.max(0, cursor) * rowHeight; places.set(place, { top: box.current!.scrollTop, cursor, from: to, n: STEP }) }
  const move = (by: 1 | -1) => {
    if (paged && cursor + by >= total && from + STEP < all.length) return turnTo(from + STEP, 0)
    if (paged && cursor === 0 && by < 0 && from) return turnTo(from - STEP, STEP - 1)
    let to = Math.max(0, Math.min(total - 1, cursor + by))
    while (band?.(ids[to])) { to += by; if (to < 0 || to >= total) return }
    // Otherwise Enter would press the column heading clicked last instead of opening this row.
    ;(document.activeElement as HTMLElement | null)?.blur()
    reveal(to)
  }
  // One that was just added shows up in the list a moment later, so this waits for it.
  const shown = useRef<string | null>(null)
  useEffect(() => {
    if (!openId) shown.current = null
    if (!openId || shown.current === openId || loading) return
    const index = ids.indexOf(openId)
    if (index < 0) return
    shown.current = openId
    // The row being filled in can be far off, also when it was marked before.
    if (index !== cursor || band) reveal(index)
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (keysBusy(e) || !total) return
      const act: Record<string, () => void> = {
        j: () => move(1), ArrowDown: () => move(1), k: () => move(-1), ArrowUp: () => move(-1),
        ...(cursor >= 0 && !(e.target instanceof HTMLElement && e.target.closest('a,button')) ? { Enter: () => open(cursor), ...(onPeek ? { ' ': () => onPeek(ids[cursor]) } : {}) } : {}),
        ...(cursor >= 0 && onAssign && !selected?.size ? { a: () => onAssign(ids[cursor]) } : {}),
        ...(cursor >= 0 && onSelect ? { x: () => toggle(cursor, false) } : {}),
        ...(selected?.size && onSelect ? { Escape: () => onSelect(new Set()) } : {}),
      }
      if (!act[e.key]) return
      e.preventDefault()
      act[e.key]()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (blank) return <div className="grid h-full place-items-center overflow-auto">{empty}</div>
  const headers = table.getHeaderGroups()[0]?.headers ?? []
  const byId = new Map(table.getRowModel().rows.map(r => [r.id, r]))
  const pickAll = () => { const next = new Set(selected); for (const id of records) if (allOn) next.delete(id); else next.add(id); onSelect!(next) }
  const allOn = records.length > 0 && !!selected && selected.size >= records.length && records.every(id => selected.has(id))
  const spans = headers.length + 2
  return (
    <div className="flex h-full flex-col">
    <div ref={box} data-table className={cn('min-h-0 flex-1 overflow-auto', !!selected?.size && 'pb-15')} onScroll={() => { measure(); box.current!.toggleAttribute('data-down', box.current!.scrollTop > 0); box.current!.toggleAttribute('data-across', box.current!.scrollLeft > 0); if (!loading) places.set(place, { top: box.current!.scrollTop, cursor, from, n }) }}>
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm" style={{ minWidth: table.getTotalSize() + pad }}>
        <colgroup><col style={{ width: pad }} />{headers.map(h => <col key={h.id} style={{ width: h.getSize() }} />)}<col /></colgroup>
        <thead className="sticky top-0 z-20">
          <tr>
            <th className="sticky left-0 z-10 h-9 border-b bg-[var(--head,var(--background))] pl-4 text-left align-middle">
              {onSelect && <Checkbox aria-label={`${allOn ? 'Clear' : 'Select'} ${paged && all.length > total ? `the ${total} on this page` : `all ${records.length}`}`} className="align-middle" disabled={!records.length} checked={allOn || (selected?.size ? 'indeterminate' : false)} onCheckedChange={pickAll} />}
            </th>
            {headers.map((h, i) => {
              const c = columns[i], on = sort.by === c.id
              return (
                <th key={h.id} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('group/th relative h-9 border-b bg-[var(--head,var(--background))] p-0 text-left', !i && 'sticky z-10')} style={i ? undefined : { left: pad }}>
                  <button type="button" onClick={() => { if (paged) turnTo(0); onSort({ by: c.id, dir: on ? (sort.dir === 'asc' ? 'desc' : 'asc') : c.descFirst ? 'desc' : 'asc' }) }} className={cn('flex h-full w-full items-center gap-1 px-2 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset', c.right && 'justify-end pr-5', on && 'text-foreground')}>
                    <span className="truncate"><table.FlexRender header={h} /></span>{on && (sort.dir === 'asc' ? <ArrowUp className="size-3 shrink-0" /> : <ArrowDown className="size-3 shrink-0" />)}
                  </button>
                  <div aria-hidden onMouseDown={h.getResizeHandler()} onTouchStart={h.getResizeHandler()} className={cn('absolute inset-y-1.5 -right-1 z-10 w-2 cursor-col-resize touch-none opacity-0 group-hover/th:opacity-100 after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-border', h.column.getIsResizing() && 'opacity-100 after:bg-brand')} />
                </th>
              )
            })}
            <th className="border-b bg-[var(--head,var(--background))]" />
          </tr>
        </thead>
        <tbody>
          {first > 0 && <tr aria-hidden><td colSpan={spans} style={{ height: first * rowHeight }} /></tr>}
          {loading && !total ? Array.from({ length: 12 }, (_, i) => <BlankRow key={i} columns={headers.length} height={rowHeight} />) : slots.map((record, i) => {
            const index = first + i, id = ids[index], row = record && byId.get(record.id), line = band?.(id), more = rowProps?.(id)
            if (line) return <tr key={id} style={{ height: rowHeight }}><td colSpan={spans} className="border-b p-0">{line}</td></tr>
            if (!row) return <BlankRow key={id} columns={headers.length} height={rowHeight} />
            const picked = selected?.has(id) ?? false
            return (
              <tr key={id} {...more} aria-selected={picked} data-row={index} onFocus={band && (() => setCursor(index))} onClick={e => {
                // Clicks in a menu that belongs to this row come through here too, although the menu is somewhere else.
                if (!e.currentTarget.contains(e.target as Node)) return
                const control = (e.target as HTMLElement).closest('a,button,input')
                // The name is a real link, so ⌘-click opens a tab. A plain click comes through here.
                if (control && (!control.hasAttribute('data-open') || e.metaKey || e.ctrlKey || e.shiftKey)) return
                e.preventDefault()
                open(index)
              }}
                className={cn('group/row cursor-pointer [--row:var(--rest,var(--background))] hover:[--row:color-mix(in_oklab,var(--muted)_55%,var(--background))]', index === cursor && '[--row:var(--muted)] hover:[--row:var(--muted)]', picked && '[--row:var(--brand-soft)] hover:[--row:var(--brand-soft)]', more?.className)} style={{ height: rowHeight }}>
                <td className="sticky left-0 z-10 border-b bg-(--row) pl-4">{onSelect && line === undefined && <Checkbox aria-label={`Select ${'name' in record ? record.name : record.title}`} className="align-middle" checked={picked} onClick={e => toggle(index, e.shiftKey)} />}</td>
                {row.getAllCells().map((cell, n) => <td key={cell.id} className={cn('truncate border-b bg-(--row)', columns[n]?.bare ? 'p-0' : 'px-2', columns[n]?.right && 'text-right tabular-nums', columns[n]?.right && !columns[n].bare && 'pr-5', !n && 'sticky z-10')} style={n ? undefined : { left: pad }}><table.FlexRender cell={cell} /></td>)}
                <td className="border-b bg-(--row)" />
              </tr>
            )
          })}
          {last < total && <tr aria-hidden><td colSpan={spans} style={{ height: (total - last) * rowHeight }} /></tr>}
        </tbody>
      </table>
    </div>
    {paged && all.length > STEP && (
      <div className="flex h-11 shrink-0 items-center gap-x-3 overflow-hidden border-t px-4 text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">
        <span role="status">{(from + 1).toLocaleString()} to {(from + total).toLocaleString()} of {all.length.toLocaleString()}</span>
        <Pages count={Math.ceil(all.length / STEP)} at={from / STEP} onPick={n => turnTo(n * STEP)} />
      </div>
    )}
    </div>
  )
}
function Pages({ count, at, onPick }: { count: number; at: number; onPick: (n: number) => void }) {
  const near = [...new Set([0, at - 1, at, at + 1, count - 1])].filter(n => n >= 0 && n < count)
  return (
    <nav aria-label="Pages" className="ml-auto flex items-center gap-1">
      <Button variant="ghost" size="xs" disabled={!at} onClick={() => onPick(at - 1)}>Previous</Button>
      {near.map((n, i) => <span key={n} className="flex items-center gap-1 max-sm:hidden">{i > 0 && n - near[i - 1] > 1 && <span aria-hidden>…</span>}<Button variant={n === at ? 'secondary' : 'ghost'} size="xs" aria-label={`Page ${n + 1}`} aria-current={n === at ? 'page' : undefined} className="min-w-7 px-1.5" onClick={() => onPick(n)}>{(n + 1).toLocaleString()}</Button></span>)}
      <Button variant="ghost" size="xs" disabled={at >= count - 1} onClick={() => onPick(at + 1)}>Next</Button>
    </nav>
  )
}
const BlankRow = ({ columns, height }: { columns: number; height: number }) => (
  <tr aria-hidden style={{ height }}><td className="border-b pl-4"><Skeleton className="size-4" /></td>{Array.from({ length: columns }, (_, i) => <td key={i} className="border-b px-2"><Skeleton className={cn('h-3.5', i ? 'w-2/3' : 'w-4/5')} /></td>)}<td className="border-b" /></tr>
)
