'use strict'
// 硬件数据采集（docs/02 §3）：
//  CPU/内存  → Node 原生 os 接口，每秒差值计算，零派生开销
//  网速/磁盘 → 一条常驻 PowerShell 流，每秒经 CIM 输出一行（区域无关）
//  GPU       → 轮询 nvidia-smi（占用/显存/温度），失败降级
//  CPU 温度  → MSAcpi_ThermalZoneTemperature，读不到即隐藏
const os = require('os')
const { spawn, execFile } = require('child_process')

const NVIDIA_CANDIDATES = [
  'nvidia-smi',
  'C:\\Windows\\System32\\nvidia-smi.exe',
  'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'
]
const GPU_QUERY = ['--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,name', '--format=csv,noheader,nounits']

const clampPct = v => Math.max(0, Math.min(100, v))

// 统一经 -EncodedCommand 传参（Base64），彻底避免 Windows 命令行引号转义问题
function spawnPS(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore']
  })
}

// 每秒一行：磁盘读 | 磁盘写 | 网络收 | 网络发 （字节/秒）
// 注意：脚本内只用单引号（配合 EncodedCommand 双保险），Measure-Object 一次只求和一个属性（PS 5.1 兼容）
const STREAM_SCRIPT = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
while($true){
  try{
    $d = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk | Where-Object { $_.Name -eq '_Total' }
    $ad = Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface | Where-Object { $_.Name -notmatch 'isatap|Teredo|Loopback' }
    $rx = ($ad | Measure-Object -Property ReceivedBytesPersec -Sum).Sum
    $tx = ($ad | Measure-Object -Property BytesSentPersec -Sum).Sum
    if (-not $rx) { $rx = 0 }
    if (-not $tx) { $tx = 0 }
    '{0}|{1}|{2}|{3}' -f [int64]$d.DiskReadBytesPersec, [int64]$d.DiskWriteBytesPersec, [int64]$rx, [int64]$tx
  }catch{ '0|0|0|0' }
  Start-Sleep -Milliseconds 1000
}`

// 每 5 秒一行 CPU 温度（℃），不可用输出 NA
const TEMP_SCRIPT = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
while($true){
  try{
    $t = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop |
         Where-Object { $_.CurrentTemperature -gt 0 } | Select-Object -First 1
    if ($t) { '{0:F1}' -f ($t.CurrentTemperature / 10 - 273.15) } else { 'NA' }
  }catch{ 'NA' }
  Start-Sleep -Seconds 5
}`

