'use strict'
// CoreWatch 主进程入口：窗口 / 托盘 / IPC / 生命周期（docs/02 §5）
const { app, BrowserWindow, ipcMain, Tray, Menu, screen } = require('electron')
const path = require('path')
const fs = require('fs')
const Metrics = require('./metrics')
const { Processes } = require('./processes')

app.setAppUserModelId('com.corewatch.app')

let ballWin = null
let tooltipWin = null
let cleanerWin = null
let panelWin = null
let tray = null
let isQuitting = false
let metrics = null
let processes = null
let ballSaveTimer = null
let tooltipHideTimer = null
let activeTab = 'overview' // 主面板当前页签（进程页显示时才保持监视）

const BALL_SIZE = 84
const TOOLTIP_SIZE = { w: 252, h: 148 }
const CLEANER_SIZE = { w: 424, h: 560 }

// ---------- 配置持久化（悬浮球位置） ----------
function cfgPath() { return path.join(app.getPath('userData'), 'config.json') }
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(cfgPath(), 'utf8')) } catch (e) { return {} }
}
function saveConfig(cfg) {
  try { fs.writeFileSync(cfgPath(), JSON.stringify(cfg)) } catch (e) {}
}
let config = loadConfig()

// ---------- 屏幕边界收敛 ----------
function clampToDisplays(x, y, w, h) {
  const displays = screen.getAllDisplays()
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const d of displays) {
    minX = Math.min(minX, d.workArea.x)
    minY = Math.min(minY, d.workArea.y)
    maxX = Math.max(maxX, d.workArea.x + d.workArea.width)
    maxY = Math.max(maxY, d.workArea.y + d.workArea.height)
  }
  return {
    x: Math.max(minX - 20, Math.min(x, maxX - w + 20)),
    y: Math.max(minY - 20, Math.min(y, maxY - h + 20))
  }
}
function displayNear(win) {
  const b = win.getBounds()
  return screen.getDisplayNearestPoint({ x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) })
}

function preloadPath() { return path.join(__dirname, 'preload.js') }
function sendTo(win, ch, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, payload)
}

// ---------- 窗口创建 ----------
function createBallWin() {
  const wa = screen.getPrimaryDisplay().workArea
  const pos = config.ball && typeof config.ball.x === 'number'
    ? clampToDisplays(config.ball.x, config.ball.y, BALL_SIZE, BALL_SIZE)
    : { x: wa.x + wa.width - BALL_SIZE - 24, y: wa.y + wa.height - BALL_SIZE - 90 }
  ballWin = new BrowserWindow({
    width: BALL_SIZE, height: BALL_SIZE, x: Math.round(pos.x), y: Math.round(pos.y),
    frame: false, transparent: true, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false,
    webPreferences: { preload: preloadPath(), backgroundThrottling: false }
  })
  ballWin.setAlwaysOnTop(true, 'screen-saver')
  ballWin.loadFile(path.join(__dirname, '../renderer/ball/index.html'))
  ballWin.once('ready-to-show', () => ballWin.showInactive()) // 启动不抢焦点
}

function createTooltipWin() {
  tooltipWin = new BrowserWindow({
    width: TOOLTIP_SIZE.w, height: TOOLTIP_SIZE.h,
    frame: false, transparent: true, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false,
    focusable: false, show: false,
    webPreferences: { preload: preloadPath(), backgroundThrottling: false }
  })
  tooltipWin.setAlwaysOnTop(true, 'screen-saver')
  tooltipWin.setIgnoreMouseEvents(true) // 纯展示，不挡鼠标
  tooltipWin.loadFile(path.join(__dirname, '../renderer/tooltip/index.html'))
}

function createCleanerWin() {
  cleanerWin = new BrowserWindow({
    width: CLEANER_SIZE.w, height: CLEANER_SIZE.h,
    frame: false, transparent: true, resizable: false, movable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false,
    webPreferences: { preload: preloadPath() }
  })
  cleanerWin.loadFile(path.join(__dirname, '../renderer/cleaner/index.html'))
  cleanerWin.on('blur', () => { /* 保持常驻，用户手动关闭 */ })
}

function createPanelWin() {
  panelWin = new BrowserWindow({
    width: 980, height: 680, minWidth: 880, minHeight: 600,
    frame: false, show: false, backgroundColor: '#EAF4FB',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: { preload: preloadPath() }
  })
  panelWin.loadFile(path.join(__dirname, '../renderer/panel/index.html'))
  panelWin.once('ready-to-show', () => { panelWin.show(); panelWin.focus() })
  // 关闭 = 隐藏到托盘（docs/01 F6）
  panelWin.on('close', e => {
    if (!isQuitting) {
      e.preventDefault()
      panelWin.hide()
    }
  })
  panelWin.on('hide', () => processes.stopWatch())
  panelWin.on('show', () => {
    if (activeTab === 'processes') processes.startWatch(3000, list => sendTo(panelWin, 'panel:processes', { list }))
  })
}

// ---------- 悬浮球相关行为 ----------
function positionTooltip() {
  if (!ballWin || ballWin.isDestroyed()) return
  const b = ballWin.getBounds()
  const wa = displayNear(ballWin).workArea
  let x = b.x + b.width + 8
  if (x + TOOLTIP_SIZE.w > wa.x + wa.width) x = b.x - TOOLTIP_SIZE.w - 8
  const y = Math.max(wa.y + 4, Math.min(b.y + b.height / 2 - TOOLTIP_SIZE.h / 2, wa.y + wa.height - TOOLTIP_SIZE.h - 4))
  tooltipWin.setBounds({ x: Math.round(x), y: Math.round(y), width: TOOLTIP_SIZE.w, height: TOOLTIP_SIZE.h })
}

