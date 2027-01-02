import { useQueryClient, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { wantsNotice, type NoticeKind, type Notices } from '@shared/team'
import type { Notification } from '@shared/types'
import { tellApp } from '@/features/leads/app'
import { api, showError } from '@/lib/api'
import { own } from '@/lib/place'
import { useMe } from '@/lib/queries'
import { keepPush, onPhone, turnOnPush } from './push'

const KEY = ['notifications']
export function useNews() {
  const qc = useQueryClient(), navigate = useNavigate()
  const { data, error } = useQuery({ queryKey: KEY, queryFn: () => api.get<Notification[]>('/notifications') })
  const markRead = (id?: string) => {
    qc.setQueryData<Notification[]>(KEY, old => old?.map(n => (n.readAt || (id && n.id !== id) ? n : { ...n, readAt: Date.now() })))
    api.post('/notifications/read', { id }).catch(err => { showError(err); void qc.invalidateQueries({ queryKey: KEY }) })
  }
  const go = (n: Pick<Notification, 'id' | 'link' | 'readAt'>) => { if (!n.readAt) markRead(n.id); if (n.link) void navigate(n.link) }
  return { data, error, markRead, go }
}

export const BLOCKED = 'Your browser blocks alerts for this page. Allow them with the icon next to the address.'
type Allowed = NotificationPermission | 'missing'
const allowedNow = (): Allowed => ('Notification' in window ? window.Notification.permission : 'missing')
export function useAllowed() {
  const [allowed, setAllowed] = useState(allowedNow)
  useEffect(() => {
    let status: PermissionStatus | undefined
    const look = () => setAllowed(allowedNow())
    navigator.permissions?.query({ name: 'notifications' }).then(s => { status = s; s.addEventListener('change', look) }, () => {})
    return () => status?.removeEventListener('change', look)
  }, [])
  return { allowed, ask: () => void (onPhone() ? turnOnPush() : window.Notification.requestPermission()).catch(showError).then(() => setAllowed(allowedNow())) }
}
export function showAlert(title: string, { onOpen, ...options }: NotificationOptions & { onOpen?: () => void } = {}) {
  if (onPhone() || allowedNow() !== 'granted') return null
  try {
    const alert = new window.Notification(title, options)
    alert.onclick = () => { window.focus(); void tellApp({ do: 'show' }); alert.close(); onOpen?.() }
    return alert
  } catch { return null }
}

const LOOKING = own('crm-looking')
export const somebodyLooks = async () => document.hasFocus() || new Promise<boolean>(done => {
  const tabs = new BroadcastChannel(LOOKING), say = (looks: boolean) => { tabs.close(); done(looks) }
  tabs.onmessage = e => { if (e.data === 'me') say(true) }
  tabs.postMessage('who')
  setTimeout(() => say(false), 500)
})
const onComputer = (notices: Notices | undefined, kind: NoticeKind | null, alone: boolean) => !kind || wantsNotice(notices ?? {}, kind, 'computer', alone)
const isNew = (n: Notification) => !n.readAt || n.readAt <= n.createdAt
export function useAlerts() {
  const { data, go } = useNews(), me = useMe()
  const newest = useRef<number | null>(null), shown = useRef(new Map<string, { at: number; alert: globalThis.Notification }>())
  useEffect(() => {
    const tabs = new BroadcastChannel(LOOKING)
    tabs.onmessage = e => { if (e.data === 'who' && document.hasFocus()) tabs.postMessage('me') }
    return () => tabs.close()
  }, [])
  useEffect(() => {
    const open = (e: MessageEvent<Pick<Notification, 'id' | 'link'>>) => go({ ...e.data, readAt: null })
    void keepPush().catch(err => console.error('[push]', err))
    navigator.serviceWorker?.addEventListener('message', open)
    return () => navigator.serviceWorker?.removeEventListener('message', open)
  }, [])
  useEffect(() => {
    if (!data) return
    for (const [id, { at, alert }] of shown.current) if (!data.some(n => n.id === id && isNew(n) && n.createdAt === at)) { alert.close(); shown.current.delete(id) }
    const since = newest.current, heard = () => { newest.current = Math.max(since ?? 0, data[0]?.createdAt ?? 0) }
    const fresh = since === null ? [] : data.filter(n => isNew(n) && n.createdAt > since && onComputer(me?.notices, n.kind, !!me?.alone)).slice(0, 3)
    if (!fresh.length) return heard()
    let current = true
    void somebodyLooks().then(looks => {
      if (!current) return
      heard()
      if (!looks) for (const n of fresh) {
        const alert = showAlert(n.title, { body: n.body ?? undefined, tag: `${n.id} ${n.createdAt}`, onOpen: () => go(n) })
        if (alert) shown.current.set(n.id, { at: n.createdAt, alert })
      }
    })
    return () => { current = false }
  }, [data])
}
