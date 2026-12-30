import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { useDeferredValue, useState } from 'react'
import { SearchInput } from '@/components/app/search-input'
import { api, qs } from '@/lib/api'
import { cn } from '@/lib/utils'

export type Drawing = { name: string; body: string }
export const Drawn = ({ body, className }: { body: string; className?: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn('size-5', className)} dangerouslySetInnerHTML={{ __html: body }} />
export function IconPicker({ value, onPick }: { value?: string; onPick: (icon: Drawing) => void }) {
  const [text, setText] = useState(''), q = useDeferredValue(text.trim()), { data } = useQuery({ queryKey: ['site-icons', q], queryFn: () => api.get<Drawing[]>(`/sites/icons${qs({ q, limit: 72 })}`), placeholderData: keepPreviousData })
  return (
    <div className="space-y-2">
      <SearchInput value={text} onChange={setText} placeholder="Search icons" className="sm:w-full" />
      <div className="grid max-h-56 grid-cols-6 gap-1 overflow-y-auto">
        {data?.map(icon => <button key={icon.name} type="button" title={icon.name.replace('social:', '').replace(/-/g, ' ')} aria-label={icon.name} aria-pressed={icon.name === value} onClick={() => onPick(icon)} className="grid aspect-square place-items-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:bg-accent aria-pressed:text-brand"><Drawn body={icon.body} /></button>)}
      </div>
      {data && !data.length && <p className="text-xs text-muted-foreground">No icon for that. Try another word.</p>}
    </div>
  )
}