function showTooltip() {
  if (tooltipHideTimer) { clearTimeout(tooltipHideTimer); tooltipHideTimer = null }
  if (!tooltipWin || tooltipWin.isDestroyed()) return
  positionTooltip()
  tooltipWin.showInactive()
}

function hideTooltip() {
  if (tooltipHideTimer) clearTimeout(tooltipHideTimer)
  tooltipHideTimer = setTimeout(() => {
    if (tooltipWin && !tooltipWin.isDestroyed()) tooltipWin.hide()
  }, 250)
}

function toggleCleaner() {
  if (!cleanerWin || cleanerWin.isDestroyed()) return
  if (cleanerWin.isVisible()) { cleanerWin.hide(); return }
  const b = ballWin.getBounds()
  const wa = displayNear(ballWin).workArea
  let x = b.x + b.width + 10
  if (x + CLEANER_SIZE.w > wa.x + wa.width) x = b.x - CLEANER_SIZE.w - 10
  const y = Math.max(wa.y + 8, Math.min(b.y - 100, wa.y + wa.height - CLEANER_SIZE.h - 8))
  cleanerWin.setPosition(Math.round(x), Math.round(y))
  cleanerWin.show()
  cleanerWin.focus()
  sendTo(cleanerWin, 'cleaner:show') // 界面自行进入加载态并请求刷新
}

function persistBallPosition() {
  if (!ballWin || ballWin.isDestroyed()) return
  const [x, y] = ballWin.getPosition()
  config.ball = { x, y }
  saveConfig(config)
}

// ---------- 主面板 / 托盘 ----------
function showPanel() {
  if (!panelWin || panelWin.isDestroyed()) return
  if (panelWin.isMinimized()) panelWin.restore()
  panelWin.show()
  panelWin.focus()
}

let ballVisible = true
function toggleBall() {
  if (!ballWin || ballWin.isDestroyed()) return
  ballVisible = !ballVisible
  if (ballVisible) ballWin.showInactive()
  else ballWin.hide()
  buildTrayMenu()
}

function buildTrayMenu() {
  const menu = Menu.buildFromTemplate([
    { label: '显示主面板', click: showPanel },
    { label: ballVisible ? '隐藏悬浮球' : '显示悬浮球', click: toggleBall },
    { type: 'separator' },
    { label: '退出 CoreWatch', click: quitAll }
  ])
  if (tray) tray.setContextMenu(menu)
}

function createTray() {
  tray = new Tray(path.join(__dirname, '../assets/tray.png'))
  tray.setToolTip('CoreWatch 硬件监控大师')
  tray.on('click', showPanel)
  buildTrayMenu()
}

function quitAll() {
  isQuitting = true
  app.quit()
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.on('ball:move-to', (e, p) => {
    if (!ballWin || typeof p.x !== 'number') return
    const pos = clampToDisplays(p.x, p.y, BALL_SIZE, BALL_SIZE)
    ballWin.setPosition(Math.round(pos.x), Math.round(pos.y))
    if (ballSaveTimer) clearTimeout(ballSaveTimer)
    ballSaveTimer = setTimeout(persistBallPosition, 400) // 拖动结束再写盘
  })
  ipcMain.on('ball:hover', (e, v) => { v ? showTooltip() : hideTooltip() })
  ipcMain.on('ball:click', () => toggleCleaner())

  ipcMain.on('cleaner:close', () => { if (cleanerWin) cleanerWin.hide() })
  ipcMain.on('cleaner:refresh', async () => {
    const list = await processes.listOnce()
    sendTo(cleanerWin, 'cleaner:list', { list })
  })
  ipcMain.handle('cleaner:kill', async (e, pids) => {
    const r = await processes.kill(pids)
    if (cleanerWin && cleanerWin.isVisible()) {
      const list = await processes.listOnce()
      sendTo(cleanerWin, 'cleaner:list', { list })
    }
    return r
  })

  ipcMain.on('panel:minimize', () => { if (panelWin) panelWin.minimize() })
  ipcMain.on('panel:close', () => { if (panelWin) panelWin.hide() })
  ipcMain.on('panel:tab', (e, name) => {
    activeTab = String(name)
    if (activeTab === 'processes') {
      processes.startWatch(3000, list => sendTo(panelWin, 'panel:processes', { list }))
    } else {
      processes.stopWatch()
    }
  })
  ipcMain.on('panel:refresh-processes', async () => {
    const list = await processes.listOnce()
    sendTo(panelWin, 'panel:processes', { list })
  })
  ipcMain.handle('panel:kill', async (e, pids) => processes.kill(pids))

  ipcMain.on('app:quit', () => quitAll())
}

// ---------- 生命周期 ----------
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => showPanel())

  app.whenReady().then(() => {
    metrics = new Metrics()
    processes = new Processes()
    registerIpc()
    createPanelWin()
    createBallWin()
    createTooltipWin()
    createCleanerWin()
    createTray()
    // 每秒采样广播到所有窗口
    metrics.start(sample => {
      for (const w of [ballWin, tooltipWin, panelWin, cleanerWin]) sendTo(w, 'cw:sample', sample)
    })
    // 硬件信息就绪后发给主面板
    const hwTimer = setInterval(() => {
      const info = metrics.getHwInfo()
      if (info) {
        sendTo(panelWin, 'cw:hwinfo', Object.assign({ version: app.getVersion() }, info))
        clearInterval(hwTimer)
      }
    }, 800)
    setTimeout(() => clearInterval(hwTimer), 15000) // 兜底
  })

  app.on('before-quit', () => {
    isQuitting = true
    if (metrics) metrics.stop()
    if (processes) processes.stop()
  })

  app.on('window-all-closed', () => {
    // 托盘常驻：仅在用户明确退出时才走 quitAll，这里兜底
    if (!tray) app.quit()
  })
}
