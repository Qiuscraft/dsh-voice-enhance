# 开发交接与 dev 验证清单（供 C）

- 实现：`dsh-voice-enhance` v0.2.0（主插件含 Qwen3-ASR Flash 云 provider、可配置 base_url/协议、volatile contextTerms、可选自动更新词表、显式官方回退；单包/单插件；独立 `dsh-voice-asr-qwen` 仅参考、不交付）。
- **v0.2.0 集成/测试/用户步骤/已知限制见 `docs/CLOUD-ASR.md`**；本文件其余内容主要是 v0.1.0 的 dev 交接与回归记录。主插件新增 Host 文件 `lib/index.js`、`lib/core.js`、`lib/terms.js`、`lib/auto-update.js`，客户端设置卡含连接设置/识别服务/计费/词表/自动更新，官方语音 bundle 页追加 `plugins.detail.section` 计费区块。
- 设计依据：`docs/DESIGN.md`（v3，已定稿；lead 2026-12-26 拍板三项）
- 本轮 A 只做实现与 Node 侧自测；**未安装 dev、未改任何 profile、未改官方包、未做浏览器 E2E**。dev 安装与实测由 C 执行，窗口由 lead 协调。

## 1. 产物与构建

- `lib/client.js`：生产客户端 bundle（当前仓库内为**生产构建**；无测试探针、无 TTL 覆盖）。
- `lib/index.js`：Host 入口（注册 `qwen3-asr-flash` provider、读取可配置凭据 ref、提供 volatile `contextTerms` 与自动更新后台 tick；不挂载 `speech` Remote、不改官方 provider/autoOrder）。
- `lib/core.js` / `lib/terms.js`：Qwen 请求/错误分类与词表工具（Host 与测试使用；客户端内联同一份 `src/terms.js`）。
- `tests/`、`scripts/`：Node 单测、构建/检查脚本。
- 运行时 `require` 只有 `react`；没有 import 任何 Harness Client 包；源码中唯一的 `@deepseek-ai/...` 字符串是 `openBundle` 的官方 bundle id。
- 构建：
  - `npm run build` → 生产构建；会删除 `test-build/`。
  - `npm run build:test` → 测试构建；`lib/client.js` 与 `test-build/client.js` 带探针/TTL 覆盖。**测完必须 `npm run build` 恢复生产，再交给 lead 上线。**
- `npm test` → 链接测试用 DSH 官方包（`scripts/link-dsh-deps.mjs`），再生产构建、`check`、`node --test`（v0.2.0 当前 46 个测试）。
  - `npm run check` → 生产产物自检（只 require react、无测试探针、无付费闸门、含 Qwen provider/contextTerms/计费 section 等）。

### TTL/探针（仅测试构建）

- 构建：`npm run build:test`。
- 在页面加载前设 `window.__voiceEnhanceTest = { ttlMs: 3000 }`（Playwright `addInitScript`），或在测试构建加载后设置 `window.__voiceEnhanceTest.ttlMs = 3000`（属性可写）。
- 只读探针字段：`phase`、`hasAudio`、`audioBytes`、`attempt`、`pendingAutoSend`、`submitted`、`retainedForMs`。`ttlMs` 可读写。
- 生产构建不定义/不读取该全局，也不含 `ttlMs` 文本；`npm run check` 会检查。

## 2. C 在共享 dev 的验证步骤（按设计 §5.1）

1. **窗口与备份**（lead 已拍板用共享 dev，不建新 profile）：确认无人使用 dev 的窗口；备份 `~/.dsh/profiles/dev/package.json`、`cordis.patch.yml`，记录 bundle 列表与语音 provider 选择原值。备份目录由 lead/C 定，不写入本仓库的 profile 文件。
2. **基线**：在 dev 启用官方 `@deepseek-ai/dsh-experimental-voice-input-bundle`（当前 dev 没有）；先不装本插件，启动 `dsh --profile dev --port 3091 --no-open`，确认官方麦克风、准备/设置页可用。
3. **安装**：按 lead/C 的插件管理流程把本目录（或打包产物）加入 dev；确认 `voice-enhance` 行启用、官方 `ui-voice-input` 仍启用；重启/重载客户端。**不要禁用官方客户端语音插件**（它挂载 `speech` Remote 与准备页）。
4. **最小验证（先做）**：
   - 控制台无 `[voice-enhance]` 错误、无 `slot entry crashed`/模块加载错误。
   - 输入框只有本插件麦克风：`document.querySelectorAll('[data-voice-enhance]').length === 1`，且空闲时 `[data-voice-activity]` 不存在（展开时我们的根行也带 `data-voice-enhance`，仍应只有 1 个；官方 `data-voice-activity` 不应出现）。
   - 官方语音输入设置页（Plugins → 语音输入）仍可打开并正常保存 provider/语言。
   - 停用本插件（不刷新）→ 官方麦克风恢复；重新启用 → 本插件回来；卸载并刷新 → 官方恢复。若平台要求刷新才能停用恢复，记录实际时机（不得默默假设）。