// 一次性硬件信息（JSON）
const HW_SCRIPT = `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$board = Get-CimInstance Win32_BaseBoard | Select-Object -First 1
$bios = Get-CimInstance Win32_BIOS | Select-Object -First 1
$ver = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name } | Where-Object { $_ })
if ($gpus.Count -eq 0) { $gpus = @('未知显卡') }

$memoryModules = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
  $size = if ($_.Capacity) { '{0:N1} GB' -f ([double]$_.Capacity / 1GB) } else { '容量未知' }
  $speed = if ($_.ConfiguredClockSpeed) { [string]$_.ConfiguredClockSpeed + ' MHz' } elseif ($_.Speed) { [string]$_.Speed + ' MHz' } else { '' }
  $maker = ([string]$_.Manufacturer).Trim()
  (@($maker, $size, $speed) | Where-Object { $_ }) -join ' · '
} | Where-Object { $_ })

$disks = @(Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_PhysicalDisk | ForEach-Object {
  $name = ([string]$_.FriendlyName).Trim()
  $size = if ($_.Size) { '{0:N1} GB' -f ([double]$_.Size / 1GB) } else { '容量未知' }
  $type = switch ([int]$_.MediaType) { 3 { 'HDD' } 4 { 'SSD' } 5 { 'SCM' } default { '' } }
  (@($name, $size, $type) | Where-Object { $_ }) -join ' · '
} | Where-Object { $_ })
if ($disks.Count -eq 0) {
  $disks = @(Get-CimInstance Win32_DiskDrive | ForEach-Object {
    $name = ([string]$_.Model).Trim()
    $size = if ($_.Size) { '{0:N1} GB' -f ([double]$_.Size / 1GB) } else { '容量未知' }
    (@($name, $size, $_.InterfaceType) | Where-Object { $_ }) -join ' · '
  } | Where-Object { $_ })
}

function Convert-MonitorText($value) {
  if (-not $value) { return '' }
  return (-join @($value | Where-Object { $_ -gt 0 } | ForEach-Object { [char]$_ })).Trim()
}
$monitors = @(Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID | ForEach-Object {
  $name = Convert-MonitorText $_.UserFriendlyName
  $maker = Convert-MonitorText $_.ManufacturerName
  if ($name) { (@($maker, $name) | Where-Object { $_ }) -join ' ' }
} | Where-Object { $_ } | Select-Object -Unique)
if ($monitors.Count -eq 0) {
  $monitors = @(Get-CimInstance Win32_DesktopMonitor | ForEach-Object { $_.Name } | Where-Object { $_ } | Select-Object -Unique)
}

$netAdapters = @(Get-CimInstance Win32_NetworkAdapter | Where-Object {
    $_.PhysicalAdapter -and $_.NetConnectionStatus -eq 2 -and $_.PNPDeviceID -match '^(PCI|USB|BTH)'
  } |
  ForEach-Object { $_.Name } | Where-Object { $_ } | Select-Object -Unique)
$audioDevices = @(Get-CimInstance Win32_SoundDevice | Where-Object { $_.Status -eq 'OK' } |
  ForEach-Object { $_.Name } | Where-Object { $_ } | Select-Object -Unique)
$boardText = (@($board.Manufacturer, $board.Product, $board.Version) | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ }) -join ' '
$biosText = (@($bios.Manufacturer, $bios.SMBIOSBIOSVersion) | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ }) -join ' · '
$modelText = (@($cs.Manufacturer, $cs.Model) | ForEach-Object { ([string]$_).Trim() } | Where-Object { $_ }) -join ' '
[pscustomobject]@{
  cpu = $cpu.Name; cores = [int]$cpu.NumberOfCores; logical = [int]$cpu.NumberOfLogicalProcessors
  ram = [uint64]$cs.TotalPhysicalMemory; os = $os.Caption
  osBuild = $ver.CurrentBuildNumber; osDisplay = $ver.DisplayVersion
  host = $env:COMPUTERNAME; gpus = $gpus; memoryModules = $memoryModules
  disks = $disks; monitors = $monitors; board = $boardText; bios = $biosText
  model = $modelText; networkAdapters = $netAdapters; audioDevices = $audioDevices
} | ConvertTo-Json -Compress -Depth 3`

class Metrics {
  constructor() {
    this._stopped = false
    this._cpuPrev = os.cpus()
    this._streamVals = { r: 0, w: 0, rx: 0, tx: 0 }
    this._streamChild = null
    this._tempChild = null
    this._cpuTemp = null
    this._tempNaCount = 0
    this._gpu = null
    this._nvidiaPath = null
    this._gpuBusy = false
    this._gpuFails = 0
    this._hwInfo = null
  }

  start(onSample) {
    this.onSample = onSample
    this._timer = setInterval(() => this._tick(), 1000)
    this._startStream()
    this._startTemp()
    this._locateNvidia()
    this._loadHwInfo()
  }

  stop() {
    this._stopped = true
    clearInterval(this._timer)
    if (this._streamChild) this._streamChild.kill()
    if (this._tempChild) this._tempChild.kill()
  }

  getHwInfo() { return this._hwInfo }

  _tick() {
    if (this._stopped) return
    // CPU：相邻两次 os.cpus() 的 idle/total 差值
    const cur = os.cpus()
    let idle = 0, total = 0
    const cores = []
    for (let i = 0; i < cur.length; i++) {
      const p = this._cpuPrev[i] ? this._cpuPrev[i].times : { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 }
      const t = cur[i].times
      const dIdle = t.idle - p.idle
      const dTotal = (t.user + t.nice + t.sys + t.idle + t.irq) - (p.user + p.nice + p.sys + p.idle + p.irq)
      if (dTotal > 0) {
        idle += dIdle
        total += dTotal
        cores.push(clampPct(100 - (100 * dIdle / dTotal)))
      }
    }
    this._cpuPrev = cur
    const cpu = { pct: total > 0 ? clampPct(100 - (100 * idle / total)) : 0, cores }
    // 内存：Windows 下 os.freemem() 即"可用"，口径同任务管理器
    const totalMem = os.totalmem()
    const usedMem = totalMem - os.freemem()
    const mem = { used: usedMem, total: totalMem, pct: clampPct(usedMem / totalMem * 100) }
    this._pollGpu()
    const sample = {
      ts: Date.now(), cpu, mem,
      gpu: this._gpu,
      net: { rx: this._streamVals.rx, tx: this._streamVals.tx },
      disk: { r: this._streamVals.r, w: this._streamVals.w },
      cpuTemp: this._cpuTemp
    }
    if (this.onSample) this.onSample(sample)
  }

