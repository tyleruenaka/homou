// Runs before the page, in a sandbox. It hands over one function to ask and one to listen; main.ts checks who asks and what for.
const { contextBridge, ipcRenderer } = require('electron')

if (location.protocol === 'file:') contextBridge.exposeInMainWorld('crmStart', { press: what => ipcRenderer.invoke('start', String(what)) })
else contextBridge.exposeInMainWorld('crmApp', {
  // Windows can put the desktop behind a window since version 22H2 of 11.
  glass: process.platform === 'darwin' || (process.platform === 'win32' && Number(process.getSystemVersion().split('.')[2]) >= 22621),
  dictates: process.platform === 'darwin',
  accounts: true,
  send: command => ipcRenderer.invoke('crm', command),
  listen: fn => {
    const hear = (_event, news) => fn(news)
    ipcRenderer.on('crm', hear)
    return () => { ipcRenderer.removeListener('crm', hear) }
  },
})
