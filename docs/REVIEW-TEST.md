# 测试可行性审核（C）——语音输入增强

- 审核人：C（voice-upgrade-c，测试审核）
- 审核对象：`docs/DESIGN.md`（2026-12-26 版，508 行）
- 审核范围：仅测试可行性与验收可证伪性；本轮**未运行测试、未安装、未改 profile/官方包/设计文档**
- 基线：DSH 0.3.0-rc.4；web profile 运行中（3080）；dev profile 共享且未启用官方语音
- 结论：**不通过**（8 项阻塞项，均为“把验收变成可执行、可证伪测试”的补充；**不需要更换架构**，影子占位 + 复用官方 Remote 的路线本身可行）

## 0. 结论摘要

设计对官方源码的核对基本准确，验收 1–9 的行为描述大多可转成确定性测试；影子占位（`priority: -1`）、`insertText` 同步返回布尔值、`activity` 槽为 session 级单占位、`useInput` 可由槽标准 props 取得，这几条我已从类型/源码确认，路线不构成阻塞。

但不通过的原因集中在“测试能不能真的跑起来、判据是否足够硬”：

1. 自动发送的“提交前最新状态”没有定义可靠读法，存在附件/发送竞态未被验收覆盖；
2. `busyEnter`（生成中提交是排队还是 steer）没有期望行为，验收 5 漏了忙时场景；
3. 空白识别文本（`" "`、`"\n"`）会绕过“空结果不插入/不发送”；
4. 10 分钟保留期固定且不可注入，E2E 无法在合理时间内验证过期清除；
5. 共享 dev profile + 官方语音 + mock provider + provider 选择持久化的测试隔离/清理计划未写清，禁用/卸载的“立即恢复”也没定义即时生效还是刷新后生效；
6. “不重新开麦、不泄漏音频、清除干净”缺少可量化判据和观测手段（目前只能看 UI，看不到内存/轨道/getUserMedia 调用）；
7. “改用官方识别重试”的目标写死 `deepseek-asr → sensevoice-local`，但客户端读不到 `autoOrder`，与用户配置的自动顺序可能矛盾；这是未决 11，不拍板就无法验收 10；
8. 新 provider 的“无 key”展示仍是未决 5，而验收 10 已要求无 key/错 key 行为；provider 若交付，必须先定 UI 契约。

下面先列可复用的核对结果，再逐项给阻塞项和测试补充。阻塞项修完后可只复审变更点。

## 1. 已核对事实（供 A/B 复用）

### 1.1 环境（只读）

| 项 | 结果 |
|---|---|
| `dsh --version` | `0.3.0-rc.4`；语音相关包、`dsh-client-ui-slots`、`dsh-client-ui-conversation` 均为 `0.3.0-rc.4` |
| dev profile | `C:\Users\qiuju\.dsh\profiles\dev\package.json` 的 bundles **不含** `@deepseek-ai/dsh-experimental-voice-input-bundle`；已有 9 个 bundle（含 `dsh-suggest-ghost`、`dsh-opencode-go`、`dsh-web-search-free` 等），是**多项目共享** |
| web profile | bundles 含官方 voice bundle；当前 web 实例运行在 3080（PID 18604），本会话依赖它 |
| 端口 | 3080、5173、4173 已被监听；**3091 空闲**；dev 当前未运行 |
| Web CLI | `dsh web --help` 确认支持 `--port`、`--no-open`、`--host`；`dsh --profile dev --port 3091 --no-open` 形式可用 |
| 官方 voice bundle 可安装性 | `npm view @deepseek-ai/dsh-experimental-voice-input-bundle@0.3.0-rc.4 version` 返回 `0.3.0-rc.4`，npm 上可解析 |
| 语音包来源 | web/dev 两个 profile 的 `node_modules/@deepseek-ai` 里都**没有**语音包，说明由 DSH 安装本体提供；dev 用“仅加 bundles 条目”还是 `dsh plugin --profile dev add` 启用，需测试第一步实测确认 |
| 浏览器自动化 | 本机已有多版本 Chromium（`ms-playwright`），npx 缓存中有 playwright 1.57.0/1.56.1/1.65.2，全局有 `@playwright/cli`；**workspace 本身没有 `node_modules/playwright`**，E2E 需单独装依赖或用 npx 固定版本 |
| browser_use 工具 | 权限被拒绝且不能传 `--use-fake-device-for-media-stream` / `--use-file-for-fake-audio-capture` 等启动参数，**不能**用于假麦克风自动测试；E2E 必须用独立 Playwright 启动的 Chromium |

### 1.2 契约（官方源码/类型）