5. **功能**（官方 DeepSeek/SenseVoice，或 C 的 mock provider）：
   - 失败（rate-limited/timeout/service-error/invalid-audio 各一）→ 错误文案 + 保留音频；连续重试 4 次（第 4 次成功），断言：`getUserMedia` 次数不因重试增加（首次录音后不变）、同一 WAV（mock 记录 SHA-256/长度）、同 providerId/language、无自动重试；点“重新录音”才 +1。停止后所有音轨 `readyState === 'ended'`。
   - 空结果：`''`、普通空格/换行、NBSP、全角空格、零宽 `U+200B` → 不插入、不提交、保留音频、提示“未识别到语音”。
   - 自动发送默认关闭；详情页开关 `[data-testid="auto-send-toggle"]` 经设置保存（`localStorage['dsh-voice-enhance.settings.v1']` 只含 `autoSend`，布尔值）。
   - 自动发送开启后：空草稿 + 无附件/引用 + 普通文本 → 恰好一条消息、只提交一次；非空草稿/附件/引用/斜杠开头/空文本/草稿编辑/提交中（`sending`）/`locked` 变化 → 不自动发送；冲突文本走“插入”（`data-voice-enhance-action="insert"`），按当前光标插入。
   - 竞态：转写中新增附件、转写中插入引用、转写中按 Enter/点发送、完成瞬间连按 Enter；全部不重复发送。
   - **斜杠回归用例（C 已复现的阻塞 bug；修复后必须回归）**：autoSend 开、空草稿，mock/真实识别返回以下文本分别测试：
     - `/AUTO_SLASH_C`（纯 `/`）；
     - `  /AUTO_SLASH_C`（前导空格 + `/`）；
     - `\u200B/AUTO_SLASH_C`（零宽 + `/`）；
     - `\u3000/AUTO_SLASH_C`（全角空格 + `/`）。
     每个用例断言：文本**正常插入草稿**且草稿完整保留（含前导空白/零宽原样，未被清空/裁剪）；会话消息数不变、无新生成/steer/queue；探针最终 `phase='idle'`、`pendingAutoSend` 不会导致提交；不出现 `handleInsert` 排程或 `autoSendGate` 放行。对照用例：返回普通文本（如 `hello dsh agent` 或 `A /B`）仍自动发送一次。另测：草稿保留 `/A` 后**手动**按 Enter/Ctrl+Enter，行为与修前一致（原有 slash 处理/命令裁定或手动反向模式），插件不拦截按键。
     - 该回归同时有 Node 单测（`autoSendGate` 与 `canScheduleAutoSend` 覆盖 `/A`、空白+`/A`、零宽+`/A`、`A /B`、普通文本）。
   - 忙时（B2 最终语义）：用 `ui-conversation.busyEnter`（2026-12-27 实测当前 web 为 `queue`；旧文写的 steer 已过时）与 session 的 running/steering 状态验证：`busyEnter=steer` + 生成中 + steering 可用 → 自动发送走一次 **steer**；`busyEnter=queue` → queue；空闲或 steering 不可用 → queue；生成中切换 busyEnter 后下一次自动发送按新值；手动 **Ctrl+Enter** 的反向模式/`steerQueue` 保持原行为；忙且可 steer 但 `busyEnter` 读取不到 → 不提交、文本留草稿（不得退回 queue）。设置文案含“遵循默认 Enter / ui-conversation.busyEnter / 手动 Ctrl+Enter 不受影响”，不含“固定排队”。
   - 取消/切换：转写中 ✕/Esc、切会话、卸载、页面隐藏（录制阶段）；abort、无迟到插入/提交、探针 `hasAudio=false`/`audioBytes=0`、无新请求。
   - 过期（测试构建 TTL=3000ms）：失败反馈后 3s → 变成 `expired` 行（无重试/插入，仅重新录音/✕）；点重新录音产生新 `getUserMedia`、新 WAV，无旧音频请求；重试开始清计时、失败回来重新计时（用较长 TTL 或单元测试覆盖）。
   - 不可用状态：无网/Provider 未准备（或官方需登录）时点麦克风：有 `pluginNavigation` 打开官方语音输入设置页；否则显示提示；不发起录音。
   - 未就绪/无权限/设备缺失：开始录音失败 → 显示对应提示，无音频，可以重新录音或取消。
6. **清理/复位**（设计 §5.1）：关闭 3091；移除测试 mock（如安装了）；provider 选择复位为原值/`auto`；清理 `[voice-enhance-test]` 前缀测试会话；对比 dev `package.json`/`cordis.patch.yml` 与备份（仅允许保留本插件行；mock/临时配置必须移除）；确认 web 3080 未重启、web profile 未改。
7. 写 `docs/TEST-REPORT.md`：DSH/Chromium/Playwright 版本、dev/端口、mock 配置、TTL 测试值、每条用例通过/未验证/失败、清理结果、残余差异。不要写真实 key/音频。

## 3. 尚未验证（A 侧）

