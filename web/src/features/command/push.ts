import { queryOptions } from '@tanstack/react-query'
import type { PushView } from '@shared/views'
import { api } from '@/lib/api'
import { at } from '@/lib/place'
import { queryClient } from '@/lib/queries'

export const PUSH = queryOptions({ queryKey: ['me', 'push'], queryFn: () => api.get<PushView>('/me/push') })
export const onPhone = () => window.matchMedia?.('(pointer: coarse)')?.matches ?? false
export const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

const keyOf = ({ options }: PushSubscription) => btoa(String.fromCharCode(...new Uint8Array(options.applicationServerKey!))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const worker = () => navigator.serviceWorker.register('/sw.js', { scope: at('/') })
async function tellServer(isNew: boolean) {
  await worker()
  const { pushManager } = await navigator.serviceWorker.ready, { key } = await queryClient.fetchQuery(PUSH)
  let had = await pushManager.getSubscription()
  if (!had && !isNew) return
  if (had && keyOf(had) !== key) { await had.unsubscribe(); had = null }
  const { endpoint, keys } = (had ?? await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).toJSON()
  await api.post('/me/push', { endpoint, keys, again: !isNew })
  await queryClient.invalidateQueries({ queryKey: PUSH.queryKey })
}
export async function turnOnPush() {
  if (await window.Notification.requestPermission() === 'granted') await tellServer(true)
}
export async function turnOffPush(id: string) {
  await (await (await worker()).pushManager.getSubscription())?.unsubscribe()
  await api.del(`/me/push/${id}`)
  await queryClient.invalidateQueries({ queryKey: PUSH.queryKey })
}
export async function keepPush() {
  if (onPhone() && canPush() && window.Notification.permission === 'granted') await tellServer(false)
}