- `InputActions.insertText(text, span): boolean` **同步**返回；`captureInsertion(): TokenSpan`；`submit(): void`；**没有**草稿 getter，也没有提交 mode / busyEnter 参数（`dsh-client-ui-conversation/lib/types/client/contract/input.d.ts`）。设计 §3.6 伪代码按同步布尔判断是成立的。
- `InputState` 确有 `draft / attachmentIds / draftRev / phase / occurrences`；`phase` 为 `plain | adjudicating | claimed | submitting | sending`。
- `conversation.input.activity` 为 `single`、`scope: session`（`contract/slots.d.ts`）；`SessionStandardProps` 含 `useInput`、`inputActions`；owner props 为 `locked`、`onActiveChange`。槽声明里 `activity` 的 owner 为 `InputActivityOwnerProps`，标准会话 props 可用。
- slot priority：低值渲染，同 key/同 priority 抛错、不同 priority 可影子覆盖（`dsh-client-ui-slots/src/client/index.ts:815-851, 1203-1205, 1276-1283`）。
- 官方 `VoiceInput` 在录制开始固定 `captureInsertion()` 的 span 与 `catalog.selection`；失败恢复只提供登录或 `use-local`（仅 `service-unavailable`/`quota-exceeded` 且有本地 provider）；成功只 `insertText`，不 `submit`——与设计描述一致（`VoiceInput.tsx` `finish`）。
- 官方测试钩子：`data-voice-activity={phase}`、`aria-label`（如 `retryRecording`）；本插件计划加 `data-voice-enhance`。
- `SpeechSnapshot` 只有 `providers` 与 `selection`（`mode/providerId/language`），**不含** `autoOrder`（`dsh-experimental-speech-to-text/src/types.ts:72-103`）——所以 §3.10.3 的客户端回退目标只能是启发式，这一点设计已诚实标注为未决 11。
- 失败分类 `SpeechFailureCode` 共 8 类（含 `invalid-audio`），与设计一致。

## 2. 阻塞项（必须修改 / 补充后才可进入开发）

> 编号仅代表本轮审核；非阻塞建议见 §4。

### B1. 自动发送的“最新状态”读法与竞态未定义

**现状**：§3.6 用 `fresh`（“提交前从 `useInput` ref 读到的最新状态”）判断 `phase==='plain'`、无附件、无引用。§2.4 只说明 `insertText` 内部 `publish()` 同步 `state.set`，但插件侧 ref 通常要等 React 渲染才更新；在“转写完成 → 插入 → 提交”这段同步代码里，ref 可能仍是旧快照。若附件在转写期间加入而 `draftRev` 不变，`insertText` 返回 true，旧 ref 又看不出附件，就会**带附件自动发送**。

**必须补充**：
1. 写明“最新状态”的同步读取机制：例如在组件外用输入状态订阅回调，在回调里同步更新 ref（不依赖 render）；或说明实测 `useInput` 的 ref 在 `publish()` 后同步可读的依据。若两者都做不到，应把条件收紧为可证明安全的集合（例如仅当 `phase` 与 `locked` 由槽 props 保证、附件/引用用插入前快照 + 订阅标志双保险），并明确不会误发。
2. 确认 `addAttachments` / 引用 chip 插入是否递增 `draftRev`；不能只依赖 `insertText` 返回 true 来证明“无附件/无引用”。
3. 验收 5 增加 4 个确定性竞态用例，期望均为“不自动发送、文本留在草稿或进入冲突提示”：
   - 转写进行中新增附件，识别在附件加入后完成；
   - 转写进行中插入引用 chip（`occurrences` 非空）；
   - 转写进行中用户按 Enter / 点发送（草稿进入 `sending`）；
   - 识别完成瞬间用户连按 Enter / 再次点发送。
4. 明确 `submit()` 为 no-op 时的可观察结果：草稿保留、会话无新消息、只调用一次；写入验收 5。

### B2. `busyEnter` 语义缺期望行为，验收 5 无忙时场景

**现状**：§3.6 承认自动发送固定走 `submit('queue')`，无法读取 InputBar 的 busyEnter 偏好；未决 6 把决定留给 lead/用户。验收 5 只覆盖空闲时发送。

**必须补充**：
- 开发前拍板二选一并写进验收：**(a) 接受排队语义**——设置文案明确“生成中自动发送会排队”，测试“生成中识别成功 → 只入队一次、不抢占/不 steer、不重复发送”；或 **(b) 仅在空闲时自动发送**——`phase`/生成状态不满足时只插入草稿；或 **(c) 等官方带 mode 的 API**（本轮不交付）。
- 无论哪种，都要有“一次录音最多提交一次”的可观察断言：会话消息数 +1、内容与识别文本一致、草稿清空（或按定义的保留行为）；双击重试、成功后连按 Enter、快速点发送均不产生第二条。
- 明确“队列”和“steer”在本项目文案里的叫法，避免测试按错误预期验收。

### B3. 空白识别文本会绕过空结果判定

