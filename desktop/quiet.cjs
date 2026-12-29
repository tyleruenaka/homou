const { contextBridge } = require('electron')

contextBridge.executeInMainWorld({ func: () => { window.print = () => {} } })