- 真实浏览器中的 `ctx.slots.inject` 重挂、`priority: -1` 影子渲染、首屏/停用/卸载恢复时机。
- 组件实际渲染（React hooks 在假 React 下未执行）；Hooks 顺序、各按钮/文案、`data-*` 选择器、`onActiveChange` 展开/收起。
- 真实麦克风路径：`getUserMedia` → `MediaRecorder` → `decodeAudioData` → `OfflineAudioContext` → WAV 编码/截断；音轨 ended；权限拒绝、设备缺失、轨道中断、取消竞态。
- post-render 提交边界：提交渲染的 `useInput` 快照、`lockedRef/sessionIdRef` 引用、`expectedDraft` 与编辑器插入结果精确匹配（失配应安全不发送，不允许放宽）；`submit()` 后只一条消息。
- 自动发送竞态（4 个）、`autoSend` 中途关闭、附件刚加入未及渲染、提交为 no-op。
- **默认 Enter 提交路径**：`ctx.configForms.get('ui-conversation').getSnapshot().value.busyEnter` 实际值（web 应为 steer）、`ctx.sessions.scope(sessionId)`/`sessionOf(actx)` 解析、`conversation.input.for(actx).submit(mode,'enter')` 在真实 composer 上是否与手动 Enter/Ctrl+Enter 一致（queue/steer 的观察、被 steer 的回合/排队结果）；偏好暂不可用（loading）时自动发送跳过、不改为 queue；手动 Ctrl+Enter 未被本插件影响。
- TTL 真实定时器与 `visibilitychange` 复核；测试构建探针不进入生产包（静态检查已过）。
- 官方 `catalog/follow` 流在本插件中的实际行为（包括断线/重连）。
- 官方设置页与我们的 `plugins.bundle.config` 卡片同时显示/布局；中英文界面；暗/亮主题；窄屏/手机宽度。
- 与第三方语音插件同时安装时的同 priority 冲突/更低 priority 抢占（README 已说明，但未实测）。

## 4. 与设计的偏差/实现说明

1. 波形为自绘 CSS 动画柱（`dsh-ve-wave`），**没有**用 AnalyserNode 读取真实电平；设计允许“自写 Waveform（可用 AnalyserNode 或…）”，但这里未实现电平表。未影响录音/重试逻辑。
2. Tooltip 使用原生 `title` + `aria-label`，未实现自绘浮层（避免额外依赖/样式复杂度）。
3. 录音结束后的“过大”反馈只提供“重新录音/✕”（没有重试，因为音频未保留），符合设计“超限丢弃”的要求；界面沿用 `failure` 类型。
4. 取消在**任何**阶段都丢弃音频（含转写中/失败反馈）；与设计“✕ 丢弃”一致。切会话/卸载同样清理。
5. 自动发送在 `handleInsert` 中先同步 `insertText`，再设置 `autoSendRequest`，由 `useLayoutEffect` 在提交后用 `inputRef/useInput` 的最新快照与 refs 判定；`submitted` 存在录音对象（ref）上。若 `expectedDraft` 无法计算或失配，一律不发送。
6. 自动发送的提交：**不调用 `inputActions.submit()`**（它固定 queue）。实现于 `runtime.submitAutoSend`：`ctx.sessions.scope(sessionId)` → `actx.get('conversation').input.for(actx)` → `SessionInput.submit(mode,'enter')`；`mode` 按默认 Enter 解析（running/steering 由 `ctx.sessions.sessionOf(actx).getSnapshot()`；忙且可 steer 时读 `ctx.configForms.get('ui-conversation').getSnapshot().value.busyEnter`；偏好读不到则跳过，不退回 queue）。因此插件 `inject` 含 `remote,slots,locale,sessions,configForms`；`dsh.client.inject` 增加 `@deepseek-ai/dsh-api-session-controller` 与 `@deepseek-ai/dsh-client-ui-settings`。
7. 依赖 `/plugins` 客户端模块格式：`window.__ModuleLoader__.load({ id, factory })`，运行时只 `require('react')`；未构建 source map。
8. 失败反馈中的认证/额度/不可用错误不额外加“设置”按钮（按设计本期失败行只有重试/重录/丢弃）；用户取消后再次点麦克风（未就绪时）会打开官方设置页。若 C 认为失败时应直达设置，请反馈。
9. 未提供 mock provider fixture；由 C 按测试计划准备（`tests/fixtures` 或独立测试包）。本插件只通过官方 `speech` Remote 工作，mock 注册到官方 `speechToText` 即可。
10. 官方 `speech` Remote 由官方客户端语音插件挂载；若官方客户端插件被禁用，本插件不会激活（本插件不自行 `$mount`）。这是设计约定，不是 bug。

## 5. 快速自检命令

```sh
cd C:/Users/qiuju/Documents/deepseek-harness/default-workspace/dsh-voice-enhance
npm test        # link 测试依赖 + 生产构建 + check + 46 个 Node 测试（v0.2.0）
npm run check   # 生产产物检查
npm run build:test   # 仅在做 TTL/探针 E2E 前执行；之后 npm run build
```