**现状**：§3.5/§3.6 只判断 `text === ''`。云 ASR 返回 `" "`、`"\n"`、全角空格或零宽字符时：`insertText` 返回 true，草稿变成空白但非空；`text.trimStart()` 不以 `/` 开头；`submit()` 又因 `draft.trim()===''` no-op。结果是“插入成功但没发送”，并可能把 `submitted` 置位，行为与“空结果不插入不提交”矛盾。

**必须补充**：
- 空结果判定改为 `text.trim() === ''`（并说明是否处理全角空格/U+200B 等零宽字符）。
- 验收 8 增加“仅空白文本”：不插入、不提交、保留音频、可重试/重录，文案为“未识别到语音”。

### B4. 10 分钟保留期不可测

**现状**：`RETAIN_TTL_MS` 固定 10 分钟、不写配置（§3.5、§3.8）。单测可用 fake timers，但 E2E 无法等 10 分钟；验收 12 要求“`RETAIN_TTL_MS` 后自动清除”。

**必须补充**：
- 把 TTL 做成可注入（导出常量 + 允许测试覆盖的注入点/测试构建开关，**不是**用户设置），或至少让定时器经由可替换模块。
- 验收 12 写清过期后的可观察结果：重试/“插入”入口消失、点击麦克风发起的是新录音而非旧音频、无任何旧 audio 请求、提示“录音已过期，请重新录音”。
- 测试计划：单测 fake timers 覆盖 9:59 / 10:00 / 多次重试后重新计时；E2E 用测试覆盖值（如 3s）跑一条，并在报告里注明是测试值。

### B5. dev 测试隔离、清理与“禁用/卸载”生效时机未定义

**现状**：§5.1 只说“先确认 dev 无人使用、独立端口、先启用官方语音、再装本插件”。但 dev 是共享 profile 且有其他 bundle；测试还要写入 Host 持久化的 provider 选择、装 mock provider、改包列表，并要验证“停用/卸载后官方麦克风恢复”。目前**没有**：备份/恢复步骤、provider 选择复位、mock 清理、测试会话清理、测试顺序，以及“恢复”是即时还是要刷新页面。

**必须补充**（写进 §5.1 即可）：
1. **优先**：向 lead 申请一个专用测试 profile（例如 `voice-test`，最小 bundles：base + web-app + 官方 voice bundle + 本插件 + 测试 mock）；若只能用共享 dev，按下面窗口执行。
2. 共享 dev 窗口清单：备份 `dev/package.json`、`dev/cordis.patch.yml`、记录 bundle 列表；明确“只加/删本插件与官方 voice bundle、不动他人 bundle”；安装 mock provider 必须放 `tests/fixtures` 且**绝不进 web**；测试前把 provider 选择记为 `auto` 并记录原值，测试后复位 `auto`/原值；清理测试会话、关闭 3091 实例、确认 3080 未重启、`package.json`/`cordis.patch.yml` 与备份一致（允许仅保留本插件前先做基线记录）。
3. **测试顺序**：官方语音基线（无本插件）→ 启用本插件 → 功能/失败/自动发送 → 停用 → 重新启用 → 卸载 → 确认官方恢复；每步记录 DOM 只出现一个麦克风、官方设置页可开。
4. 定义“停用/卸载”的生效时机：插件管理页停用后**不刷新**即可恢复，还是必须刷新？两种都要写入验收并通过对应测试；若平台本身要求刷新，验收 1 改为“停用并刷新后官方恢复”，并说明不承诺即时。
5. 明确 dev 与 web 同用 `~/.dsh`：可能共享会话/凭据/缓存；测试会话要可识别（如固定标题前缀）并在报告列明清理情况。
6. web 上线验收另写一段：3080 被当前会话占用 → 由 lead 定维护窗口、备份、重启、冒烟（官方语音仍可用、只有一个麦克风、失败重试、自动发送开/关）、回滚演练；**在 dev 先用同一构建演练一次上线/回滚**。本轮不执行。

### B6. “不重新开麦 / 音频清理 / 不泄漏”缺少可量化判据与观测手段

**现状**：验收 2/3/6/12 只能从 UI 观察“有没有重试按钮、有没有请求”；但用户要求的“重试不重新开麦”和“取消/切换/卸载/过期后无残留、不泄漏音频”目前**无法证伪**：不看 `getUserMedia` 次数、不看音轨状态、看不到内存中是否还留着 WAV。