  // ---- 常驻 PowerShell 流（网速+磁盘 / 温度）----
  _startStream() {
    if (this._stopped) return
    const child = spawnPS(STREAM_SCRIPT)
    this._streamChild = child
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        const parts = line.split('|')
        if (parts.length === 4) {
          const [r, w, rx, tx] = parts.map(v => Math.max(0, parseInt(v, 10) || 0))
          this._streamVals = { r, w, rx, tx }
        }
      }
    })
    child.on('close', () => {
      if (!this._stopped) setTimeout(() => this._startStream(), 3000) // 意外退出自动重启
    })
  }

  _startTemp() {
    if (this._stopped) return
    const child = spawnPS(TEMP_SCRIPT)
    this._tempChild = child
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        if (line === 'NA') {
          this._tempNaCount++
          if (this._tempNaCount >= 2) { // 连续两次不可用 → 停止轮询，界面显示 --
            this._cpuTemp = null
            child.kill()
            return
          }
        } else {
          const v = parseFloat(line)
          if (isFinite(v) && v > 0 && v < 120) {
            this._cpuTemp = v
            this._tempNaCount = 0
          }
        }
      }
    })
    child.on('close', () => {
      if (!this._stopped && this._tempNaCount < 2) setTimeout(() => this._startTemp(), 5000)
    })
  }

  // ---- GPU（nvidia-smi）----
  _locateNvidia() {
    if (this._stopped || this._nvidiaPath) return
    let i = 0
    const tryNext = () => {
      if (i >= NVIDIA_CANDIDATES.length) {
        setTimeout(() => { this._nvidiaPath = null; this._locateNvidia() }, 15000) // 无 N 卡：定期重试
        return
      }
      const path = NVIDIA_CANDIDATES[i++]
      execFile(path, GPU_QUERY, { timeout: 5000 }, (err, stdout) => {
        if (!this._stopped && !err && stdout && stdout.includes(',')) {
          this._nvidiaPath = path
          this._gpuFails = 0
        } else tryNext()
      })
    }
    tryNext()
  }

  _pollGpu() {
    if (!this._nvidiaPath || this._gpuBusy || this._stopped) return
    this._gpuBusy = true
    execFile(this._nvidiaPath, GPU_QUERY, { timeout: 4000 }, (err, stdout) => {
      this._gpuBusy = false
      if (this._stopped) return
      if (err || !stdout || !stdout.includes(',')) {
        if (++this._gpuFails >= 3) { // 驱动忙等原因 → 判不可用，稍后重探
          this._gpu = null
          this._nvidiaPath = null
          setTimeout(() => this._locateNvidia(), 15000)
        }
        return
      }
      this._gpuFails = 0
      const p = stdout.trim().split('\n')[0].split(',').map(s => s.trim())
      const util = parseFloat(p[0]), used = parseFloat(p[1]), total = parseFloat(p[2]), temp = parseFloat(p[3])
      if (isFinite(util) && isFinite(total)) {
        this._gpu = {
          pct: clampPct(util),
          memUsed: isFinite(used) ? used : 0, // MiB
          memTotal: total,
          temp: isFinite(temp) ? temp : null,
          name: p[4] || ''
        }
      }
    })
  }

  // ---- 硬件信息（一次性）----
  _loadHwInfo() {
    const child = spawnPS(HW_SCRIPT)
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', c => { buf += c })
    child.on('close', () => {
      try {
        const s = buf.trim()
        const json = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1))
        if (json && json.cpu) this._hwInfo = json
      } catch (e) { /* 解析失败 3 秒后重试一次 */ }
      if (!this._hwInfo && !this._stopped) setTimeout(() => this._loadHwInfo(), 3000)
    })
  }
}

module.exports = Metrics
