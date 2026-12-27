import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { COMPANY } from '@shared/models'
import { macApp, tellApp } from '@/features/leads/app'
import { useModels } from '@/features/models/data'
import { checkMicrophone } from '@/features/phone/use-line'
import { api, showError } from '@/lib/api'
import { draftOf, setDraft } from './store'

type Listener = {
  lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null
}
const own = () => { const w = window as { SpeechRecognition?: new () => Listener; webkitSpeechRecognition?: new () => Listener }; return w.SpeechRecognition ?? w.webkitSpeechRecognition }
const MOST = 300_000
const join = (before: string, said: string) => (!said || !before || /\s$/.test(before) ? before + said : `${before} ${said}`)
const base64 = (blob: Blob) => new Promise<string>((done, no) => { const r = new FileReader(); r.onload = () => done(String(r.result).split(',')[1] ?? ''); r.onerror = () => no(r.error); r.readAsDataURL(blob) })
const NOTHING = 'Nothing was heard. Check your microphone and try again.'

export function useDictation(threadId: string | null, box: () => HTMLTextAreaElement | null | undefined) {
  const { data: view } = useModels(), company = view?.listens
  const [since, setSince] = useState<number>(), [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ about: 'mac' | 'none'; text: string } | null>(null), say = (about: 'mac' | 'none') => setNote({ about, text: draftOf(threadId).text })
  const halt = useRef<((drop?: boolean) => void) | null>(null), at = useRef(threadId), here = () => at.current === threadId
  useEffect(() => { at.current = threadId; return () => { at.current = undefined as never; halt.current?.(); halt.current = null; setSince(undefined); setBusy(false); setNote(null) } }, [threadId])
  const way = company ? 'company' as const : macApp ? (macApp.dictates ? 'mac' as const : null) : own() ? 'browser' as const : null

  const toBox = () => { const el = box(), on = document.activeElement; if (matchMedia('(pointer: fine)').matches && (on === document.body || el?.form?.contains(on))) el?.focus() }
  const write = async (sound: Blob, seconds: number) => {
    if (here()) setBusy(true)
    try {
      const { text } = await api.post<{ text: string }>('/ai/listen', { audio: await base64(sound), mime: sound.type, seconds })
      if (text) setDraft(threadId, d => ({ text: join(d.text, text) })); else toast(NOTHING)
      if (here()) toBox()
    } catch (err) { toast.error((err as Error).message, { duration: 60_000, action: { label: 'Try again', onClick: () => void write(sound, seconds) } }) }
    if (here()) setBusy(false)
  }
  const record = async () => {
    let gone = false
    halt.current = () => { gone = true }
    setBusy(true)
    try {
      await checkMicrophone()
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }), off = () => stream.getTracks().forEach(t => t.stop())
      if (gone) return off()
      const r = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 }), parts: Blob[] = [], from = Date.now(), stop = () => { if (r.state === 'recording') r.stop() }, full = setTimeout(stop, MOST)
      r.ondataavailable = e => { parts.push(e.data) }
      r.onstop = () => { clearTimeout(full); off(); if (here()) { halt.current = null; setSince(undefined) } void write(new Blob(parts, { type: r.mimeType }), Math.min(MOST, Date.now() - from) / 1000) }
      halt.current = stop
      r.start()
      setSince(from)
    } catch (err) { showError(err) } finally { if (here()) setBusy(false) }
  }
  const hear = () => {
    const r = new (own()!)()
    let before = draftOf(threadId).text, put = before, heard = 0, from = 0, failed = false
    r.lang = navigator.language; r.continuous = r.interimResults = true
    r.onresult = ({ results }) => {
      const now = draftOf(threadId).text, words = Array.from(results, x => x[0].transcript).join(' ').split(/\s+/).filter(Boolean)
      if (now !== put) { before = now; from = heard }
      heard = words.length
      put = join(before, words.slice(from).join(' '))
      setDraft(threadId, { text: put })
    }
    r.onerror = ({ error }) => {
      if (error === 'no-speech') return
      failed = true
      if (error === 'not-allowed' || error === 'audio-capture') checkMicrophone().then(() => { throw new Error('Your browser did not start dictation. Allow it for this page and try again.') }).catch(showError)
      else if (error === 'network' && !navigator.onLine) toast.error('Your browser needs the internet to write down what you say. Check your connection and try again.')
      else if (error !== 'aborted' && here()) say('none')
    }
    r.onend = () => { if (halt.current !== stop) return; halt.current = null; setSince(undefined); if (!heard && !failed) toast(NOTHING) }
    const stop = halt.current = (drop?: boolean) => { if (drop) { r.onresult = null; r.abort() } else r.stop() }
    r.start()
    setNote(null)
    setSince(Date.now())
  }
  const start = () => {
    if (way) toBox()
    if (way === 'company') return void record()
    if (way === 'browser') return hear()
    if (way !== 'mac') return note?.text === draftOf(threadId).text ? setNote(null) : say('none')
    say('mac')
    halt.current = () => { void tellApp({ do: 'dictate', on: false }) }
    void tellApp({ do: 'dictate', on: true })
  }
  return {
    since, busy, start, unsure: !view, stop: (drop?: boolean) => halt.current?.(drop),
    holds: busy || (!!since && way === 'company'),
    note: note && note.text === draftOf(threadId).text ? note.about : null,
    by: company ? COMPANY[company].by : way === 'mac' ? 'Your Mac' : way === 'browser' ? 'Your browser or the company behind it' : null,
  }
}
