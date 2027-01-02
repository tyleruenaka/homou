self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))

self.addEventListener('push', event => {
  const { id, title, body, link } = event.data.json()
  event.waitUntil(self.registration.showNotification(title, { body, tag: id, renotify: true, icon: '/app-192.png', data: { id, link } }))
})

const WORKSPACE = /^\/w\/[a-z0-9]{8}\//, workspaceOf = url => WORKSPACE.exec(new URL(url).pathname)?.[0]
self.addEventListener('notificationclick', event => {
  const { id, link } = event.notification.data
  event.notification.close()
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(async windows => {
    const open = windows.find(w => workspaceOf(w.url) === workspaceOf(self.registration.scope))
    if (!open) return self.clients.openWindow(self.registration.scope.replace(/\/$/, '') + (link ?? '/'))
    await open.focus()
    open.postMessage({ id, link })
  }))
})
