# 语音增强主插件 dev 实测报告（C）

- 测试人：C（voice-upgrade-c）
- 日期：2026-12-27 凌晨（约 00:30–02:20，Asia/Shanghai）
- 对象：`dsh-voice-enhance` v0.1.0（A 实现 + 测试期间的斜杠修复构建）
- 环境：DSH 0.3.0-rc.4；共享 `dev` profile（端口 3091，非 `voice-test`，未触碰 web 3080）；Playwright 1.57.0 + 本机 Chromium 1200（headless，假麦克风）；Host-only mock provider `dsh-asr-mock`（仅测试，未进 web）
- 证据目录：`C:\Users\qiuju\Documents\deepseek-harness\default-workspace\_voice-enhance-dev\`（脚本、日志、mock 控制/请求记录、截图）；测试备份：`...\default-workspace\_voice-enhance-dev-backup-20261227-0030\`
- **结论：未达到“全部通过、可上线”。** 在已执行的范围内，发现 1 个安全阻塞 bug（斜杠开头文本被自动发送），A 已修复且本轮回归通过；另有多项关键验收未完成（见 §4），需要补测后才能给上线结论。本轮未发现其他功能失败。

> **最终交接状态（§8，2026-12-27，lead 收尾决定；优先于本条与 §7.4）**：**已测范围通过 + 已知未验证边界**。本条“未达到全部通过”与 §7.4“未通过（不可上线）”是 lead 决定前的中间结论，保留原文以便追溯；最终结论与准确残余清单见 §8。本文不做部署、不再补测、不占用 dev。

## 1. 结果总览

| 项 | 结果 | 关键证据 |
|---|---|---|
| 安装/加载 | 通过 | dev 启用官方 voice bundle + 主插件 + mock；Playwright 页面无 `[voice-enhance]` 错误、无 `slot entry crashed`、无模块加载错误；官方设置页正常打开，provider 下拉可选 |
| 影子入口与唯一麦克风 | 通过（首屏/加载） | 新会话空闲时 `[data-voice-enhance]` = 1、官方 `[data-voice-activity]` = 0、官方 `开始录音` 按钮 = 0；点击后进入 `requesting/recording` |
| 官方设置页/Provider 选择 | 通过 | 通过 `speech-to-text` 官方页选 `Mock ASR 云端识别` 后，`dev/cordis.patch.yml` 写入 `defaultProvider: mock-asr`，`autoOrder` 保持 `[deepseek-asr, sensevoice-local]`；官方页显示“当前使用：DeepSeek 云端识别”更新滞后为页面缓存，实际后续请求由 mock 接收 |
| 失败×3 → 重试 → 成功（同 WAV） | 通过 | `rate-limited → timeout → service-error → ok`：mock 收到 4 次请求，WAV SHA-256 唯一（`46d377…1b53`）、字节均 42284；`getUserMedia` 计数始终 1；重试不新开麦；停止后音轨 `ended`；失败文案分别“识别请求过于频繁/识别超时/语音服务出错”，反馈行含“重试识别” |
| 空结果 | 通过 | mock 返回空文本：反馈 `empty`、文案“未识别到语音，请重试或重新录音。”，不插入、不提交；点“重试识别”成功后在已有草稿后插入结果 |
| 取消/丢弃 | 通过 | 录音中 ✕ → idle、无请求；转写中（mock 延迟 4.5s）✕ → abort、mock 收到 abort、无迟到插入；音轨均 ended |
| 自动发送默认关 | 通过 | 首次装载默认无设置键、开关未勾选；成功识别只插入草稿 |
| 设置 UI 与持久化 | 通过 | 插件详情页 `[data-testid="auto-send-toggle"]` 点击后 `localStorage['dsh-voice-enhance.settings.v1']={"autoSend":true}`；重载页面后仍生效；文案已为“跟随默认 Enter / busyEnter / 手动 Ctrl+Enter 不受影响”版本 |
| 自动发送正例（空草稿+普通文本） | 通过 | 自动发送开启、空草稿、mock 文本 `AUTO_SEND_A 请只回复 ok`：识别成功后草稿清空、会话出现该消息并启动一次生成（随后正常完成）；`getUserMedia` 仍 1 次 |
| 非空草稿不发送 | 通过 | 草稿“已有草稿：”+ mock 文本 → 识别后草稿为“已有草稿：AUTO_GUARD_B”，会话无该文本、无生成 |
| 转写中用户编辑 → 冲突，不自动发送 | 通过 | mock 延迟 3.2s；转写中键入 `USER_TYPED` → 反馈 `conflict`、文案“草稿已被修改，未能插入。”、仅“插入”按钮；无自动提交；点“插入”后草稿 `USER_TYPEDAUTO_CONFLICT_D`，无自动发送 |
| **斜杠/空白+斜杠/零宽+斜杠不自动发送** | **修复后回归通过** | 见 §2。修复后：`/AUTO_SLASH_1`、`  /AUTO_SLASH_2`、`\u200B/AUTO_SLASH_3`、`\u3000/AUTO_SLASH_4` 均只留在草稿、未进入会话、未触发生成（4 次转写请求各 1 次）；`hello dsh agent` 与 `A /B` 仍正常自动发送（各 1 次）；草稿 `/AUTO_SLASH_5` 手动 Enter 由官方处理（进入会话并触发生成），插件不拦截 |
| 忙时 Enter：queue（dev 默认） | 通过（观察） | 先发长问题进入生成（停止生成按钮存在）→ 自动发送 `VOICE_BUSY_Q_1`：草稿清空、文本进入**排队消息**（出现“编辑排队消息/删除排队消息/插话发送”、Cmd/Ctrl+Enter 提示），仅 1 条；`getUserMedia` +1（本次录音） |
| 忙时 Enter：steer（临时将 `ui-conversation.busyEnter=steer` 并重启） | 通过（观察） | 生成中自动发送 `VOICE_BUSY_S_1`：草稿清空、文本直接进入会话（无排队条、无编辑/删除排队按钮）、仅 1 条；与 queue 表现不同，符合 steer 走即时插话路径；`getUserMedia` +1 |
| TTL/过期（测试构建） | 通过 | `npm run build:test`，页面加载前 `window.__voiceEnhanceTest={ttlMs:3000}`。首次失败反馈：探针 `hasAudio=true, audioBytes=30764, retainedForMs≈27`；1.5s 后仍在；1.5s 时点重试得到第 2 次失败：`attempt=2`、`retainedForMs≈102`（重新计时）；再 2.0s 后（距重试 2.0s）仍 feedback、有音频；重试后 3.0s 变 `feedback='expired'`、`hasAudio=false, audioBytes=0`、无“重试识别/插入”、仅“重新录音/✕”、文案“录音已过期，请重新录音。”；点“重新录音”`getUserMedia` 1→2、进入 recording；丢弃后回 idle、探针无音频 |
| 生产构建无测试探针 | 通过（最终构建） | A 修复后 `lib/client.js`（59318 字节）经页面验证 `typeof window.__voiceEnhanceTest === 'undefined'`；`npm run check` 通过；`lib/client.js` 中不含 `__voiceEnhanceTest`。注意：测试期间一次页面加载（旧构建/旧实例）曾出现探针，已通过在 A 修复后重启实例消除；上线前仍应以最终产物重新 `npm run check` |
| 停用 bundle 后官方恢复（刷新后） | 通过 | 通过插件页开关关闭 `dsh-voice-enhance` 后（bundle 从 `dev/package.json` 移除），重启/刷新：无 `[data-voice-enhance]`、官方“开始录音”=1；官方基线可录音；mock 成功插入 `OFFICIAL_BASELINE_OK`；mock 失败显示“请求过于频繁，请稍后再试”，仅有“重新录音/取消”，无同音频“重试识别”，符合官方 legacy 行为 |
| 卸载并刷新、review 中同 priority 冲突、`slots.inject` 重挂 | **未执行** | 见 §4 |
| 官方 DeepSeek/SenseVoice 真实识别 | **未执行（用 mock 代替）** | 为避开付费/网络与不稳定的生成式调用；官方设置页已显示 DeepSeek/SenseVoice 就绪（SenseVoice 模型存在）。真实 ASR 冒烟需 lead 另定 |
| 4 个竞态（附件/引用/发送/完成瞬间连按） | **部分** | 仅完成“转写中编辑草稿 → 冲突不发送”；附件、引用、转写中按 Enter、完成瞬间连按 Enter、提交 no-op、locked 变化未测 |
| busyEnter 其余分支 | **未完成** | 空闲/不可 steer 自动发送为 queue 的部分场景（空闲正例已发、不可 steer 未测）、`busyEnter` 偏好不可读→不提交留草稿、生成中切换偏好、手动 Ctrl+Enter 反向模式未独立验证；queue/steer 的“模式”是通过排队 UI 有无与直接入会话推断，未在服务端/事件层核对实际 mode |
| 停用不刷新即时恢复 | **未确认** | 见 §4 |

## 2. 阻塞 bug：斜杠开头文本被自动发送（已修复并回归）

- 发现时构建：`src/core.cjs` 已有 `startsWithSlash()` 且单测只测 helper；`autoSendGate()` 与 `handleInsert()` 未调用，`autoSendGate` 只校验 `input.draft === expectedDraft`。
- 复现（生产构建、autoSend=开、空草稿、mock 文本 `/AUTO_SLASH_C`）：识别后**草稿清空**，`/AUTO_SLASH_C` 进会话并触发一次生成（`停止生成` 按钮出现；同会话随后出现“排队发送”等运行中 UI）。这是用户安全红线（斜杠命令/意外自动发送）。
- A 修复（本轮已收到 lead 同步，源码核对）：
  - `isSlashPrefixed(text, expectedDraft)`：`startsWithSlash(text) || startsWithSlash(expectedDraft)`，基于 `visibleText`（去零宽/格式字符）；
  - `handleInsert` 侧 `canScheduleAutoSend` 检查；
  - `autoSendGate` 第二道防线 `isSlashPrefixed(input.draft, expectedDraft)`；
  - 最终生产构建 `lib/client.js`（59318 字节）已包含修复，`window.__voiceEnhanceTest` 不存在。
- 回归（生产构建；新会话；autoSend=开）：
  - 4 个斜杠变体均**不自动发送**，草稿保留原文、无会话入站、无生成；4 次转写请求正常（说明识别成功但只插入）。
  - `hello dsh agent`、`A /B` 各自动发送一次（草稿清空、进入会话）。
  - 草稿 `/AUTO_SLASH_5` 手动 Enter 后由官方提交并启动生成（插件不拦键盘；手动行为未改变）。
- 另注：第一次斜杠复现时，A 的修复构建尚未生效（旧实例），旧测试曾因测试脚本“清空草稿后等待时间不足”留下不完整的结果；均为测试/时序问题，不是新缺陷。

## 3. 测试方法与环境证据

- 启动：`dsh --profile dev --host 127.0.0.1 --port 3091 --no-open`（token 来自启动日志；仅在 `127.0.0.1`，未发布到 tailscale；web 3080 PID 18604 全程未被重启/修改）。
- 假麦克风：Playwright `chromium.launch({headless:true, args:[--use-fake-ui-for-media-stream, --use-fake-device-for-media-stream, --use-file-for-fake-audio-capture=tts.wav]})`；`addInitScript` 包装 `navigator.mediaDevices.getUserMedia` 计数并记录 tracks。
- mock provider：`_voice-enhance-dev/mock-asr`（Host-only，模块级 `inject=['speechToText']`，providerId `mock-asr`，language auto，location cloud）；每请求读 `control.json`（响应队列：`fail(code)`/`empty`/`ok(text,delayMs)`），返回真实 `SpeechTranscriptionError`；`requests.jsonl` 只记录 provider/language/字节数/SHA-256/outcome，不记音频/文本/key。
- mock 选择：通过官方语音设置页下拉选择，配置落入 `dev/cordis.patch.yml` 的 `speech-to-text.config.defaultProvider: mock-asr`，随后已清理。
- 构建：TTL 测试用 `npm run build:test`，页面前注入 `ttlMs=3000`；测后恢复生产构建。A 在测试期间发布了斜杠修复，最终回归使用其生产构建。
- 日志/截图：`e2e-retry.cjs` → `retry.log/retry-out.json`；`e2e-autosend.cjs` → `autosend.log`；`e2e-ttl.cjs` → `ttl.log`；`e2e-disable.cjs` → `disable.log`；`e2e-official.cjs` → `official.log`；`e2e-slashfix2.cjs` → `slashfix2-console.log`；`e2e-busy.cjs` / `e2e-busy-steer.cjs` → `busy-console.log` / `busy-steer-console.log`。

## 4. 未完成/未验证项（上线前需补测）

1. **4 竞态**：转写中新增附件（`draftRev` 不变，需验证 `useInput` 已提交快照捕获 `attachmentIds` 并拒绝发送）、转写中插入引用 chip、转写中按 Enter/点发送、识别完成瞬间连按 Enter；以及 `submit()` no-op、`locked` 转写中变化、`autoSend` 转写中关闭。已完成的只有“转写中编辑草稿→冲突不发送”。
2. **忙时四态**：`busyEnter` 偏好不可读→不提交留草稿；不可 steer（子代理非 continuable）→ queue；空闲→queue（已间接覆盖空闲正例）；生成中切换偏好。当前仅观察到 queue/steer 两个正例的 UI 差异；未在服务端/事件层核对实际提交 mode，也未测试手动 Ctrl+Enter 反向模式。
3. **停用即时恢复**：本轮停用 bundle 后是刷新/重启后验证官方恢复；`slots.inject` 在 owner 重挂时自动重注册、同 priority 冲突捕获、更低 priority 第三方抢占未在真实页面构造。
4. **卸载并刷新**：未做（避免移除后还要重装影响窗口）；官方恢复目前只验证了“停用 + 刷新”。
5. **附件/引用 guard**：未测（自动发送空草稿+附件/引用不发送）；仅代码审查与 A 单测覆盖。
6. **真实官方 ASR**：未调用 DeepSeek/SenseVoice 真实识别（本轮全部用 mock）；SenseVoice 模型文件存在、设置页显示就绪，但本轮未用真实语音验证官方栈。
7. **默认 Enter 手动行为**：仅在 slash 草稿上验证了手动 Enter 由官方处理；未在生成中手动验证 Ctrl+Enter 与 queue/steer 的反向关系。
8. **其他**：`slots.inject` 与 `plugins.bundle.config` 配置页（词表等，下一期）；`autoSend` 跨标签页关闭；主题/窄屏；TTS 非语音噪声对真实麦克风的影响未验证。

## 5. 清理与 dev 当前状态

- 备份（测试前）：`_voice-enhance-dev-backup-20261227-0030\{package.json, cordis.patch.yml, pnpm-lock.yaml, pnpm-workspace.yaml}`。
- 观察到的测试副作用（已处理）：
  - `suggest-ghost` 等插件在 dev 测试期间改写了自己的 `_hot/_push/_residual`（含测试文本）；已用备份**整体恢复 `dev/cordis.patch.yml`**（当前与备份逐行一致）。
  - 测试创建的 **15 个会话**（`session-34ff4170…` 至 `session-c1da589b…`，含空“新会话”与自动发送/排队测试会话）已从会话存储与 `~/.dsh/storages/workspace.json` 的 `sessionIds` 中移除；删除前已备份到 `_voice-enhance-dev-backup-20261227-0030\sessions-created-by-c\`（含 `workspace.json.before`）。未触碰其他会话（保留 64 个 `session-*` 与全部旧格式会话）。
  - 测试专用 `dsh-asr-mock` 已从 dev `package.json`、`node_modules` 移除（`pnpm remove` + 手工清残留 symlink、bundle 条目）；mock 源码留在测试目录，未安装到 web。
  - `speech-to-text.defaultProvider: mock-asr` 与临时 `ui-conversation.busyEnter: steer` 随 `cordis.patch.yml` 恢复而移除；`autoOrder` 仍为原值。
- **dev 保留**：官方 `@deepseek-ai/dsh-experimental-voice-input-bundle` + `dsh-voice-enhance`（link 到仓库，当前生产构建）启用；这是主插件运行所必需，便于后续云 ASR 期继续测试或由 lead 决定是否移除。dev 与备份的差异仅这两项 bundle 及 `dsh-voice-enhance` 依赖/lock 条目；`package.json` 相对备份的 diff 请以 `_voice-enhance-dev-backup-20261227-0030` 对比。
- 3091 实例已停止；web 3080 PID 18604 全程存活；端口检查仅 3080 监听。`dev` 可再次启动（清理后以 `--dump-config` 验证组合成功，未重新跑功能）。
- 测试消耗：自动发送/忙时测试真实触发过若干次 dev 默认模型（`opencode-go`，如 `AUTO_SEND_A` 一次约 9s、16.3K tokens；`hello dsh agent`、`A /B`、手动 Enter、busy queue/steer 等各有 1 次运行/插话），消耗了少量 OpenCode Go 额度；未调用 DeepSeek 官方 ASR/云 ASR 付费接口。相关测试音频/文本均未写入插件仓库（测试脚本、日志、备份都在 `_voice-enhance-dev*` 目录）。

## 6. 建议给 A/lead 的下一步

1. 补测 §4 的 1–4（尤其附件竞态、busyEnter 不可读、停用即时恢复、手动 Ctrl+Enter）。
2. 对最终生产构建再跑一次完整回归（`npm run check` + §4 补测），并确认 `window.__voiceEnhanceTest` 在生产构建不存在。
3. 上线前按 `docs/DESIGN.md` §6.1 由 lead 定 web 3080 维护窗口与备份；本轮未上线、未改 web。
4. dev 保留的 voice bundle/voice-enhance 是否保留请 lead 决定；如需完全回到测试前状态，可恢复备份 `package.json` 并移除 `dsh-voice-enhance` link（mock 已移除）。

---

关联：tree=tree-4b002655d468f392；tasks=voice-review；`docs/DEV-HANDOFF.md`、`docs/DESIGN.md`（修订 4）

---

## 7. 第 2 轮 dev 实测（2026-12-27 02:35–03:15，lead 批准继续共享 dev）

**本轮结论：仍不能给“可上线通过”；已补齐测到的项全部通过，未发现新的功能 bug。** 第 1 轮唯一阻塞（斜杠自动发送）已修复并回归；下列 4 类验收仍**未验证/未完成**，需要继续窗口或明确接受残余风险：① 停用行不刷新即时恢复（及卸载）在插件管理 UI 上未得到确定结果；② `autoSend` 转写中关闭；③ busy 的“偏好不可读→不提交”“不可 steer→queue”“生成中切 busyEnter”、以及提交 no-op/locked；④ 引用 chip 与“转写中新增附件”的提交边界竞态；另 SenseVoice 真实识别未跑。

环境：同一共享 dev（3091），备份 `_voice-enhance-dev-backup-round2-20261227-0235`；重新 link mock、写入 `speech-to-text.defaultProvider=mock-asr`（清理已撤销）；生产构建（A 修复后 `lib/client.js`，`window.__voiceEnhanceTest` 不存在）；仍不碰 web 3080，不调用付费 ASR。

### 7.1 本轮通过/新增证据

| 项 | 结果 | 证据（脚本在 `_voice-enhance-dev/`） |
|---|---|---|
| 附件 guard（录制开始已有附件） | **通过** | `e2e-races2.cjs`：空草稿但先经“+→文件”附加 `attach-probe.txt`（UI 显示 TXT 31B），autoSend=开；mock 返回 `ATTACH_GUARD_TEXT` 后文本只进入草稿、会话无该文本、无生成、无 `停止生成`；附件仍在。`gum` 1、无重建会话 |
| 转写中按 Enter（干净新会话） | **通过** | `e2e-races3.cjs`：mock 延迟 3.5s；转写中键入 `USER_ENTER_TEXT2 请只回复 ok` 并按 Enter → 该用户消息恰 1 条（`iQTvMG_plainRun`）；延迟结果到达后 `feedback=conflict`、draft 空、无 `ENTER_RACE_TEXT2` 外泄、无自动发送；点“插入”后 `ENTER_RACE_TEXT2` 只进草稿（`outside=0`），不自动发送 |
| 结果完成瞬间连按 Enter | **通过（一次消息）** | 同一脚本：空会话、autoSend=开、mock 延迟 1.4s 返回 `VEXRAPID8 请只回复 ok`；停止后立刻在编辑器连按 Enter 40 次（约 70ms 间隔）。结果出现时：`outside` 的 `VEXRAPID8` 仅 1 个用户消息（`iQTvMG_plainRun`），草稿清空；后续只有助手回复、侧栏标题/面包屑副本，无第二条用户消息。证明 Enter 与插件 auto-submit 任一交错都最多发一条 |
| 手动 Ctrl+Enter（生成中，busyEnter=queue） | **通过（观察）** | `e2e-ctrlenter.cjs`：生成中（`停止生成` 存在）键入 `VOICE_MANUAL_CTRL 请只回复 ok` 按 Control+Enter → 消息直接进入会话（`iQTvMG_plainRun`）且**没有**排队 UI（编辑/删除排队消息），符合“反向=插话”的官方行为；插件启用且未拦截键盘 |
| 附件/引用不在 autoSend 条件 | 部分 | 已有附件不发送通过；“转写中新增附件”无法经“+”触发：`transcribing` 时活动行展开，`添加文件或调用指令` 不属于可点击的 accessory，`getByText('文件')` 超时（这是 UI 设计使然，不是插件 bug）。拖放新增未测；引用 chip：在编辑器键入 `@`/`@a` 未出现引用选择器（本轮 dev），未做 E2E，仅 A 的 `autoSendGate` 单测覆盖 `occurrences` 非空 |
| 忙时 queue / steer 正例 | 通过（第 1 轮） | 第 1 轮已有：queue→1 条排队消息；临时改 `busyEnter=steer` 并重启→直入会话无排队条。两者都只 1 条 |

### 7.2 本轮未完成/未验证（阻塞“可上线通过”）

1. **`autoSend` 转写中关闭**：`e2e-races3.cjs` 在 15s 延迟转写中切到 Plugins→本插件，成功把开关关成 `{"autoSend":false}`（5.75s）；但随后用 `page.goBack` 返回时落到非应用文档（`localStorage` 访问被拒），无法观察原会话是否保留/结果是否插入。也未能证明切页时会话组件未卸载（若卸载则请求与音频按设计被清理，属另一路径）。**未验证**。另：插件设置与对话不在同一视图，跨标签页改开关不会更新本页内存 `settingsStore`（第 1 轮已记），所以“同视图转写中关闭”目前 UI 上不可达。
2. **停用不刷新即时恢复**：用 bundle 详情页的行开关 `启用组件 语音输入增强` 点关闭：10s 内 `aria-checked` 仍为 true、无页面 reload；随后再点一次时状态变为 false（异步/延迟翻转），而会话页仍显示 `[data-voice-enhance]`，未能观察到“无刷新回到官方麦克风”。第 1 轮的**停用 bundle + 刷新/重启**后官方恢复已验证；本轮未得到“行停用即时恢复”的确证，也未做卸载（避免重装影响窗口）。**未验证**；需先确认插件管理器在共享 dev 下的行开关生效时序，或按平台实际（可能要刷新）记录为已知限制。
3. **busy 其余分支**：`偏好不可读→不提交留草稿`、`不可 steer→queue` 无法在正常 dev 会话中构造（top-level 会话 `subagent=null` 即可 steer；需注入不可用 `configForms`/非 continuable 子代理），仅 A 的 `defaultEnterMode` 单测与源码检查覆盖，**未在浏览器验证**。“生成中切 busyEnter”：第二标签页在生成中改设置的尝试因长回答在自动发送前已结束（发送时已空闲→直发，不构成忙时）且第二标签页行按钮在切焦点后定位失败，**本轮无效**；静态 queue/steer 正例已覆盖同样路径。
4. **`submit` no-op、`locked` 变化**：未能在真实 UI 构造（autoSend 闸门已保证非空草稿且提交边界；`locked` 需模态/阻塞态）；仅单测 `autoSendGate`（locked、phase、attachments、occurrences）与源码检查覆盖。
5. **`slots.inject` owner 重挂 / 同 priority 冲突**：未做（需额外测试 client bundle 注册同槽位或使 conversation owner 重挂）；仅第 1 轮单测与源码核对。
6. **真实 SenseVoice/DeepSeek ASR**：本轮未跑（时间；且 DeepSeek 判定可能计费，按 lead 指示不跑）。SenseVoice 本地免费路径与多语言/设备错误未验证。
7. 其他未测：附件拖放、提交 no-op、`autoSend` 偏好不可读、生成中偏好切换、官方设置页/主插件 section 的下一期内容（未实现）。

### 7.3 本轮清理

- 关闭 3091；**恢复** `dev/package.json`、`cordis.patch.yml`、`pnpm-lock.yaml` 到第 2 轮开始备份（`_voice-enhance-dev-backup-round2-20261227-0235`，即第 1 轮清理后的干净态：仅保留官方 voice bundle + `dsh-voice-enhance`，无 mock、无 speech-to-text/busyEnter 覆盖）；移除 `dsh-asr-mock` 依赖/link/条目；`cordis.patch.yml` 中无 `speech-to-text`/`busyEnter` 测试项。
- 第 2 轮创建的 **8 个会话**（`01be0637…`、`0bfcdebc…`、`777a6dc2…`、`8d0849b1…`、`e2bf6825…`、`e5883c8b…`、`edc9b7ed…`、`fe9cdf9b…`）已备份到 `...backup-round2.../sessions-created-by-c` 并从会话存储与 `workspace.json` 移除；保留 64 个既有/前轮 `session-*`。第 1 轮会话仍在第 1 个备份中；未触碰用户既有会话。
- web 3080 PID 18604 未重启、未改 web profile；3080 监听仍在，3091 已关闭。
- 本轮再次触发若干次 dev 默认模型生成（OpenCode Go，含长回答、Enter/Ctrl+Enter 竞态），消耗少量额度；未调用 DeepSeek/Qwen 付费 ASR；未安装任何新依赖到 web。

### 7.4 给 lead 的最终判定

- **最终结论（截至本轮）：未通过（不可上线）——但非“已测功能失败”**。已测范围（含斜杠修复回归、附件 guard、转写中 Enter、完成瞬间连按 Enter、手动 Ctrl+Enter）全部通过；未发现除已修复斜杠 bug 外的新 bug。
- 未通过的原因仅剩 **§7.2 的验证缺口**：停用即时恢复/卸载、autoSend 转写中关闭、busy 不可读/不可 steer/生成中切换、submit no-op/locked、引用与转写中附件竞态、slots 重挂/冲突、真实本地 SenseVoice。其中 1/4/5 需测试夹具或代码注入（非正常用户路径），2 在当前 UI 下不可达；请 lead 决定是安排继续窗口补齐，还是把这些列为“已说明的残余未验证项”并由 A/B 评审接受。主插件代码未发现需 A 修改的新缺陷。

---

## 8. Lead 收尾决定与最终交接结论（2026-12-27）

### 8.1 决定记录

- 来源：lead 经 agent 消息转达的收尾决定（2026-12-27，本报告最后更新时点；非测试执行结果）。
- **决定：已测范围通过。** 覆盖：第 1/2 轮报告中所有“通过”项（§1–§3、§7.1），含：影子入口与唯一麦克风、官方设置页/Provider 选择、同 WAV 重试不重新开麦、空结果/取消、自动发送默认关/正例/非空草稿/冲突、斜杠 bug 修复后的回归（`/`、空白+/、零宽+/、全角空格+/ 不发送；普通文本正常发送）、TTL/过期、附件 guard、转写中 Enter、完成瞬间连按 Enter、手动 Ctrl+Enter（生成中）、停用 bundle + 刷新/重启后的官方恢复等。
- 本轮实测**未发现除已修复斜杠 bug 之外的新功能 bug**；斜杠开头文本被自动发送（安全阻塞）已由 A 修复，C 复测通过。
- **不再强制补测**：C 所列残余项（§8.2 的 4 项 + 后续确认接受的 §8.3 的 3 项），由 lead 接受并统一记为 **“已知未验证边界”**。这些项**不得写成已验证/已通过**；其中 §8.3 的三项由 lead 在收尾后续确认中按同一口径接受（见 §8.3 注记）。
- 真实 DeepSeek/SenseVoice 云端 ASR 不额外付费验证（本轮均未调用付费 ASR）；本地 SenseVoice 可选、非阻塞。
- 后续约束：**不部署 web、不占用 dev、不再补测**；报告保持可追溯（本轮仅追加/标注文档，未启动 3091、未改 dev/web profile、未安装/卸载任何包）。

### 8.2 Lead 本次明确接受的“已知未验证边界”（不再强制补测，不得写成已验证）

对应 C 在第 2 轮消息中编号的 2/3/4 及真实 ASR；括号内为报告 §7.2 的原始条目：

1. **停用不刷新即时恢复 / 卸载并刷新**（§7.2-2）：共享 dev 中通过插件管理 UI 点行开关“启用组件 语音输入增强”后，10s 内未观察到 `aria-checked` 变化，随后异步翻为 false 时仍显示插件；未能确证“不刷新即恢复官方麦克风”。已确证的只有：第 1 轮 bundle 停用 + 刷新/重启后官方麦克风与 legacy 行为恢复；卸载并刷新未执行（避免重装影响窗口）。**边界：行停用即时恢复时序与卸载恢复路径待平台/后续确认。**
2. **busy 其余分支**（§7.2-3）：
   - `busyEnter` 偏好不可读 → 不提交、文本留草稿；
   - 生成中但 steering 不可用（非 continuable 子代理）→ queue；
   - 生成中切换 `busyEnter` 后下一次自动发送按新值（本轮第二标签页实验因运行提前结束与行定位失败无效）。
   以上未在真实浏览器构造；仅 A 的 `defaultEnterMode`/`autoSendGate` 单测与源码检查覆盖。已确证的静态正例（queue→1 条排队；steer→直入会话无排队；均只 1 条）与手动 Ctrl+Enter 反向行为不在此边界内。
3. **`submit` no-op 与 `locked` 变化**（§7.2-4）：autoSend 发送时 `submit()` 恰为 no-op（草稿保留、无消息、只调用一次）及转写期间 `locked` 变 true 的组合，未在真实 UI 构造；仅单测/源码路径覆盖（`autoSendGate` 对 `locked` 的拒绝、`submit` 不重试）。**边界：真实运行时的 no-op/locked 组合未验证。**
4. **真实 DeepSeek / SenseVoice ASR**：未验证（未调用 DeepSeek 付费/在线 ASR，也不额外付费验证；本地 SenseVoice 可选、非阻塞；下一期若需要，按预算/批准再测）。本轮官方栈识别全程使用 loopback mock，未冒充真实 ASR 结果。

### 8.3 Lead 已接受为“已知未验证边界”的其他项（按同一口径，不再强制补测，不得写成已验证）

以下三项在 §7.2 中仍列为未完成/未验证。lead 在收尾后续确认中明确：这三项**同样按“已知未验证边界”由 lead 接受**，不再强制补测，**不得写成已验证**。原始未验证事实如实保留如下（不因接受而改变；“部分验证”仍只指已测部分）：

1. **`autoSend` 转写中关闭**（§7.2-1）：同一视图不可达（设置页与对话分离）；跨标签页不同步；切页后 `goBack` 非应用文档导致无法观察原会话。未验证。
2. **引用 chip 与“转写中新增附件”竞态**（§7.2-5）：已有附件（录制前添加）不自动发送已通过；“转写中新增附件”因活动行展开时“+”控件不可用，未通过 UI 覆盖（拖放未测）；引用 chip 未触发（`@`/`@a` 无选择器），仅单测覆盖 `occurrences`。**部分验证，竞态部分未验证。**
3. **`slots.inject` owner 重挂 / 同 priority 冲突**（§7.2-6）：未做（需额外测试 client bundle 或在 owner 重挂场景构造）；仅第 1 轮单测/源码核对。未验证。

> 注记（lead 收尾后续确认）：以上 3 项与 §8.2 的 4 项同样是“已知未验证边界”，由 lead 接受、不再强制补测；不得在任何上线说明/验收表中写成通过或已验证。本报告不做任何补测或部署。

### 8.4 最终交接结论

**已测范围通过 + 已知未验证边界。**

- **已测范围通过**：以 §1–§3、§7.1 及 §8.1 的通过清单为准；唯一安全阻塞 bug（斜杠开头自动发送）已修复并由 C 回归通过；两轮真实浏览器实测未发现其他功能 bug。
- **已知未验证边界**：§8.2（4 项）+ §8.3（3 项），共 7 项，**均由 lead 接受为“已知未验证边界”、不再强制补测**；§8.3 保留原始未验证事实（含部分验证的边界）。全部**不得**写成已验证/已通过。
- **环境状态**：dev 未占用（3091 已停；按 §7.3 恢复到仅保留官方 voice bundle + `dsh-voice-enhance` 的干净态，mock 已移除）；web 3080 未被重启/修改；未部署 web。备份与测试证据保留在 `_voice-enhance-dev-backup-20261227-0030`、`_voice-enhance-dev-backup-round2-20261227-0235` 与 `_voice-enhance-dev` 目录。
- **未做事项**：无新增测试、无部署、无付费调用、无 profile 变更（本 §8 仅文档追加）。

---

记录人：C（voice-upgrade-c）  
记录时间：2026-12-27（lead 收尾决定后）  
关联：tree=tree-4b002655d468f392；tasks=voice-review；主插件 `dsh-voice-enhance` v0.1.0（含斜杠修复）；`docs/DEV-HANDOFF.md`、`docs/DESIGN.md`（修订 4）
