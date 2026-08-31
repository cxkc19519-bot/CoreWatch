'use strict'
// 生成 CoreWatch 应用图标（淡蓝圆环表盘）与托盘图标
const fs = require('fs')
const path = require('path')
const { PNG } = require('pngjs')

const SS = 4 // 超采样倍数，用于抗锯齿

// 逐像素绘制一个正圆图标，返回尺寸 W×W 的 PNG 对象
function makeIcon(size, variant) {
  const W = size * SS
  const png = new PNG({ width: W, height: W })
  const c = (W - 1) / 2
  const TAU = Math.PI * 2
  // 颜色（docs/03 规范）
  const base = [247, 251, 255, 255] // #F7FBFF 球底
  const accent = [74, 163, 223, 255] // #4AA3DF 主蓝
  const deep = [46, 134, 193, 255] // #2E86C1 深蓝（进度弧）
  const white = [255, 255, 255, 255]

  const startAngle = -Math.PI / 2
  const arcSpan = (250 / 360) * TAU

  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const dx = x - c
      const dy = y - c
      const d = Math.sqrt(dx * dx + dy * dy) / W // 0~0.5+ 归一化半径
      let col = [0, 0, 0, 0]
      if (variant === 'tray') {
        // 托盘小图标：实心蓝圆 + 白色圆环 + 中心蓝点，小尺寸下对比清晰
        if (d <= 0.46) col = accent
        if (d <= 0.34 && d >= 0.22) col = white
        if (d <= 0.12) col = accent
      } else {
        // 应用图标：淡白圆盘 + 蓝色圆环 + 250° 深蓝进度弧 + 中心圆点
        if (d <= 0.47) col = base
        if (d <= 0.40 && d >= 0.30) {
          const ang = Math.atan2(dy, dx)
          const na = ((ang - startAngle) % TAU + TAU) % TAU
          col = na <= arcSpan ? deep : accent
        }
        if (d <= 0.16) col = accent
        if (d <= 0.30 && d >= 0.28) col = white // 环内白色细分隔，增强层次
      }
      const i = (png.width * y + x) << 2
      png.data[i] = col[0]
      png.data[i + 1] = col[1]
      png.data[i + 2] = col[2]
      png.data[i + 3] = col[3]
    }
  }
  return downsample(png, SS)
}

// SS×SS 盒式降采样（按 alpha 预乘，避免边缘黑晕）
function downsample(src, ss) {
  const size = src.width / ss
  const out = new PNG({ width: size, height: size })
  for (let ty = 0; ty < size; ty++) {
    for (let tx = 0; tx < size; tx++) {
      let r = 0, g = 0, b = 0, a = 0
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const si = ((ty * ss + j) * src.width + (tx * ss + i)) << 2
          const al = src.data[si + 3]
          r += src.data[si] * al
          g += src.data[si + 1] * al
          b += src.data[si + 2] * al
          a += al
        }
      }
      const di = (ty * size + tx) << 2
      if (a > 0) {
        out.data[di] = Math.round(r / a)
        out.data[di + 1] = Math.round(g / a)
        out.data[di + 2] = Math.round(b / a)
      }
      out.data[di + 3] = Math.round(a / (ss * ss))
    }
  }
  return out
}

const assets = path.join(__dirname, '..', 'assets')
if (!fs.existsSync(assets)) fs.mkdirSync(assets, { recursive: true })
fs.writeFileSync(path.join(assets, 'icon.png'), PNG.sync.write(makeIcon(512, 'app')))
fs.writeFileSync(path.join(assets, 'tray.png'), PNG.sync.write(makeIcon(32, 'tray')))
console.log('图标已生成: assets/icon.png (512), assets/tray.png (32)')