**必须补充**：
1. 验收 2 加：首次录音后重试（含连续失败 4 次）期间 `navigator.mediaDevices.getUserMedia` 调用次数不再增加；重试用同一 WAV（哈希/base64 相等）、相同 `providerId/language`；点击“重新录音”才 +1。
2. 验收 3/6 加：录音停止后所有音轨 `readyState === 'ended'`；取消/切会话/卸载/过期后不再发出 `transcribe` 请求，迟到的 mock 结果不触发 `insertText`/`submit`。
3. 给测试提供**只读探针**（仅测试构建/开发开关，不暴露 base64/文本）：如 `window.__voiceEnhanceTest` 返回 `{ hasAudio: boolean, audioBytes: number, attempt: number, submitted: boolean }`，或允许注入 Recording 包装层；用来断言成功/冲突/取消/切换/卸载/过期后 `hasAudio=false`、`audioBytes=0`。
4. “音频不落盘/不进日志”的检查清单：浏览器 localStorage/IndexedDB（按 origin 查，允许 `dsh-voice-enhance.settings.v1` 仅含设置）、Playwright 网络帧（音频只该走 `speech` Remote 的 WS 帧）、浏览器 console、Host 日志、测试 mock 落盘记录（只存哈希/长度，不存音频）。不要断言“网络上没有 base64”（Remote 本就承载它）。
5. 监听 `getUserMedia`/`MediaStreamTrack` 的测试桩放在 Playwright init script 中，断言权限只申请一次、录音中轨道数。E2E 用独立 Playwright + `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<16k mono WAV>`；固定 `http://localhost:3091`（`localhost` 与 `127.0.0.1` 是不同 origin，localStorage 断言要统一）。

### B7. 官方回退目标与 `autoOrder` 冲突，未拍板

**现状**：验收 10 写死“目标为可录制的官方 provider（`deepseek-asr` 优先，否则 `sensevoice-local`）”。客户端拿不到 `autoOrder`（已核对 `SpeechSnapshot` 只有 providers/selection）；若用户把自动顺序改成 SenseVoice 优先，或显式选了 SenseVoice，按钮仍可能把音频发给 DeepSeek。未决 11 已承认，但验收 10 又以此为准，测试无法判断“正确”的标准。

**必须补充**（开发前给结论）：
- 三选一：**(a)** 保持启发式，但按钮必须显示**目标 provider 名称**，并明确文案“用 DeepSeek 识别重试”；**(b)** 若当前选择是显式官方 provider，优先用它；选择为 `auto` 时才用启发式；**(c)** 让用户从可录制官方 provider 中点选（菜单）。推荐 (b) 或 (c)，至少 (a) 的标签要写进设计。
- 验收 10 增加矩阵（用 mock 提供方，无需真实账号）：
  - 选 `auto`，DeepSeek 可录制 → 目标是 DeepSeek；
  - 选 `auto`，仅 SenseVoice 可录制 → 目标是 SenseVoice；
  - 显式选 SenseVoice（DeepSeek 也可录制）→ 目标符合拍板结果；
  - 两个官方 provider 都不可录制 → 按钮隐藏，有设置入口；
  - 录制 provider 本身是官方 provider → 不出现该按钮；
  - 点击后请求携带同一 WAV/同一 span，只调用一次，不静默回退。

### B8. 新 provider 的“无 key”UI 契约未定，验收 10 已要求

**现状**：§3.10.1 说缺少 key 时 `preparation` 用 `failed` 还是“始终 ready、录制后报 `api-key-invalid`”，留到联调（未决 5）。这直接决定：官方语音设置页里该 provider 是否可选、点击麦克风会不会进入录音、验收 10 的“无 key 返回对应分类错误”断言什么。

**必须补充**（仅当交付 Qwen provider 时）：
- 二选一写明并给文案：**(a)** `preparation.failed` + 说明“需配置 `DASHSCOPE_API_KEY`”，此时 `canRecord=false`，点麦克风引导设置，**不发起录音/请求**；或 **(b)** ready，录制后请求返回 `api-key-invalid`，保留音频、可重试、可回退。不能让官方 UI 误显示成“登录 DeepSeek”。
- 测试：无 key、错 key、429、超时、取消（abort 后无迟到插入/提交）、key 不出现在前端 bundle/日志/错误详情；未配置 key 时该 provider 绝不被默认选中；DeepSeek/SenseVoice 的默认与 `autoOrder` 配置未被改动（检查 profile 配置与 `catalog.selection`）。
- 真实 Qwen 识别与 A/B 需要 key 和样例；没有就按设计 §5.4 标“未验证”，不得用 mock 结果冒充识别质量验收。

## 3. 对 §5 测试计划的补充（可直接落成测试清单）

### 3.1 单元/组件（vitest + jsdom，无需浏览器/麦克风）

