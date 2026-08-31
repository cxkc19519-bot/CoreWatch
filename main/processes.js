'use strict'
// 进程能力（docs/02 §6）：
//  列表  → Get-Process 输出 JSON（一次性 / 常驻监视两种模式），CPU% 由主进程按时间差计算
//  保护  → PROTECTED 名单：清理弹窗不展示、主面板标"系统"禁选、kill() 前主进程再校验（双保险）
//  结束  → taskkill /F /T /PID
const { spawn, execFile } = require('child_process')
const os = require('os')

// 只能增加，不能删减！这些是杀掉可能导致蓝屏/桌面异常/输入法失效的系统关键进程
const PROTECTED = new Set([
  'system', 'registry', 'memcompression', 'memory compression', 'smss', 'csrss',
  'wininit', 'winlogon', 'services', 'lsass', 'svchost', 'dwm', 'fontdrvhost',
  'sihost', 'taskhostw', 'ctfmon', 'searchhost', 'shellexperiencehost',
  'startmenuexperiencehost', 'runtimebroker', 'applicationframewhost', 'explorer',
  'corewatch', 'electron' // 自身
])

const clampPct = v => Math.max(0, Math.min(100, v))

function listBody() {
  return `$out = @(Get-Process | ForEach-Object {
  $c = 0; $ws = 0
  try { if ($_.TotalProcessorTime) { $c = [int64]$_.TotalProcessorTime.TotalMilliseconds } } catch {}
  try { $ws = [int64]$_.WorkingSet64 } catch {}
  [pscustomobject]@{ pid = $_.Id; name = $_.ProcessName; title = $_.MainWindowTitle; ws = $ws; cpuMs = $c }
})
if ($out.Count -gt 0) { $out | ConvertTo-Json -Compress -Depth 2 } else { '[]' }`
}

function spawnPS(script) {
  // -EncodedCommand（Base64）传参，避免命令行引号转义问题（与 metrics.js 一致）
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore']
  })
}

class Processes {
  constructor() {
    this._prev = new Map() // pid -> {cpuMs, ts}，用于计算 CPU%
    this._lastList = []
    this._logical = os.cpus().length || 1
    this._watchChild = null
  }

  // raw: [{pid,name,title,ws,cpuMs}] → [{pid,name,title,ws,cpuPct,prot}]
  _enrich(raw) {
    if (!Array.isArray(raw)) return []
    const now = Date.now()
    const seen = new Set()
    const list = []
    for (const p of raw) {
      if (!p || typeof p.pid !== 'number' || p.pid <= 4) continue // 跳过 Idle/System 外壳
      const prev = this._prev.get(p.pid)
      let cpuPct = null
      if (prev && now > prev.ts) {
        const dCpu = p.cpuMs - prev.cpuMs
        const dWall = now - prev.ts
        if (dCpu > 0 && dWall > 0) cpuPct = clampPct(dCpu / (dWall * this._logical) * 100)
        else cpuPct = 0
      }
      this._prev.set(p.pid, { cpuMs: p.cpuMs || 0, ts: now })
      seen.add(p.pid)
      list.push({
        pid: p.pid,
        name: String(p.name || '未知'),
        title: String(p.title || ''),
        ws: Math.max(0, p.ws || 0),
        cpuPct,
        prot: PROTECTED.has(String(p.name || '').toLowerCase())
      })
    }
    for (const pid of this._prev.keys()) if (!seen.has(pid)) this._prev.delete(pid)
    list.sort((a, b) => b.ws - a.ws)
    this._lastList = list
    return list
  }

  _parseLines(bufStr) {
    // 输出可能是多行 JSON（每行一次快照），返回最后一个合法的数组
    const lines = bufStr.split('\n').map(s => s.trim()).filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const v = JSON.parse(lines[i])
        if (Array.isArray(v)) return v
        if (v && typeof v.pid === 'number') return [v]
      } catch (e) { /* 半行，跳过 */ }
    }
    return null
  }

  // 一次性列表（清理弹窗打开/手动刷新时用）
  listOnce() {
    return new Promise(resolve => {
      const child = spawnPS(listBody())
      let buf = ''
      let done = false
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', c => { buf += c })
      const finish = list => {
        if (done) return
        done = true
        try { child.kill() } catch (e) {}
        resolve(list || this._lastList)
      }
      child.stdout.on('end', () => finish(this._enrich(this._parseLines(buf) || [])))
      setTimeout(() => finish(null), 8000) // 兜底：8 秒超时返回上次列表
    })
  }

  // 常驻监视（主面板进程页激活时），每 secs 秒回调一次
  startWatch(secs, cb) {
    if (this._watchChild) { this._watchSecs = secs; this._watchCb = cb; return }
    const script = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
while($true){
${listBody()}
  Start-Sleep -Seconds ${secs}
}`
    const child = spawnPS(script)
    this._watchChild = child
    this._watchSecs = secs
    this._watchCb = cb
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', c => {
      buf += c
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 1)
        const raw = this._parseLines(line)
        if (raw && this._watchCb) this._watchCb(this._enrich(raw))
      }
    })
    child.on('close', () => {
      this._watchChild = null
      if (this._watchCb && !this._stoppedForQuit) setTimeout(() => {
        if (this._watchCb) this.startWatch(this._watchSecs, this._watchCb) // 意外退出自动重启
      }, 2000)
    })
  }

  stopWatch() {
    this._watchCb = null
    if (this._watchChild) {
      const c = this._watchChild
      this._watchChild = null
      try { c.kill() } catch (e) {}
    }
  }

  // 结束进程：保护名单校验 + taskkill
  async kill(pids) {
    const ok = []
    const failed = []
    const byId = new Map(this._lastList.map(p => [p.pid, p]))
    for (const pid of (pids || [])) {
      const item = byId.get(Number(pid))
      if (!item) { failed.push({ pid, reason: '进程不存在或已退出' }); continue }
      if (item.prot) { failed.push({ pid, reason: '系统受保护进程' }); continue }
      try {
        await new Promise((res, rej) => {
          execFile('taskkill', ['/F', '/T', '/PID', String(pid)], { timeout: 6000 }, err => err ? rej(err) : res())
        })
        ok.push(Number(pid))
      } catch (e) {
        failed.push({ pid: Number(pid), reason: '无法结束（可能需要管理员权限）' })
      }
    }
    this._prev.clear() // 强制下次采样重算 CPU%
    return { ok, failed }
  }

  stop() {
    this._stoppedForQuit = true
    this.stopWatch()
  }
}

module.exports = { Processes, PROTECTED }
