# Web 上线后真实浏览器验收记录（C）

- 日期/时间：2026-12-27 07:00–07:10（Asia/Shanghai）
- 目标：`https://laptop-1h57enet.tail3d140b.ts.net/`（web 实例 PID 18604，3080；验收期间未重启）
- 安装状态（lead 提供）：`dsh-voice-enhance` 0.1.0 已由插件管理器安装/启用，application=applied、enabled=true；备份 `C:\Users\qiuju\.dsh\backups\web-before-voice-enhance-20261227-065039`
- 约束：只读/UI；不改 web/profile、不重启；不打印 token/cookie；不实际录音/不调用任何付费 ASR；不创建测试会话
- 工具：`browser_use` 工具初始化报错（`Cannot read properties of undefined (reading 'playwright')`），未使用；改用本机 Playwright 1.57.0 + Chromium 1200 headless，**复用现有 browser-use 共享浏览器 profile**（`~/.dsh/browser-use/playwright/chrome/shared`）中已有的登录会话打开站点；全程未读取/打印 token 或 cookie，也未手工输入任何 token。
- **结论：通过（PASS）**。页面与登录会话可用；影子麦克风生效、官方麦克风隐藏；增强插件设置页与默认关的开关可见；官方语音 bundle 已启用且 5 个组件运行中、Provider 就绪；未发现与 voice-enhance 相关的致命错误；未创建遗留测试会话；未调用付费 ASR。

## 1. 检查结果

### ① 页面加载 / 影子麦克风 / 唯一入口

- 页面正常加载，标题 `DeepSeek Harness`，已有登录会话（侧栏用户“丘俊”、工作区/会话列表可见），无需登录/输入 token。
- 为查看输入框，**只读打开既有会话**“单元测试：198 通过，2 跳过 为”（会话标题见截图 03；浏览器 localStorage `dsh.sessions.current` 指向 `session-32c346de-…`）。未点击“新会话/新建会话”，未发送任何消息，未点击麦克风，未修改会话内容。
- 输入框 DOM（headless Chromium，1440×1000）：
  - `[data-voice-enhance]` 数量 = **1**，`data-voice-enhance-action="start"`，`aria-label="开始语音输入"`
  - 官方空闲麦克风 `button[aria-label="开始录音"]` 数量 = **0**
  - `[data-voice-activity]`（官方活动行）= **0**
  - `[contenteditable="true"]` = 1
- 截图 `03-composer-shadow-mic.png`：输入框右下角仅有一个麦克风图标（本插件影子入口）。
- 控制台：无 `pageerror`，无 `[voice-enhance]`/槽崩溃/模块加载错误。存在非致命 403（来自无关插件端点的资源请求）：
  - `/api/dsh-config-manager/recovery/rollback-points/storage`
  - `/__dsh-notify-me/host-bridge`
  - `/__dsh-notify-me/reply-snippet`
  页面与其核心功能不受影响；未观察到与语音/增强插件相关的报错。

### ② 增强插件设置页 / autoSend 默认关

- Plugins → 已安装插件“语音输入增强”：页面显示 `v0.1.0`、`dsh-voice-enhance`、启用开关为开、可“卸载”；详情文案含“失败重试/自动发送默认关闭/busyEnter 跟随默认 Enter/手动 Ctrl+Enter 不受影响/录音保留 10 分钟”等，并有“打开官方语音输入设置”按钮。截图 `04-enh-plugin-settings.png`。
- 设置卡：`[data-testid="auto-send-toggle"]` 存在（count=1），`checked=false`；`localStorage['dsh-voice-enhance.settings.v1']` 为 **null**（未写入，即默认关闭）。未点击该开关。
- 未修改任何设置。

### ③ 官方语音仍启用/未被卸载（只看 UI，不录音）