- Mock `Recording`（固定 WAV、记录 `start/stop/dispose`）、mock `transcribe`（按序返回失败/空/空白/文本/延迟/abort）、mock `inputActions`（记录调用序列与参数）、mock `useInput`、mock `ctx.slots.register`（断言 `priority:-1`、name、locale）。
- 断言：同一 WAV 的 base64 哈希跨重试相等；`insertText` 失败时 `submit` 调用 0 次；`submit` 总调用 ≤1；取消后不再有 `insertText/submit`；成功/冲突/取消/切会话/TTL 后 `hasAudio=false`；`span` 始终是录制开始时的那个；providerId/language 固定；并发 `attemptSeq` 只接受最后一次；`onActiveChange` 只在非 idle 为 true、卸载时为 false。
- 自动发送 guard 的真值表（全部组合）：autoSend 开/关 × emptyAtStart × 草稿被改 × 附件/引用出现 × locked × phase × 斜杠 × 空白文本 × submitted，期望“提交 1 次”或“0 次”；其中至少要覆盖 B1 的 4 个竞态（可用可控的 `useInput` 快照桩模拟旧值）。
- 设置：默认 `autoSend=false`；损坏 JSON 回默认；`localStorage` 抛错时仍可用；刷新后保持；读出的是否为布尔。

### 3.2 dev E2E（独立 Playwright + fake media）

- mock Host provider（`tests/fixtures`，绝不进 web）：`providerId=mock-asr`，`languages:['auto']`，`location:'cloud'`，由环境变量/文件控制第 N 次失败及失败码、延迟、返回文本（含空/空白）、记录收到的 WAV 哈希与长度。走真实 `speech` Remote。
- 回退测试另用测试覆盖层：在测试 profile 禁用官方 DeepSeek/SenseVoice 行，用 mock 以 `deepseek-asr`、`sensevoice-local` 两个 id 注册（或保留官方 SenseVoice 若已有模型），以在无真实账号/无 230MB 模型下载时验证按钮、目标、同一 WAV；这是测试夹具，不是产品设计。
- 把 `maxAudioBytes`/`maxDurationSeconds` 在测试 profile 调小（如 100KB/5s）以覆盖超限与自动停止；用 16k mono WAV 夹具。
- 必跑用例（与 §4 对应）：
  1. 基线：官方语音不装本插件时唯一麦克风、失败后重说、成功不自动发送；
  2. 装插件后：DOM 只有本插件麦克风（`data-voice-enhance` 唯一，官方 `data-voice-activity` 不出现），官方设置/准备页照常打开，priority 生效；
  3. 失败（rate-limited/timeout/service-error/invalid-audio 各一条）→ 保留音频 → 重试 4 次（第 4 次成功）→ 第 4 次请求哈希相同、`getUserMedia` 次数不变、无自动重试；
  4. 自动发送：开/关、空草稿、非空、附件、引用、斜杠、空白文本、用户编辑、用户先发送、双击/连按 Enter/快速点发送、生成中发送（B2 拍板后的期望）；
  5. 取消：转写中 X、切会话、blur/页面隐藏、卸载插件；断言 abort、无迟到插入/提交、音轨 ended、无残留音频（探针）；
  6. 过期：用测试 TTL 验证过期后无重试入口、无旧请求；
  7. 回退：B7 的矩阵；云端 mock provider 失败 → “改用官方识别重试”（标签含目标名）→ 同一 WAV、同一 span；
  8. 冲突：转写中编辑草稿 → “插入”用新 `captureInsertion()`，点后成功插入、不自动发送；
  9. 停用/卸载/重启用：按 B5 定义的生效时机验证官方麦克风恢复、本插件无请求/日志；
  10. 设置：详情页开关、刷新持久化、默认关闭；
  11. 空结果：`''` 与仅空白。
- 真实冒烟（有凭据/模型时）：官方 DeepSeek 1–2 句、SenseVoice 2–3 句（先确认模型已准备），Qwen 混说 5–10 句 + 错 key/取消；没有就标“未验证”。真实 ASR 只做冒烟，不做确定性断言；不重复自动请求，避免按量计费。
- 报告：`docs/TEST-REPORT.md` 记录 DSH 版本、Chromium/Playwright 版本、测试 profile/端口、mock 配置、每条用例通过/未验证/失败、清理结果；不写真实 key/音频。

### 3.3 兼容与升级

验收 14 在 rc.4 上只能验证“当前版本通过 + 记录了需手工回归的耦合点”（Remote 方法、`activity` 槽 priority、`insertText/submit`、`useInput` 字段、bundle id、`openBundle`）。`engines.dsh` 建议写已测范围；没有第二个版本环境时，报告里标“未验证跨版本”，不要写成兼容承诺。

## 4. 非阻塞建议

