# CoreWatch 硬件监控大师

[![Electron](https://img.shields.io/badge/Electron-v33.0.0-47848F?logo=electron)](https://www.electronjs.org/)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows-0078D6?logo=windows)](https://www.microsoft.com/windows)

**CoreWatch 硬件监控大师** 是一款纯净、简洁、全中文的 Windows 硬件监控桌面应用。基于 Electron 构建，具备实时指标采集、桌面悬浮球、内存清理以及进程管理功能。

> 💡 **核心特点**：无广告 · 无捆绑 · 无后台数据上报 · 内存开销小 · 界面轻盈现代

---

## ✨ 核心功能

### 🎈 1. 桌面悬浮球 (Floating Ball)
- **实时读数**：实时显示当前系统的内存使用率百分比。
- **自由拖拽**：支持全屏任意拖拽，位置自动记忆保存。
- **悬停气泡**：鼠标悬停即刻弹出 Mini 气泡，展现 CPU 温度/占用、GPU 温度/占用、实时上传/下载网速。
- **快捷清理**：左键单击悬浮球可快速展开内存清理小窗口。

### 🧹 2. 内存清理 (Memory Cleaner)
- **高占用识别**：按内存消耗自动排序并列出占用最高的程序。
- **释放预估**：勾选进程后实时计算并展示可释放的内存容量。
- **安全防护**：内置系统关键进程保护清单，防止误杀系统必备服务。

### 📊 3. 硬件概览与仪表盘 (Dashboard Panel)
- **配置全览**：自动读取 CPU 型号、显卡名称、内存容量及系统版本。
- **实时指标**：大字清晰呈现 CPU、内存、GPU、磁盘使用率及网络实时传输速率。

### 📈 4. 实时趋势图表 (Real-time Charts)
- 动态绘制最近 120 秒的趋势折线图，涵盖：
  - **CPU 占用率 & 温度**
  - **内存占用率**
  - **GPU 占用率 & 温度**
  - **网络上传/下载速率**
  - **磁盘读写速率**

### ⚙️ 5. 进程管理 (Process Manager)
- **全量列表**：显示系统所有活动进程，支持按 CPU、内存使用率动态排序。
- **快速检索**：支持按进程名称实时模糊搜索。
- **智能标识**：高亮标识系统核心进程，提供一键终止选定进程功能。

---

## 🛠️ 项目架构

```text
CoreWatch/
├── main/                   # Electron 主进程与底层服务
│   ├── main.js             # 主进程入口、窗口管理与 IPC 通信
│   ├── metrics.js          # 系统硬件指标采集服务 (CPU/GPU/内存/网络/磁盘)
│   ├── processes.js        # 进程查询与结束服务
│   └── preload.js          # 预加载脚本与安全 Bridge 导出
├── renderer/               # 渲染层前端界面
│   ├── ball/               # 桌面悬浮球 UI
│   ├── cleaner/            # 内存清理窗口 UI
│   ├── panel/              # 主面板 (概览/图表/进程) UI
│   └── tooltip/            # 悬浮气泡 UI
├── assets/                 # 应用程序图标与静态资源
├── docs/                   # 项目需求、技术方案与设计文档
├── tools/                  # 工具脚本 (如图标生成器)
├── package.json            # 项目配置与依赖管理
└── README.md               # 项目说明文档
```

---

## 🚀 快速开始

### 依赖环境
- Node.js >= 18.0.0
- Windows 10 / 11

### 本地开发

1. **克隆仓库**
   ```bash
   git clone https://github.com/cxkc19519-bot/CoreWatch.git
   cd CoreWatch
   ```

2. **安装依赖**
   ```bash
   npm install
   ```

3. **生成图标资源**（可选）
   ```bash
   npm run gen:icon
   ```

4. **启动应用**
   ```bash
   npm start
   ```

---

## 📦 打包与发布

本项目使用 `electron-builder` 进行打包，支持一键构建 Windows 安装包（NSIS）：

```bash
npm run dist
```

打包完成后，安装包将输出在 `dist/` 目录中：
- `CoreWatch Setup 1.0.0.exe`（64位 Windows 安装包）

---

## ❓ 常见问题

1. **为什么 CPU 温度显示为 `--`？**
   - 部分笔记本或主板限制了非管理员权限下读取硬件温度传感器。
   - 解决方案：右键软件图标，选择 **“以管理员身份运行”** 即可解锁温度读取能力。

2. **无法结束某些进程？**
   - 试图终止的进程可能拥有系统级或管理员权限，需要以管理员权限启动 CoreWatch 后重试。

3. **打包或运行是否联网？**
   - CoreWatch 所有硬件监控与清理逻辑均在本地完成，无任何网络请求和远程数据上报。

---

## 📄 开源协议

本项目基于 [MIT License](LICENSE) 协议开源。
