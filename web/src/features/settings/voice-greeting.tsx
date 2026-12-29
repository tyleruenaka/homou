import { Mic, Square, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { PhoneStatus } from '@shared/views'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { fileUrl } from '@/features/files/files'
import { Timer } from '@/features/phone/timer'
import { checkMicrophone } from '@/features/phone/use-line'
import { api, showError, uploadFile } from '@/lib/api'
import { phoneSound } from '@/lib/phone-sound'
import { useChange } from './phone'

/** `who`: a number, the id of a person, or "all". */
const at = (who: string) => `/phone/greetings/${encodeURIComponent(who)}`
/** A greeting in one's own voice: say it or take a file, listen to it, use it, or go back to the written one. */
export function VoiceGreeting({ who, spoken }: { who: string; spoken: PhoneStatus['spoken'][string] | undefined }) {
  const recorder = useRef<MediaRecorder | null>(null), input = useRef<HTMLInputElement>(null)
  const [since, setSince] = useState<number>(), [ready, setReady] = useState<{ file: File; url: string }>(), [busy, setBusy] = useState(false)
  const use = useChange(async (file: File) => api.put<PhoneStatus>(at(who), { fileId: (await uploadFile<{ id: string }>(file, { folder: 'Greetings' })).id })), back = useChange(() => api.del<PhoneStatus>(at(who)))
  useEffect(() => () => { if (ready) URL.revokeObjectURL(ready.url) }, [ready])
  useEffect(() => () => { const r = recorder.current; if (r?.state === 'recording') { r.onstop = null; r.stop() } r?.stream.getTracks().forEach(t => t.stop()) }, [])
  const take = async (source: Blob) => {
    setBusy(true)
    try { const file = await phoneSound(source); setReady({ file, url: URL.createObjectURL(file) }) } catch (err) { showError(err) }
    setBusy(false)
  }
  const record = async () => {
    setReady(undefined)
    try {
      await checkMicrophone()
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }), r = recorder.current = new MediaRecorder(stream), parts: Blob[] = []
      r.ondataavailable = e => { parts.push(e.data) }
      r.onstop = () => { stream.getTracks().forEach(t => t.stop()); setSince(undefined); void take(new Blob(parts, { type: r.mimeType })) }
      r.start()
      setSince(Date.now())
    } catch (err) { showError(err) }
  }
  const player = (src: string, label: string) => <audio key={src} controls preload="metadata" src={src} aria-label={label} className="h-9 w-full max-w-md" />
  if (since) return <div className="flex h-9 items-center gap-3"><span className="size-2 animate-pulse rounded-full bg-destructive" /><span role="status">Recording</span><Timer since={since} /><Button size="sm" variant="outline" onClick={() => recorder.current?.stop()}><Square />Stop</Button></div>
  if (ready) return (
    <div className="space-y-2">
      {player(ready.url, 'Your new greeting')}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={use.isPending} onClick={() => use.mutate(ready.file, { onSuccess: () => { setReady(undefined); toast.success('Callers hear it from now on') } })}>{use.isPending && <Spinner />}{use.isPending ? 'Handing it to Twilio' : 'Use it'}</Button>
        <Button size="sm" variant="outline" disabled={use.isPending} onClick={() => void record()}>Record again</Button>
        <Button size="sm" variant="ghost" disabled={use.isPending} onClick={() => setReady(undefined)}>Cancel</Button>
      </div>
    </div>
  )
  return (
    <div className="space-y-2">
      {spoken && player(fileUrl({ id: spoken.fileId }), 'The greeting callers hear')}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || back.isPending} onClick={() => void record()}><Mic />{spoken ? 'Record again' : 'Record your own'}</Button>
        <Button size="sm" variant={spoken ? 'outline' : 'ghost'} disabled={busy || back.isPending} onClick={() => input.current?.click()}>{busy ? <Spinner /> : <Upload />}Add a file</Button>
        {spoken && <Button size="sm" variant="ghost" disabled={busy || back.isPending} onClick={() => back.mutate(undefined, { onSuccess: () => { toast.success('Callers hear the written one again') } })}>{back.isPending && <Spinner />}Use the written one</Button>}
      </div>
      <input ref={input} type="file" accept="audio/*" hidden aria-label="A recording" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void take(file) }} />
    </div>
  )
}