1. **测试钩子**：给每个可点控件（重试识别/重新录音/丢弃/插入/自动发送开关）加稳定的 `data-testid` 或 `data-voice-enhance-action="retry|rerecord|discard|insert"`、行上 `data-voice-enhance-phase`；不要依赖中文/英文文案或 SVG 结构做断言。
2. **mock 设计**：在 `transcribe` 里 `await` 一个可取消的延迟（尊重 `AbortSignal`）以覆盖“取消后迟到结果”；记录请求序号、WAV 的 SHA-256、`audioBase64` 长度与 providerId/language；不要记录 base64 本身。把“切换 provider 后新录音才变、旧音频重试仍用旧 provider”也做成断言。
3. **计时与时长**：录制 120s 自动停止用测试配置降低上限，不真等 120s；边界测“正好等于 maxDurationSeconds/maxAudioBytes”与“超 1 字节”。
4. **恢复语义**：官方在失败时对 `service-unavailable` 会提供“用本地识别”（`localProvider`）；本插件“改用官方识别重试”与它的差别（是否仅云 provider、是否保留同段音频）建议在验收里写清，避免测试与官方行为混淆。
5. **隐私**：错误详情不得含 key、base64、音频长度以外的音频内容；`api-key-invalid` 文案不要回显 key。探针不要暴露文本/音频，生产构建应移除。
6. **数据库/会话**：测试会话用固定前缀便于清理；不测试用户已有会话；不触碰 3080 的运行中实例。
7. **对设计 §2.4 的一处提醒**：`insertText` 的 `span` 校验只防草稿被改，不防附件/引用/phase；附件与引用必须另有同步判据（见 B1）。另外 `submit()` 的 `queue` 语义与 UI “发送”按钮在生成中的行为是否完全一致，建议用一条 E2E 实证并记录（未决 6 的证据）。
8. **回滚验证**：上线回滚只需停用/卸载本插件；但应验证“停用后没有残留的 `speech` Remote 重复挂载/重复麦克风”——本插件不挂 Remote，理论上不会；测试仍断言停用后官方设置页保存的 provider/语言未变。

## 5. 对 A 的修改清单（按优先级）

| 编号 | 改哪里 | 改什么 |
|---|---|---|
| B1 | DESIGN §3.6、§4.5 | 定义 `fresh` 同步读法；补 4 个竞态验收 |
| B2 | DESIGN §3.6、§4.5、§8.6 | 拍板 busyEnter 行为并写验收 |
| B3 | DESIGN §3.5/§3.6、§4.8 | 空白文本按空结果处理并测试 |
| B4 | DESIGN §3.5、§4.12、§5.2 | TTL 可注入 + 过期判据/测试 |
| B5 | DESIGN §5.1、§4.1、§6.1 | dev 备份/清理/复位步骤；禁用生效时机；web 维护窗口与回滚演练 |
| B6 | DESIGN §4.2/3/6/12、§5.2 | 可量化判据 + 只读测试探针 + 假麦克风 E2E 参数 |
| B7 | DESIGN §3.10.3、§4.10、§8.11 | 回退目标拍板、标签/矩阵、mock 夹具 |
| B8 | DESIGN §3.10.1、§4.10、§8.5 | 无 key 的 preparation 契约与断言 |

修完 B1–B8 后，C 复审（预计只需看 B2/B5/B7/B8 的拍板与 B1/B6 的判据落地）即可放行开发。设计 0/其他部分不需要重写。

## 6. 审核边界声明

- 本轮没有启动/重启任何 DSH 实例，没有安装依赖或插件，没有运行单测/E2E，没有改 `dev`/`web` profile、没有改官方包、没有改 `DESIGN.md`；只做了只读检查（文件、端口/进程、`dsh --version/--help`、`npm view`）并新增本文件。
- 真实 DeepSeek ASR、SenseVoice 模型准备状态、Qwen key、Playwright 假麦克风链路均未在本轮验证；这些要在 A 开发后的测试阶段确认。

---

审核人：C（voice-upgrade-c）  
关联：tree=tree-4b002655d468f392；tasks=voice-review；上游设计 `docs/DESIGN.md`

---

## 7. 第 2 轮复审（2026-12-26 晚，针对修订版 DESIGN.md）

- 复审对象：A 按 B/C 意见修订后的 `DESIGN.md`（含 §9 逐项回应；本文行号均指修订版）
- 复审范围：§3.2/3.3/3.5/3.6/3.7/3.10.1/3.10.3、§4、§5、§8、§9；只读，未运行测试、未安装、未改 profile/设计文档
- **结论：通过**（设计/测试可行性）。本轮第 1 轮的 8 项阻塞已全部有落点：**B1/B3/B4/B5/B6 已关闭**；**B2/B7/B8 已从“设计缺口”收敛为显式待拍板门**（A 无法自行决定，不构成对设计本身的否决）。门禁与残余注意点见 §7.3–§7.4。
- 本轮口径：ASR 供应商选择不在本轮阻塞；因此 **B7/B8 仅在本期交付云 provider 时适用**。若本期只交付主插件（重试 + 自动发送 + 设置），验收项 10 标“未交付/不适用”，B7/B8 不阻塞主插件。

### 7.1 B1–B8 逐项确认

