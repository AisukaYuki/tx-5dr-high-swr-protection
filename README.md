# High SWR Protection Plugin (高驻波保护插件)

TX-5DR 插件 — 实时监测驻波比 (SWR)，当驻波比超过阈值并持续一定时间后自动停止发射，并支持 Webhook 通知，保护电台和天线系统。

- 版本：v1.6.1
- 类型：`utility`
- 作用域：`operator`
- 权限：`radio:read`、`network`、`operator:transmit-control`、`plugin:event-bus`

## 功能特性

- 实时监测驻波比 (SWR)
- 可配置的 SWR 阈值（支持小数）
- 可配置的持续时间阈值（防止瞬态误触发）
- 触发保护时自动停止发射
  - 硬停止（默认）：立即中断当前发射（PTT/音频）并关闭发射开关
  - 软停止：仅关闭发射开关（automation），不中断正在进行的发射
- 通过 `eventBus` 通知其他自动插件停止（自愿协作机制）
- Webhook 通知（支持企业微信、飞书、钉钉、Server 酱等）
- 可配置的 Webhook 最小通知间隔（防刷屏）
- 实时 SWR 状态面板（iframe 面板，含数值/进度条/TX 状态徽标）
- 中/英/日 三语界面

## 工作原理

TX-5DR 官方插件 API 无法直接读取 SWR/meter 数据（`ctx.radio.capabilities` 不暴露 SWR，`bus:meterData` 是服务端内部事件总线，不对插件开放）。因此本插件采用 **iframe WebSocket 桥接** 方案：

1. 插件注册一个 iframe 面板（`ui/swr-monitor.html`），由面板自身连接前端同源 WebSocket 端点 `/api/ws`，订阅 `meterData` 消息。
2. 面板从 meter 数据中提取 SWR 与发射状态，通过 `bridge.invoke('reportSwr', data)` 回传插件后端（经 `registerPageHandler` 的 `onMessage`）。
3. 后端收到 SWR 后判断是否超阈值，持续超阈值达设定时长则停止发射并发送 Webhook。
4. 后端通过 `ctx.ui.pushToPage()` 把保护状态（normal/warning/stopped）推回面板显示。
5. 若 3 秒未收到 iframe 上报，认为数据过期并清空状态。

> 这是 TX-5DR 上读取 SWR 数据的唯一可行路径。

## 安装方法

将 `high-swr-protection` 目录复制到 TX-5DR 的插件目录：

| 平台 | 路径 |
|------|------|
| Windows | `%LOCALAPPDATA%\TX-5DR\plugins\` |
| macOS | `~/Library/Application Support/TX-5DR/plugins/` |
| Linux (桌面) | `~/.local/share/TX-5DR/plugins/` |
| Linux (server 包) | `/var/lib/tx5dr/plugins/` |
| Docker | `/app/data/plugins/` (容器内) |

复制后重启 TX-5DR 或在插件管理中刷新，进入操作员设置 → 插件，找到 "High SWR Protection" 并启用。

## 配置说明

| 设置项 | 默认值 | 说明 |
|--------|--------|------|
| 驻波比阈值 (SWR) | 2.0 | 当 SWR 超过此值时进入告警计时 |
| 持续时间 (秒) | 2 | SWR 超阈值后需持续多久才停止发射 |
| 仅停止自动化发射 (软停止) | 关闭 | 关闭=硬中断当前发射+关发射开关；开启=仅关发射开关，不中断手动发射 |
| 启用 Webhook 通知 | 关闭 | 是否发送 Webhook 通知 |
| Webhook URL | - | 接收通知的 Webhook 地址 |
| 最小通知间隔 (秒) | 60 | 两次通知之间的最小间隔 |

## Webhook

触发高驻波保护时，插件向配置的 URL 发送 HTTP POST（JSON），并按平台自动适配格式：

- **钉钉** (`oapi.dingtalk.com`)：`msgtype: markdown`
- **企业微信** (`qyapi.weixin.qq.com`)：`msgtype: markdown`
- **飞书** (`open.feishu.cn` / `open.larksuite.com`)：`msg_type: text`
- **Server 酱** (`sctapi.ftqq.com` / `sc.ftqq.com`)：`title` + `desp`
- 其他：发送通用 JSON（含 event/timestamp/operator/frequency/band/swr/threshold 等字段）

Webhook URL 在发送前会清除 `` ` " ' < > `` 等特殊字符。

## 文件结构

```
high-swr-protection/
├── plugin.js              # 主入口（后端逻辑）
├── ui/
│   ├── swr-monitor.html   # iframe 面板页面
│   └── swr-monitor.js     # WebSocket 订阅 + 桥接回传
├── locales/
│   ├── zh.json            # 中文
│   ├── en.json            # 英文
│   └── ja.json            # 日文
└── README.md
```

## 注意事项

- 需要 `radio:read`、`network`、`operator:transmit-control`、`plugin:event-bus` 权限
- 实现了 `isAutoCallEnabled(ctx)`（`operator:transmit-control` 权限要求），返回 `true` 才能调用 `haltTransmission()`
- `haltTransmission()` 为硬中断（中断当前 TX 射频）；`stopTransmitting()` 关闭发射开关。硬停止模式两者都调用
- 建议先在安全环境中测试阈值设置

## 版本历史

### v1.6.1
- 采用 iframe WebSocket 桥接方案读取 SWR（官方 API 无法获取 SWR/meter 数据）
- 新增 iframe 实时监控面板（数值/进度条/TX 徽标/过期检测）
- 硬停止/软停止模式，关闭发射开关并通知其他自动插件
- Webhook 多平台适配 + 测试按钮 + 最小通知间隔
- 新增日文翻译

### v1.0.0
- 初始版本：高驻波检测与自动停止、Webhook 通知、中英文界面
