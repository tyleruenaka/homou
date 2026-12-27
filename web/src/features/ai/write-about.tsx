import { useMutation } from '@tanstack/react-query'
import { Sparkles, Undo2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { useAiConnected } from './data'
import { AiNotice, asProblem, NOT_CONNECTED } from './notice'

export function useWriteAbout(website: string, value: string, onWrite: (text: string) => void) {
  const connected = useAiConnected(), [mine, setMine] = useState(''), written = useRef(''), now = useRef(value)
  now.current = value
  const ask = useMutation({ onError: () => {}, mutationFn: (text: string) => (connected === false ? Promise.reject(Object.assign(new Error(''), NOT_CONNECTED)) : api.post<{ text: string }>('/ai/about', { website, text })) })
  const write = () => ask.mutate(value, { onSuccess: ({ text }) => {
    if (now.current !== value) return
    if (value.trim() && value !== written.current) setMine(value)
    written.current = text
    onWrite(text)
  } })
  return { write, busy: ask.isPending, problem: ask.error && asProblem(ask.error), mine, back: () => { setMine(value === written.current ? '' : value); onWrite(mine) } }
}

export function WriteAbout({ website, value, onWrite, onNoWebsite }: { website: string; value: string; onWrite: (text: string) => void; onNoWebsite?: () => void }) {
  const { write, busy, problem, mine, back } = useWriteAbout(website, value, onWrite)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1">
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { if (website) write(); else onNoWebsite?.() }}>{busy ? <Spinner /> : <Sparkles className="text-brand" />}{busy ? 'Reading your website' : 'Write with AI'}</Button>
        {mine && !busy && <Button type="button" size="sm" variant="ghost" onClick={back}><Undo2 />Back to mine</Button>}
      </div>
      {problem && (problem.code === 'unreadable' ? <p role="alert" className="text-[13px] text-pretty text-destructive">{problem.message}</p> : <AiNotice problem={problem} use="have this written for you" onRetry={write} className="rounded-lg border p-3" />)}
    </div>
  )
}