| 项 | 状态 | 修订落点与核对 | 仍待执行/注意 |
|---|---|---|---|
| B1 最新状态读法 + 4 竞态 | **已关闭** | §3.6.2 改为“插入后 post-render `useLayoutEffect`”，以提交渲染的 `useInput` 快照为闸门，`locked/sessionId/settings` 用 ref；§4.5、§5.2 列了 4 竞态与附件/引用/锁定/会话/autoSend 关闭/`submit` no-op 断言。核对官方：`InputBar.tsx:58` 确用 `useInput(s => s)`；`addAttachments` 会 `publish()`（`façade.ts:387-391`），提交渲染的快照能看见附件；`addAttachments` 不改 `draftRev`、引用/quote 改 `draftRev` 与设计描述一致 | 见 §7.3-1、§7.3-2 的实现注意；正例必须包含“真实页面能匹配 `expectedDraft`” |
| B2 busyEnter/queue | **待拍板门（设计已收敛）** | §3.6.1 给出 (a) 排队（建议）/ (b) 仅空闲 / (c) 等官方 API，各自的验收与成本写清；§4.5 明确“未拍板前不把任何忙时行为当既定通过条件”；§8.2-1 要求开发前选定 | **开发自动发送验收前必须由 lead/用户拍板**。建议 (a)：与 `submit('queue')` 固定语义一致、测试可断言。这是本轮唯一影响主插件验收定稿的拍板项 |
| B3 空白/零宽 | **已关闭** | §3.5 定义 `isBlankText = visibleText(text).trim() === ''`，`INVISIBLE` 覆盖零宽/bidi/BOM；空/仅空白不插入不提交、保留音频；斜杠检查用 `visibleText(text).trimStart()`；§4.8 列 `''`、空格、换行、tab、NBSP、全角空格、零宽及组合 | 零宽字符边界（如 U+180E）未列入，属可选补充，不阻塞 |
| B4 TTL 不可测 | **已关闭** | §3.5/§3.8：生产固定 10 分钟；测试构建 `__VOICE_ENHANCE_TEST__` + `window.__voiceEnhanceTest.ttlMs`；计时语义（进入 feedback 起算、重试/失败重新计时、in-flight 不过期、`elapsed >= ttl`、visibilitychange 复核）、过期 UI 与“无旧请求”齐全；§4.12、§5.2 有 fake timers 9:59/10:00 与 E2E 3s 用例 | 生产构建“无探针、不读全局”需在测试中 `grep` 构建产物确认（§4.12 已列） |
| B5 隔离/清理/生效时机 | **已关闭** | §5.1 优先专用 `voice-test`（待 lead 批准），否则共享 dev 的备份、只加必需项、不动他人 bundle、mock 绝不进 web、provider 选择复位、测试会话前缀与清理、server 端口、DB/模型复用、测试顺序、停用/卸载生效时机；§6.1 维护窗口与演练、§6.2 回滚 | `voice-test` 需 lead 批准；未批准则按共享 dev 清单执行。`voice-test` 若要从 UI 停用/启用插件，需确认插件管理页可用（否则用 CLI），测试第一步记录 |
| B6 可量化“不开麦/无残留” | **已关闭** | §3.7 只读探针 `{phase, hasAudio, audioBytes, attempt, pendingAutoSend, submitted, retainedForMs}`；§4.2/3/6/12 写 `getUserMedia` 计数、音轨 `readyState`、WAV SHA-256、取消/切换/卸载/过期后无请求且迟到不插入；§5.2 假麦克风参数与 `addInitScript`；明确不承诺物理擦除、不断言“网络无 base64” | 探针/包装只存在测试构建；E2E 需固定 Playwright 版本并加入 workspace 测试依赖 |
| B7 回退目标与 autoOrder | **待拍板门（设计已收敛）** | §3.10.3 列 (a) 固定启发式 / (b) 显式优先 + auto 启发式（推荐）/ (c) 用户选；按钮必须显示真实目标 provider 名；§4.10 给出矩阵（auto+DeepSeek、auto+仅 SenseVoice、显式 SenseVoice、都不可用、录制本身是官方、不点击无官方请求）；已确认 `SpeechSnapshot` 无 `autoOrder` | 若交付云 provider，拍板后写入验收；建议 (b)。“显式官方选择优先”读的是当前 `catalog.selection`，若用户在 feedback 期间切换 provider，按钮目标会随选择变化——按钮显示真实目标名即可，MVP 可接受（可选：固定在录制开始的选择，需说明） |
| B8 新 provider 无 key 契约 | **待拍板门（设计已收敛）** | §3.10.3 列 (a) `preparation.failed` + 明示 message（推荐）/ (b) 始终 ready + 录后 `api-key-invalid`；都不得映射成“登录 DeepSeek”；§4.10 按拍板结果断言 `canRecord`、是否录音/请求、错误分类、不泄露 key、不默认选中、不改 `autoOrder`；§5.3 外部条件不满足标“未验证” | 若交付云 provider，拍板并确认官方 UI 能展示 `failed` 的 message（(a) 的前提）；本轮主插件不受影响 |

### 7.2 修订引入的新问题核查

