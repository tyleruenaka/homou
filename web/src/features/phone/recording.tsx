import { useMutation } from '@tanstack/react-query'
import { ExternalLink, Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { clock, readSaid, type Writing } from '@shared/calls'
import { FIRST_ID } from '@shared/team'
import type { Call } from '@shared/types'
import { usePeople } from '@/components/app/person'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Spinner } from '@/components/ui/spinner'
import { fileUrl } from '@/features/files/files'
import { useMay } from '@/features/records/assign'
import { api, showError } from '@/lib/api'
import { usePref } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { useIsRecorded } from './numbers'
import { usePhone } from './phone-provider'

const SPEEDS = [1, 1.25, 1.5, 2]
/** Only one recording plays at a time. */
let playing: HTMLAudioElement | null = null
export type Sound = { on: boolean; at: number; length: number; speed: number; toggle: () => void; /** Goes on from there. */ playFrom: (sec: number) => void; seek: (sec: number) => void; faster: () => void }
/** The recording of one call. It is only fetched when somebody plays it. `seconds`: how long the call was, until the file says it. */
export function useSound(fileId: string | null | undefined, seconds: number): Sound {
  const audio = useRef<HTMLAudioElement | null>(null), [on, setOn] = useState(false), [at, setAt] = useState(0), [loaded, setLoaded] = useState<number>(), [speed, setSpeed] = usePref('recording_speed', 1), onPhone = !!usePhone().live, length = loaded ?? seconds
  useEffect(() => () => { audio.current?.pause(); audio.current = null }, [fileId])
  // Nobody hears a caller over a recording.
  useEffect(() => { if (onPhone) audio.current?.pause() }, [onPhone])
  const open = () => {
    if (audio.current) return audio.current
    const a = audio.current = new Audio(fileUrl({ id: fileId! }))
    a.currentTime = at
    a.addEventListener('play', () => { if (playing !== a) playing?.pause(); playing = a; setOn(true) })
    for (const over of ['pause', 'ended']) a.addEventListener(over, () => setOn(false))
    a.addEventListener('error', () => lost(a))
    a.addEventListener('timeupdate', () => setAt(a.currentTime))
    a.addEventListener('durationchange', () => { if (Number.isFinite(a.duration)) setLoaded(a.duration) })
    return a
  }
  /** It did not load, or the connection went in the middle. The next click fetches it again and goes on from there. */
  const lost = (a: HTMLAudioElement) => { if (audio.current !== a) return; audio.current = playing = null; setOn(false); toast.error('The recording cannot be played right now') }
  const play = () => { const a = open(); a.playbackRate = speed; a.play().catch((err: Error) => { if (err.name !== 'AbortError') lost(a) }) }
  const seek = (sec: number) => { open().currentTime = sec; setAt(sec) }
  return {
    on, at, length, speed, seek, toggle: () => (on ? audio.current!.pause() : play()), playFrom: sec => { seek(sec); play() },
    faster: () => { const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; setSpeed(next); if (audio.current) audio.current.playbackRate = next },
  }
}
export const PlayButton = ({ sound, what, className }: { sound: Sound; what: string; className?: string }) => <Button type="button" variant="ghost" size="icon-sm" aria-label={sound.on ? 'Pause' : `Play the ${what}`} className={className} onClick={sound.toggle}>{sound.on ? <Pause className="fill-current" /> : <Play className="fill-current" />}</Button>
/** Where it is, how long it goes on and how fast. */
export function PlayBar({ sound: { at, length, speed, seek, faster } }: { sound: Sound }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 text-xs text-muted-foreground tabular-nums">
      <Slider aria-label="Place in the recording" aria-valuetext={`${clock(at)} of ${clock(length)}`} min={0} max={Math.max(1, length)} step={1} value={[Math.min(at, length)]} onValueChange={([sec]) => seek(sec)} className="[&_[data-slot=slider-range]]:bg-brand [&_[data-slot=slider-thumb]]:size-3 [&_[data-slot=slider-thumb]]:border-brand [&_[data-slot=slider-thumb]]:bg-brand" />
      <span className="shrink-0">{clock(at)} / {clock(length)}</span>
      <Button type="button" variant="ghost" size="xs" aria-label={`Speed ${speed} times. Change it`} title="Speed" className="w-11 shrink-0 text-muted-foreground tabular-nums" onClick={faster}>{speed}×</Button>
    </div>
  )
}

/** Twilio has a recording ready a moment after the call. `line`: which of your numbers it was on. */
export function useOnItsWay(call: Pick<Call, 'status' | 'startedAt' | 'durationSec'> & { recordingFileId?: string | null } | null | undefined, line: string | null | undefined) {
  const recorded = useIsRecorded(line ?? undefined)
  return recorded && call?.status === 'completed' && call.durationSec > 0 && call.recordingFileId == null && Date.now() - call.startedAt - call.durationSec * 1000 < 5 * 60_000
}
export const OnItsWay = () => <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground"><Spinner className="size-3.5" />The recording is on its way.</p>

/** What was said, who said it and when, or how far that is. A click on a time plays from there. */
export function WrittenCall({ call: { id, transcript, writing, memberId }, them, sound }: { call: Pick<Call, 'id' | 'transcript' | 'memberId'> & { writing?: Writing }; them: string; sound?: Sound }) {
  const { callIt } = usePeople(), may = useMay(), again = useMutation({ mutationFn: () => api.post(`/phone/calls/${id}/write`), onError: showError })
  if (!transcript) return !writing ? null : writing.failed === null ? <p role="status" className="flex items-center gap-2 text-[13px] text-muted-foreground"><Spinner className="size-3.5" />The transcript is being written. That takes a minute or two.</p> : (
    <div className="space-y-2 text-[13px]">
      <p className="text-pretty"><span className="font-medium">No transcript.</span> <span className="text-muted-foreground">{writing.failed}</span></p>
      <div className="flex flex-wrap gap-2">{writing.link && <Button asChild variant="outline" size="xs"><a href={writing.link} target="_blank" rel="noreferrer">Open Twilio<ExternalLink /></a></Button>}{may('calls') && <Button variant="outline" size="xs" disabled={again.isPending} onClick={() => again.mutate()}>Try again</Button>}</div>
    </div>
  )
  const said = readSaid(transcript), now = said && sound && (sound.on || sound.at > 0) ? said.findLastIndex(t => t.at <= sound.at + 0.5) : -1
  if (!said) return <p className="border-l-2 pl-3 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground select-text">{transcript}</p>
  return (
    <ol className="space-y-2.5 text-[13px] leading-relaxed select-text">
      {said.map((t, i) => (
        <li key={i} aria-current={i === now || undefined} className={cn('border-l-2 pl-3', i === now ? 'border-brand' : 'border-border')}>
          <p className="flex items-baseline gap-2"><span className={cn('min-w-0 truncate font-medium', t.who === 'them' && 'text-brand')}>{t.who === 'us' ? callIt(memberId ?? FIRST_ID) || 'You' : them}</span>{sound ? <button type="button" aria-label={`Play from ${clock(t.at)}`} className="shrink-0 rounded-sm text-xs text-muted-foreground tabular-nums outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={() => sound.playFrom(t.at)}>{clock(t.at)}</button> : <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{clock(t.at)}</span>}</p>
          <p className="wrap-anywhere text-muted-foreground">{t.text}</p>
        </li>
      ))}
    </ol>
  )
}
