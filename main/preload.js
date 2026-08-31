'use strict'
// 渲染进程安全桥接：只暴露 window.cw 上的白名单方法（docs/02 §4）
const { contextBridge, ipcRenderer } = require('electron')

const send = (ch, payload) => ipcRenderer.send(ch, payload)
const on = (ch, cb) => ipcRenderer.on(ch, (e, data) => cb(data))

contextBridge.exposeInMainWorld('cw', {
  onSample: cb => on('cw:sample', cb),        // 每秒采样广播
  onHwInfo: cb => on('cw:hwinfo', cb),        // 硬件信息（一次性）
  onCleanerShow: cb => on('cleaner:show', cb),
  ball: {
    moveTo: (x, y) => send('ball:move-to', { x, y }),
    hover: v => send('ball:hover', !!v),
    click: () => send('ball:click')
  },
  cleaner: {
    close: () => send('cleaner:close'),
    refresh: () => send('cleaner:refresh'),
    onList: cb => on('cleaner:list', cb),
    kill: pids => ipcRenderer.invoke('cleaner:kill', pids)
  },
  panel: {
    minimize: () => send('panel:minimize'),
    close: () => send('panel:close'),
    tab: name => send('panel:tab', String(name)),
    onProcesses: cb => on('panel:processes', cb),
    refresh: () => send('panel:refresh-processes'),
    kill: pids => ipcRenderer.invoke('panel:kill', pids)
  },
  app: {
    quit: () => send('app:quit')
  }
})