已专门核对以下新机制，未发现导致“不通过”的新问题；前 4 条建议在实现/测试中落实：

1. **`insertAsyncText` 会先剥离引用占位符**：`runtime.ts:47` 定义 `REFERENCE_PLACEHOLDER_RE = /[\uE100-\uE11D\uFFFC]/gu`，`insertText` 实际插入的是剥离后的文本（`runtime.ts` `insertAsyncText`）。`composeExpected` 必须应用同一剥离规则；否则含这些字符的识别文本会因 `draft !== expectedDraft` 静默不发送（安全但正例缺失）。正常 ASR 文本不受影响，**非阻塞**；建议单测补一条识别文本含 `U+FFFC` 的用例，并决定“按剥离后文本算 expected”还是“明确不自动发送”。
2. **`submitted`/`token` 必须是跨渲染的 ref**：§3.6.2 伪代码里的 `submitted`、`token` 若写成组件函数内普通变量会在重渲染后复位。建议显式写 `submittedRef`/`tokenRef`，并加 React StrictMode 下的 effect 重入单测（确认只 `submit` 一次）——不是设计错误，是实现防呆。
3. **`expectedDraft` 正例覆盖**：验收 5 的正例“草稿本来为空”应明确包含“仅空白草稿（光标在开头/中间/末尾）”和“识别文本含换行、前后空格、`@`、Markdown”两族；若官方编辑器有规范化导致失配，按 §3.6.2 调整 `composeExpected`，**不得放宽为“非空就发”**。这是自动发送最可能“安全但漏发”的点，测试不能只测最简单空草稿。
4. **跨标签页关闭 `autoSend` 不可见**：`settingsRef` 只在渲染时更新，没有 `storage` 事件监听；另一标签页关闭开关时，正在转写的标签页可能仍自动发送。MVP 可接受，但建议在 README/验收里写明“设置按页面加载/渲染时读取，跨标签页修改不保证即时生效”，或补一个 `storage` 监听（非阻塞）。
5. **理论残余窗口（如实记录，不建议为它加复杂度）**：`useLayoutEffect` 运行前，若同一 commit 中更早执行的其他组件 layout effect 同步调用 `addAttachments`（触发 `publish` 但不触发本次渲染），提交快照可能看不到该附件，而随后 `submit()` 读取当前 `attachmentIds` 会带上它。该窗口不来自用户事件（浏览器事件不可能插在 commit 与 layout effect 之间），只可能来自同插件/别的插件在 layout 阶段的同步写入，MVP 可视为已知边界；若要彻底封闭，需要官方提供同步读 `InputState` 的接口。**非阻塞**，不要求测试构造。
6. **已核对无回归的点**：模块级 `inject = ['remote','slots','locale']` 与官方 `mount.ts` 一致；`ctx.slots.inject` 包裹 `register` 的写法与官方一致；`submit()` 读当前 projection/`attachmentIds`（`facade.ts:460-502`），`publish()` 同步更新 store，post-render 快照方案在源码路径上成立；`insertText` 返回 boolean 同步、`submit` 为 void 的结论未变。

### 7.3 复审后的门禁（均不是本轮设计否决项）

| 门禁 | 何时需要 | 责任 |
|---|---|---|
| G1 B2 忙时语义拍板（建议 (a) 排队） | 自动发送忙时验收定稿前；建议开发前 | lead/用户 |
| G2 B7 回退目标（建议 (b)）、B8 无 key 契约（建议 (a)）拍板 | **仅当本期交付云 provider**；拍板后写入验收 10 | lead/用户 |
| G3 `voice-test` 专用 profile（或共享 dev 窗口）批准 | 测试阶段开始前 | lead |
| G4 `expectedDraft` 与真实编辑器插入一致性的首步实测 | A 开发进入自动发送前；若失配按 §3.6.2 调整，不放宽 | A/C |
| G5 web 3080 维护窗口 + 上线/回滚演练 | 主插件上线前 | lead |

**通过不代表豁免 G1–G5。** 若 lead 要求“所有验收项在进入开发前必须完全写死”，则当前唯一影响主插件验收的未决项是 **B2**（以及交付云 provider 时的 B7/B8）；这些是产品拍板，不是需要 A 继续修改的设计缺陷。

### 7.4 本轮复审边界

- 仅做只读核对（修订版 `DESIGN.md`、官方 `facade.ts`/`runtime.ts`/`InputBar.tsx`/`mount.ts` 等源码片段、B 审核文档）；未启动任何 DSH 实例、未跑测试、未安装、未改 `dev`/`web` profile 或官方包。
- 提交边界在真实 React 渲染器中的时序、`expectedDraft` 对真实编辑器的匹配、假麦克风 Playwright 链路，仍属 §8.3 的 dev 实测项，本轮未验证；通过是“设计与测试计划可行”，不是“功能已通过测试”。