- Plugins 列表（截图 `06-plugins-list.png`）：实验性插件“语音输入”（`@deepseek-ai/dsh-experimental-voice-input-bundle`）的开关为 **ON**。
- 由增强插件页的“打开官方语音输入设置”进入官方语音 bundle 详情页（截图 `05-official-voice-plugin-page.png`）：
  - 标题“语音输入 v0.3.0-rc.4 实验性”，bundle 开关为 ON；
  - 识别服务下拉含“自动（推荐）/SenseVoiceSmall (INT8) 本地识别/DeepSeek 云端识别”；当前使用“DeepSeek 云端识别”，显示“云端语音识别已就绪”；SenseVoice 显示“本地资源已准备”；
  - 底部组件清单：`共 5 个 · 5 运行中`（speech-to-text、speech-to-text-sensevoice、speech-to-text-deepseek、api-speech-to-text、ui-voice-input），均“运行中”。
  - 未点击录音/未执行转写，未调用 DeepSeek 或任何 ASR。
- 说明：首次用无音频设备的 headless Chromium 打开官方页时，“输入设备”旁出现“语音识别失败：Not supported”；用 `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` 重开同一页（仅浏览器侧虚拟设备，不录音）后输入设备显示 `Fake Default Audio Input`，该提示消失，Provider/组件均正常。这是 headless 无音频设备的浏览器环境现象，不是部署缺陷；最终截图 `05` 为后者。

### ④ 测试会话与清理

- **未创建任何新会话**：验收只读打开了一个既有会话，没有点击任何新建会话入口、没有发送消息、没有录音/提交。未删除或修改任何会话。
- 浏览器共享 profile 中的 `dsh.sessions.current` 由应用自身在打开既有会话时更新（只影响该共享浏览器 profile 的“当前会话”选择，不是 web profile/Host 配置）；未创建测试会话需要清理。
- 验收期间侧栏中出现的新会话/运行中子智能体属于 web 上的并发活动，**不是本验收动作创建**（本验收从未点击任何新建会话入口、未发送消息、未启动子智能体；且该会话带有运行中的子智能体，非只读验收可产生）；未对其做任何干预/删除。
- 本轮未改 web/profile，未重启 3080（PID 18604 始终监听 3080）；浏览器共享 profile 仅由打开页面产生常规浏览状态（当前会话选择、UI 偏好），无测试消息、无测试会话。

## 2. 证据文件（`docs/web-acceptance/`）

| 文件 | 内容 |
|---|---|
| `03-composer-shadow-mic.png` | 既有会话输入框：仅 1 个增强影子麦克风（双 mic 不出现） |
| `04-enh-plugin-settings.png` | 增强插件详情/设置页：v0.1.0、启用中、“识别成功后自动发送”未勾选 |
| `05-official-voice-plugin-page.png` | 官方语音 bundle 页：实验性 v0.3.0-rc.4、开关开、Provider 就绪、Fake 设备（+ 正文中 5/5 组件运行中） |
| `06-plugins-list.png` | Plugins 列表：官方“语音输入”实验性开关为开 |
| `01-probe.png` / `02-workspace-picker.png` | 初始加载与工作区选择过程（辅助证据） |

## 3. 未做/未验证

- 未做实际录音/转写（按 lead 要求不调用 DeepSeek/付费 ASR）；因此官方 ASR 与影子麦克风的“出声识别”未在 web 上实测。
- 未在用户本人的真实浏览器窗口操作；使用的是既有 browser-use 共享 profile（headless）。如需用户本人页面确认，请用户刷新其浏览器即可。
- `browser_use` 工具不可用（初始化异常）；以上由 Playwright 同等浏览器完成。登录态来自既有共享 profile，未索取/输出 token/cookie。
- 未修改任何配置/设置开关；未进行停用/卸载 web 插件。

---

验收人：C（voice-upgrade-c）  
关联：tree=tree-4b002655d468f392；tasks=voice-review；`dsh-voice-enhance` 0.1.0 web 上线后验收
