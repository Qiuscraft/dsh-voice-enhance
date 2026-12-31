# 语音输入增强（dsh-voice-enhance）调研与设计

- 修订 8（2026-12-27 用户新指示，**覆盖修订 4/5/7 的自动发送语义**）：取消后台自动发送设置与 `autoSendGate`/`submitAutoSend` 路径；点击“停止并识别”只把识别文本插入草稿。录音期间点亮输入框官方发送按钮，点击它表示“停止录音 → 识别 → 识别完成后自动发送”（先插入草稿，再触发官方发送按钮）；录音中点击停止并识别、或识别后再点发送，都不自动发送。失败行的“重试识别”、回退重试与插入按钮改为 DSH 小号按钮样式（28px 高、圆角、描边/ghost、重试图标），与官方输入框一致。历史 `localStorage['dsh-voice-enhance.settings.v1']` 被忽略；下文凡涉及旧“自动发送”的设计/测试段落均仅作历史记录。
- 修订 9（跨页面继续）：点击停止并识别或录音中的发送按钮后，立即通过 `sessions.retain(sessionId, { source:'voiceEnhance', facets:{conversation:true} })` 保留会话；组件卸载/会话切换时识别作业不再 abort，改为 detach 后在后台通过保留会话的 `conversation.input.for(actx)` 完成草稿插入与提交（自动发送走 `input.submit(mode,'click')`，保留到提交状态落定后释放）。仍在录音阶段（未点击停止）切换页面/窗口仍取消录音。仅浏览器标签页隐藏不影响已开始的识别/发送。
- 修订 10（发送意图自动重试）：仅 `autoSendAfter`（录音中点击发送按钮）启用自动重试：同一 `audioBase64`、同一 provider、最多额外 2 次（退避 500ms/1500ms）；可重试失败为服务类/超时/通用错误（含 Qwen service 文案）与空结果；凭证、额度、无效音频、词表拒绝不重试；停止并识别不自动重试。自动重试期间 phase 保持 transcribing、保留会话；用尽后仍按失败行/后台通知逻辑处理。
- 修订 11（用户简化策略，**覆盖修订 10 的错误分类与次数**）：发送意图下不再区分错误类型，任何识别失败或空结果都无脑自动重试最多 5 次（同一 `audioBase64`、同一 provider，每次约 800ms 后重试）；停止并识别仍不自动重试。自动重试期间保留会话并保持在后台继续；用尽 5 次后按失败行/后台通知处理。云识别每次自动重试都会产生新的服务调用与可能的计费。
- 修订 12（用户补充，**覆盖修订 11 的流程范围**）：不再仅限发送意图；“停止并识别”和“录音中发送”两种流程都统一无脑自动重试最多 5 次（同一音频、同一 provider、约 800ms 间隔），不区分错误类型与空结果。成功后停止并识别仍只插入草稿，发送意图仍自动提交；用尽后停止并识别显示失败操作行，发送意图按后台通知处理。
- 修订 13（不写死提供商，`base_url` 切换端点）：`model`、`baseUrl`、`apiStyle`、`apiKeyEnv` 改为 volatile 并在设置卡“接口与提供商”可编辑，保存立即生效、不重启 provider；`providerId`/超时/大小限制仍为普通 profile 配置。`baseUrl` 支持 DashScope 同步接口（loopback/`aliyuncs.com`）、OpenAI 兼容 Chat Completions（`/compatible-mode/` 或其他公网基址，`/chat/completions`）和 OpenAI 兼容 Audio Transcriptions（显式协议或完整 endpoint，multipart）；完整 endpoint 路径按原样使用。`apiKeyEnv` 变化时 readiness 在下次 snapshot 自动重新检查；计费/错误文案改为不绑定阿里云百炼的通用服务商文案。
- 修订 14（自动更新上下文词表）：新增 `src/auto-update.js` 与 Host 每秒 tick 的可选后台更新器。设置卡“自动更新词表”从 `remote.models.catalog()` 选择 DSH 模型，配置每日本地时间（`24:00`=`00:00`）或固定间隔、回看天数（0=全部）、最多会话/字符/词条数、替换/合并方式和附加要求；可用 `autoUpdateRequest` token 触发一次手动更新。更新器用 `ctx.get('sessionQuery')` 读取会话并只提取 `source.kind==='user'` 的用户消息（跳过 subagent 与系统注入），用 `ctx.get('llm').stream()` 生成 JSON 词表，经 `ctx.get('settings').mutate()` 写入 `contextTerms` 与 `autoUpdateState` 状态；失败/空输出/无效 JSON 保留原词表。新增配置字段全部 volatile，缺失服务/模型/计划均安全跳过或只记错误；状态不含历史正文与词条值，仅计数/时间/模型路由/截断错误。
- 修订 15（Agent 运行中使用录音发送）：当 Agent 运行且草稿为空时，官方主按钮是“停止生成”。录音态发送目标优先找官方发送按钮，找不到时回退到停止生成按钮（多语言 label 或方形图标识别）；命中停止生成时标记 `data-voice-enhance-send-kind="stop"`、隐藏其方形图标，并由录音浮层绘制发送箭头；点击仍走 `recordingSendClick()`，只停录音、识别并按 busy 偏好排队/插话提交，不触发官方停止生成。录音结束/卸载时恢复原按钮。
- 修订 16（设置页信息架构与视觉重构）：设置卡改为两栏“标题/说明 + 控件”的 section 布局，顺序为 识别服务 → 上下文词表 → 自动更新词表 → 接口与提供商；连接字段（base_url/协议/模型/凭据名）与自动更新词表改为可折叠 disclosure，自动更新在启用时自动展开、连接设置默认折叠。统一输入框/下拉/按钮/开关/焦点环与深色主题 token，修正 `terms.liveHint` 未翻译键，增加窄屏单列响应式布局。
- 状态：设计稿 v4（已按 lead 最新通知修订 B2 忙时语义；实现见 `src/`、`lib/` 与 `docs/DEV-HANDOFF.md`）；B/C 复审由 lead 安排。
- 作者：A（voice-upgrade-a）
- 调研/核对日期：2026-12-26
- 基线：DSH 0.3.0-rc.4；web profile 已启用 `@deepseek-ai/dsh-experimental-voice-input-bundle`
- 范围：不改官方包、不 fork 官方客户端插件、不安装插件、不改 profile。本文只给结论、设计和执行细节。
- 修订 4（lead 通知，**覆盖修订 3 的 ①**）：自动发送在生成中的语义**不再固定 queue**；改为**跟随输入框默认 Enter 行为**（`ui-conversation.busyEnter` 偏好：queue 或 steer；当前 web profile 为 `steer`），手动 Ctrl+Enter 的反向模式不受影响、插件不拦截键盘。实现通过 `ctx.configForms.get('ui-conversation')` 读取偏好 + `ctx.sessions.scope/sessionOf` 读取 running/subagent + `conversation.input.for(actx).submit(mode, 'enter')` 复用输入框提交路径；`InputActions.submit()` 的固定 queue 不再用于自动发送。偏好取不到/无法判定时宁可**跳过自动发送**（文本留在草稿），不擅自退回 queue。详见 §3.6.1、§4.5、§5.2 与 `docs/DEV-HANDOFF.md`。
- 修订 5（C 共享 dev E2E 回归修复）：**斜杠开头的识别文本不得自动发送**。实现上 `handleInsert` 通过 `core.canScheduleAutoSend`、`autoSendGate` 通过 `core.isSlashPrefixed` **两处都做斜杠检查**；判定基于与 `isBlankText` 一致的可见文本归一化（去零宽/格式字符后 `trimStart`），覆盖 `/A`、空白+`/A`、NBSP/全角空格+`/A`、零宽+`/A`。此类文本仍正常插入草稿，但不进入自动发送、不清空草稿、不提交、不触发生成；手动 Enter/Ctrl+Enter 行为不变。单测与 E2E 用例见 §4.5、§5.2、`docs/DEV-HANDOFF.md`。
- 修订 6（用户新指示，**覆盖修订 3 的②与旧“下一期”范围安排；v0.2.0**）：**云 ASR 是【语音输入增强】插件的一部分**。Qwen3-ASR Flash（`qwen3-asr-flash`）已集成进主插件（单包/单插件）；独立 `dsh-voice-asr-qwen` 只作参考，不交付/不安装。新增 Host provider（显式选择；不改 `defaultProvider`/`autoOrder`；DeepSeek/SenseVoice 默认/回退不变）、`DASHSCOPE_API_KEY` DSH 凭据 ref、`contextTerms` volatile 配置与固定 `MAX_CONTEXT_CHARS=1000`、主插件设置卡的 provider 选择/计费/词表编辑、官方语音 bundle 页追加 `plugins.detail.section` 计费区块（不替换官方 `VoicePreparation`）；Qwen 失败使用阿里云百炼文案，第三方云 provider 失败时提供显式“用 {name} 识别重试”。生产路径**不含** `VOICE_CLOUD_PAID_OK` 测试闸门；实现不自动发出 Qwen 请求；自动化测试只用 loopback mock/stub fetch；用户亲自用已存在的 `DASHSCOPE_API_KEY` DSH 凭据测试。详见 `docs/CLOUD-ASR.md`；下文旧 §3.10、B7/B8 与“本期 out of scope”文字仅作为 v0.1.0 历史参考。另：当前 web profile 的 `busyEnter` 实测为 `queue`（旧修订 4 中“当前 web 为 steer”已过时；本插件仍实时读取该值，不写死）。
- 修订 3（lead 拍板）：① ~~C-B2 自动发送忙时语义 = (a) 排队~~（已被修订 4 覆盖）；② **本期交付范围 = 主插件 only**（同段音频重试 + 识别后自动发送）；**云 ASR provider 顺延下一期**（等用户对 DeepSeek 官方/SenseVoice 质量的结论与是否换模型的决定），因此 **B7 回退目标、B8 无 key 契约本期不适用，标为 out of scope**；③ dev 测试使用**共享 dev profile**，不新建 `voice-test`，按 C 的备份/窗口/复位/清理清单执行，窗口由 lead 协调。
- 修订 2：按 C 测试审核（`docs/REVIEW-TEST.md`）与 B 开发审核（`docs/REVIEW-DEV.md`）：解决 B 审核的 B1–B4 与 C 审核的 B1/B3/B4/B6（槽注册用 `slots.inject`、客户端零 Harness Client 运行时 import、提交边界 post-render 复查、`locked/sessionId` 用 ref、Host provider `inject`、空白归一化、TTL 可注入/过期判据、只读探针与 getUserMedia/音轨证据）；工作量按 B 重估；ASR 推荐按社区小样本改为讯飞 V2.0 / 腾讯混元 3.0 优先、Qwen3-Flash 仅候选、均不设默认。逐项回应见 §9。

## 0. 先给答案

1. **社区没有找到同时满足“同一段音频重试识别 + 识别成功后自动发送”的现成方案。** 自动发送有多个（`dsh-plugin-voice-autosend`、`dsh-voice-mode`、`dsh-talk`、`NewDaNew/dsh-voice-input` 等），但都没有同段音频重试；`dsh-voice-scribe` 有多 provider 回退，但失败后是重新录音；`dsh-plugin-voice-prompt-enhancer` 是在官方控件上做增量增强，但不含自动发送/同音频重试。已有自动发送方案基本都自建录音/识别，或 fork/停用官方 UI（证据见 §1）。
2. **推荐自研“增量插件” `dsh-voice-enhance`，不 fork。** 官方语音输入 bundle 与客户端插件保持启用：官方客户端插件继续挂载 `speech` Remote、提供 Provider/语言/模型准备设置页；本插件只用自己的组件**影子占位**（以更低 `priority` 注册同一个单占位槽 `conversation.input.activity`）接管麦克风按钮和工具条。于是页面只有一个麦克风，官方设置/准备页原样保留；停用后（预期无需刷新；若平台要求刷新则按实测记录）或卸载并刷新后官方麦克风自动恢复。依据：`dsh-client-ui-slots` 的单占位槽允许不同 priority 的登记共存，最低 priority 渲染（`src/client/index.ts:1199-1205`、`1278-1283`）。这一条 **必须在 dev 第一步实测确认**（§8.3 待 dev 实测）。
3. **本期范围（v0.1.0 历史范围；已被修订 6 覆盖）**：只交付主插件 `dsh-voice-enhance`（同段音频重试 + 识别后自动发送）。不新增/替换任何 ASR provider：继续使用官方 DeepSeek ASR / 本地 SenseVoice；**云 ASR provider 顺延到下一期**（等用户对 DeepSeek 官方/SenseVoice 质量的结论与是否换模型的决定；§3.10 的云 provider 调研、讯飞 V2.0 / 腾讯混元 3.0 / Qwen3-Flash 候选与 B7/B8 选项仅作下一期参考，**本期不交付、不验收**）。**B7 回退目标与 B8 无 key 契约本期 out of scope**；本地 Qwen3-ASR 安装已暂停，不做本地新 provider。**v0.2.0 起按修订 6：Qwen3-ASR Flash 云 provider、B7 显式回退与 B8 无 key failed 契约已纳入主插件，见 `docs/CLOUD-ASR.md`。**
4. **工作量（按 B 审核重估）**：**本期主插件 MVP 约 3–5 人日**（不含云 provider）。云 provider 下一期另计：一个 HTTP 云 provider 约 +1.5–2.0 人日（累计约 5–7）；讯飞 V2.0 / 腾讯混元 3.0 各 +1.5–2.5 人日（待账号/API 确认）。不做本地新 provider。

---

## 1. 社区现成方案调研

### 1.1 方法

- npm registry 搜索 `dsh voice`、`dsh speech`（2026-12-26 拉取），筛出语音输入/听写相关包；对其中 20 余个候选读 README（GitHub raw / npm 页面），重点看是否出现同段音频重试、自动发送、与官方 `dsh-experimental-voice-input-bundle` 的关系。
- 这是 README 级筛查，不是逐仓库代码审计；未发现不等于不存在，但足以支持“没有可直接采用的完整方案”。
- 未发现任何候选宣称“识别失败后保留同一段录音，点一下再次识别”。失败处理普遍是重新录音，或切换下一个 provider 后重新录音。

### 1.2 候选对照（只列与本题相关的）

| 项目 | 入口/识别 | 自动发送 | 同段音频重试 | 与官方组件的关系/兼容性 | 结论 |
|---|---|---|---|---|---|
| [`dsh-plugin-voice-autosend`](https://github.com/ma1833577561/dsh-plugin-voice-autosend) | 自建麦克风；本地 SenseVoice（约 242MB） | 有：识别成功 `insertText` 后立即 `inputActions.submit()`；也可用口令“不要发送” | **无**：README 说唯一行为改动在 `finish()` 的提交 | README 明说它是从官方客户端插件派生的 bundle，只改了 `finish()`；启用前要**关掉内置语音输入**，因为两边注册同一个 speech provider、会冲突 | 最接近自动发送，但无重试；fork 官方 UI 且与官方语音输入互斥，不符合“保留官方方案/不 fork” |
| [`dsh-talk`](https://github.com/PerryLink/dsh-talk) | 自建麦克风；Web Speech / FunASR / 本地 whisper.cpp 阶梯 | 有：`record.autoSubmit`，默认 `false` | **无**：失败没有保留音频重试的说明 | 独立插件，`conversation.input.left` 槽，不与官方麦克风同为单一入口（会有两个入口） | 可参考其 `autoSubmit` 配置默认关闭；不采用 |
| [`dsh-voice-mode`](https://github.com/qishuilalala/dsh-voice-mode) | 自建全双工流水线：本地流式 zipformer2 + SenseVoice；自有模型下载 | 有：停顿约 1.5s 断句、再静音约 1.2s 自动发送（可关） | **无** | 独立插件，完全另起语音链路；与官方语音输入不是同一套 | 功能远大于需求，替换了官方方案；不采用 |
| [`dsh-voice-scribe`](https://github.com/PensiveFei/dsh-voice-scribe) | 自建录音；本地 SenseVoice + Web Speech + 云端 OpenAI 兼容“服务链” | README 未提供自动发送 | **无**：可多端点故障切换，但失败后需重新录音；转写失败只保留“已有预览”并标“未完成” | 独立插件，与官方占用不同槽/不同路由/不同模型目录，READM 说明可与官方并存（出现两个麦克风） | 它的“服务链”解决的是换 provider，不是复用同段音频；不采用 |
| [`dsh-voice-prompt-enhancer`](https://github.com/Fishsb/dsh-voice-prompt-enhancer) | **复用官方语音控件与官方 `speechToText`**；不自带识别引擎、不下载模型 | 未提供 | **无**（识别后做字词纠错/自动增强，不重试音频） | 增量增强官方按钮/热键，不替换官方 UI；与官方兼容 | 证明“在官方语音输入上叠增量”的社区路线可行；功能不含本题两项 |
| [`NewDaNew/dsh-voice-input`](https://github.com/NewDaNew/dsh-voice-input) | 自建麦克风；浏览器 Web Speech | 有：“识别后自动发送”开关 | **无** | 独立 client 插件，`conversation.input.right` 槽；Web Speech 依赖浏览器/外部服务 | 不采用 |
| [`dsh-voice-input`（lovelycheng）](https://github.com/lovelycheng/dsh-voice-input) | 自建麦克风；SenseVoice 本地 | README 未提供 | **无** | 独立插件 | 不采用 |
| [`@goodandready/dsh-voice`](https://github.com/GooDAnDReaDY/dsh-voice) | 自建多引擎（Deepgram/Groq/whisper.cpp/SenseVoice 等） | 有：语音消息倒计时自动发送 | **无**（多 provider 回退后是新请求链，不是用户手动重试同段音频） | 体量大，另起体系 | 不采用 |
| [`@martindye/dsh-voice`](https://github.com/martindye/dsh-voice) | fork 官方客户端插件，扩展为连续语音对话 + 朗读 | 连续语音循环，明显会自动提交 | **无**（未宣称保留录音重试） | **fork 官方**，bundle patch 直接 `disabled: true` 官方 `ui-voice-input`，自插语音栈 | 与“不 fork”冲突；但它证明了“禁用官方 `ui-voice-input` 行、保留官方 Host 包”的替代做法（本方案不采用禁用，采用 priority 影子） |
| [`dsh-voice-chat`](https://github.com/maoyuching/dsh-voice-chat) | 自建麦克风；语音转文字→发送→朗读 | 有（语音对话流程） | **无** | 独立插件 | 不采用 |
| `dsh-voice-ptt`、`dsh-voice-space`、`dsh-voice-hotkey` 等 | 复用官方 SenseVoice/官方 bundle 模型，做按住说话/热键 | 无/不是本题重点 | **无** | 与官方并存或复用官方模型 | 说明社区已有“复用官方语音栈”的实践；不满足两项 |
| 官方 Discussion [#5049](https://github.com/deepseek-ai/deepseek-harness/discussions/5049) | 原生语音输入需求帖 | — | — | 官方未提供 | 仅作背景 |

### 1.3 结论

- **没有可直接安装的完整方案**：需要“同段音频重试”的插件一个都没有；“自动发送”有但要么另起识别栈、要么 fork 官方并与其互斥。
- 最适合我们目标的是**官方语音栈 + 独立增量 UI 插件**路线；`dsh-voice-prompt-enhancer` 证明增量可行，`@martindye/dsh-voice`/`dsh-plugin-voice-autosend` 证明官方语音栈的 Host 接口可被复用（但它们的 fork/互斥做法不采用）。

---

## 2. 官方源码架构与可复用点（复核）

源码根目录：`C:\Users\qiuju\AppData\Local\npm-cache\_npx\248517fe40313f6a\node_modules\@deepseek-ai\`（下文省略该前缀）。安装版本 `0.3.0-rc.4`。

### 2.1 Bundle 组合（已启用）

`dsh-experimental-voice-input-bundle/cordis.patch.yml:1-16` 插入 5 行：

| 行 id | 包 | 作用 |
|---|---|---|
| `speech-to-text` | `@deepseek-ai/dsh-experimental-speech-to-text` | Provider 注册表与选择；`defaultProvider: auto`、`autoOrder: [deepseek-asr, sensevoice-local]` |
| `speech-to-text-sensevoice` | `...speech-to-text-sensevoice` | 本地 SenseVoice（Host 侧进程/模型） |
| `speech-to-text-deepseek` | `@deepseek-ai/dsh-speech-to-text-deepseek` | DeepSeek 云端 `/v1/tools/asr`（账号或 API Key） |
| `api-speech-to-text` | `...api-speech-to-text` | 把语音能力暴露为浏览器可调的 `speech` Remote；`maxAudioBytes` 默认 4MiB、`maxDurationSeconds` 默认 120s（`src/index.ts:30-33`） |
| `ui-voice-input` | `...client-ui-voice-input` | 官方浏览器 UI、语音设置/准备卡片；它同时挂载 `speech` Remote 的客户端定义 |

web profile 的 `package.json` 的 `dsh.profile.bundles` 已包含该 bundle；dev profile 目前**没有**（实施阶段需要先在 dev 启用，见 §5）。

### 2.2 Host：Provider 注册 + Remote

- `dsh-experimental-speech-to-text/src/index.ts`
  - `SpeechToText` 是 Cordis Service（`ctx.speechToText`），构造器 `:61-74`；provider 注册 `register(provider)` `:81-91`，要求 `info.languages` 包含 `auto`，重复 id 直接抛错；provider 移除时取消其进行中的 transcribe。
  - `snapshot()`/`follow()` `:117-147` 产出 Provider 列表 + 当前选择；`configure()` `:178-191` 持久化选择并校验语言；`resolve()` `:234-241` 把请求绑定到具体 provider，Provider 不列出的语言降为 `auto`；`transcribe()` `:249-266` 只调用已解析的 provider，**不做 fallback**（“no fallback sends audio elsewhere”）。
- Provider 契约：`src/types.ts` `SpeechProvider` `:140-150`（`transcribe(input, signal)`）、`SpeechProviderInfo` `:16-25`（`id/name/location/languages`，可带 `preparation`）、`SpeechFailureCode` `:95-96`（`sign-in-required`、`api-key-invalid`、`quota-exceeded`、`service-unavailable`、`invalid-audio`、`timeout`、`rate-limited`、`service-error`）、`SpeechPreparation` `:111-123`（`snapshot/subscribe/prepare/cancel`）。
- Remote：`dsh-experimental-api-speech-to-text/src/index.ts:27-111`，`catalog/follow/configure/prepare/cancelPreparation/transcribe` 都是 `@Remote`；`transcribe` 校验 canonical base64、WAV、字节/时长上限，然后 `speechToText.resolve(...).transcribe()`；provider 的 `SpeechTranscriptionError` 被包装为 `speech/transcription-failed`，`details.code` 保留分类（`types.ts:10`）。
- Provider 示例：`dsh-speech-to-text-deepseek/src/index.ts:40-54`（`ctx.speechToText.register({ info, preparation, transcribe })`，`preparation` 用 `CloudReadiness` 随凭据变化刷新）；`src/config.ts:21-27`（`providerId` 默认 `deepseek-asr`、`timeoutMs` 30s、`maxRequestBytes`、`maxDurationSeconds`、`maxResponseBytes`）；README 说明错误码分类（400/413→`invalid-audio`、402→`quota-exceeded`、404/无响应→`service-unavailable`、408/504→`timeout`、429/503→`rate-limited`、401→账号/Key 失效）。新增 provider 照此实现即可。
- 关键：**在 Host 侧注册一个新 provider 不会影响官方两个 provider**；`autoOrder` 决定自动选择顺序，显式选择由用户在官方语音设置里完成。

### 2.3 Client：官方 UI 生命周期

- `dsh-experimental-client-ui-voice-input/src/client/index.ts:1-15`：`apply(ctx)` 调用 `mountVoiceInput(ctx, speechRemote)`，后者来自 `.../api-speech-to-text/remote`。
- `mount.ts:83-88`：`ctx.remote.$mount(contribution)` 挂载 `speech` Remote；随后 `ctx.inject(['remote.speech', 'slots', 'locale'], registerUi)`。
- `mount.ts:20-73`：注入 `locale` 字典；`ctx.effect` 管理录音资源释放；注册 3 个槽：
  - `conversation.input.activity` → `VoiceInput`（`mount.ts:65-67`）；
  - `plugins.bundle.config`（key = 官方 bundle 名）→ `VoicePreparation`（准备/Provider/语言/设备/下载源设置卡，`mount.ts:68-70`）；
  - `plugins.bundle.activation` → `VoiceSetupPrompt`（`mount.ts:71-73`）。
- `VoiceInput.tsx`：
  - props 只取 `sessionId / inputActions / locked / onActiveChange`（`:51-52`）；`sessionId/inputActions` 来自 Session 标准 props，`locked/onActiveChange` 来自槽 owner。
  - 状态：`phase: idle|requesting|recording|transcribing|feedback`（`:54`），`ActiveRecording` 保存 `capture/abort/span/selection/cloud/limits/phase`（`:57-68`）。
  - `start()` `:158-181`：每次调用都 `createRecording()`（新建 `Recording` → 新开麦克风）并 `inputActions.captureInsertion()` 固定插入点（含 `draftRev`）。
  - `finish()` `:129-157`：`capture.stop()` 得 WAV；超过 `maxAudioBytes` 提示；`transcribe({ audioBase64, providerId, language }, signal)`；失败按错误码反馈；成功且文本非空则 `inputActions.insertText(text, span)`（`:151`），**没有 `submit()`**；插入冲突则把文本放进 `pending`（`:151`）。
  - `retryRecording` `:198` 就是 `start()`；feedback 行里重试按钮是麦克风图标（`:232-238`）→ 官方“重试”= 重新开麦重说，不保留刚录的音频。
  - `cancel()` `:98-104` 中止请求并 `disposeRecording`；session 切换/隐藏/窗口 blur 时取消录音（`:105-124`）。成功识别后 `finally` 会把 `current.current` 清空（`:156`），音频只在 `Recording` 的 `chunks`/解码缓冲中，`stop()` 的 `finally` 调用 `dispose()`（`audio.ts:136-161`），所以官方本来就不保留音频。
  - 失败时的恢复动作：`sign-in-required` + 账号入口存在 → 登录；`service-unavailable`/`quota-exceeded` + 有本地 provider → “用本地识别”（`:142-148`）。
- `audio.ts`：`Recording` `:41-188`；`getUserMedia` 约束含 `echoCancellation: true, noiseSuppression: true`（`:63-65`）；`encodeWave()` 输出 16kHz mono PCM16 WAV（`:13-27`）；`stop(maxDurationSeconds)` 解码/截断/重采样并输出 WAV（`:136-161`）；`dispose()` 释放轨道、`AudioContext` 与缓冲（`:167-187`）。录音时长上限 120s、4MiB 由 Host `api-speech-to-text` 的默认配置决定，客户端通过 `catalog` 读取。
- `readiness.ts:20-40`：`ctx.remote.$stream({ open: signal => ctx.remote.speech.follow(signal) })` 订阅 `catalog`，断线重连；`guidance.ts` 用 `selectedProvider/canRecord/voiceGuidance` 判断能否录制。本插件会复用同样的订阅方式（或等价实现），以便在官方设置里切换 provider/语言后本 UI 自动更新。

### 2.4 草稿插入与提交（自动发送的关键）

- 类型（`dsh-client-ui-conversation/lib/types/client/contract/input.d.ts`）：
  - `captureInsertion(): TokenSpan` `:266-267`（当前光标选区 + `draftRev`）；`insertText(text, span)` `:268-274`（**同步返回 boolean**；业务语义是把异步识别结果填入草稿，不覆盖后续编辑/引用芯片，草稿变了返回 false——实现时不要 `await` 或用 Promise 判断）；`submit()` `:285-286`（进入提交流程）；`InputActions` 没有暴露读取草稿的方法。
  - `InputState` `:297-322`：`draft`（编辑器文本投影）、`attachmentIds`、`draftRev`、`phase: plain|adjudicating|claimed|submitting|sending`、`occurrences` 等。
  - `SessionStandardProps` `slots.d.ts:514-521` 含 `useInput`、`inputActions`；`conversation.input.activity` 是 session 级单占位槽（`slots.d.ts:792-795`）。因此活动槽组件可以拿 `useInput` 读草稿/附件/phase——官方 `VoiceInput` 没用到，但类型与槽机制提供。
- 实现（`dsh-client-ui-conversation/lib/client.js`，源码打包为单行，按符号定位）：
  - `SessionInputShell.actions.insertText`：先检查 `frozen(phase)`（`adjudicating|submitting|sending`）与 `span.draftRev === rev`，再调 `draftEditor.insertAsyncText(span, text)`；`insertAsyncText` 走 `applyEdit`，`applyEdit` 使用 `editor.update(fn, { discrete: true })`，即同步离散更新；更新监听 `onEditorUpdate` 会改 `rev` 并派发 `draft-changed`，`publish()` 同步 `state.set(compose())`。
  - `actions.submit` 的实现是 `() => this.submit('queue')`；`submit(mode='queue')` 读取当前 `snapshot` 与 `projection`，再交给 `SubmitMachine`。`onEnter` 在 `draft.trim()==='' && attachmentIds.length===0` 时直接 no-op；草稿以 `/` 开头会先走 `adjudicating`（命令裁定），而不是普通消息。
  - 因此 `insertText` 返回 true 后**同步**调用 `submit()` 在源码上可行（第三方 `dsh-plugin-voice-autosend` 也如此声明）；但自动发送**最终采用 §3.6.2 的 post-render 提交边界**：插入成功后让 React 提交一次，用该次提交的 `useInput` 快照 + 最新 `locked/sessionId` ref 复查，再触发一次提交。同步调用不再作为实现路径，只为说明 `insertText` 是同步布尔、`submit()` 读取当前 shell 状态（而非上一帧 React state）。
  - **默认 Enter 与忙时语义**（修订 4）：`InputActions.submit()` 固定 `submit('queue')`，不能代表默认 Enter。ui-conversation 的 `resolveSubmitMode(preferred, running, gesture, steeringAvailable)` 决定 mode：`!running || !steeringAvailable → queue`；`enter` 手势 → `busyEnter` 偏好；`accelerated`（Ctrl+Enter）→ 偏好相反值。InputBar 的键盘路径最终调用 `keyboard.submit(mode,'enter')`，其 `keyboard` 就是 per-session `SessionInput` facade（`SessionInput.submit(mode?, source?)`），通过 `ctx.conversation.input.for(actx)` 可取得；`busyEnter` 存在 ui-conversation 的 `ConfigForm`（命名空间 `ui-conversation`）中，可经 `ctx.configForms.get('ui-conversation').getSnapshot().value.busyEnter` 读取（与 `ComposerSubmissionPolicy` 同源）；`running`/`subagent` 由 `ctx.sessions.sessionOf(actx).getSnapshot()` 读取。本插件自动发送按这套路径解析 mode 并调用 `SessionInput.submit(mode,'enter')`，不改键盘绑定，因此手动 Ctrl+Enter 保持原行为。
- 官方活动槽的 UX 约束：`onActiveChange(true)` 时输入框隐藏常规 accessory 控件、给活动行让位（`slots.d.ts:757-761`）；本插件组件同样要在展开时上报。`locked` 表示提交/裁定中不可交互。

### 2.5 可复用结论

| 需求 | 复用官方 | 本插件自建 |
|---|---|---|
| ASR、provider 选择、模型准备、设置页 | `speech` Remote + `speechToText` + 官方客户端插件 | 无（只读 `catalog/follow`） |
| 插入/提交/草稿 | `inputActions.captureInsertion/insertText/submit`，`useInput` | 插入点与自动发送判定逻辑 |
| 录音/重采样 | 可参考官方 `audio.ts`（MIT）或自写等价实现 | 自建 `Recording`（不依赖官方 src 内部） |
| 麦克风 UI | 官方槽位与交互思路（不 import 官方 primitives） | 自有按钮/波形/工具条/重试按钮 |
| 重试 | 无 | 保留 WAV（内存）→ 再次 `transcribe` |
| 自动发送 | 复用 `SessionInput.submit(mode,'enter')`（`conversation.input.for(actx)`）；mode 按 `busyEnter`/running/steering 解析 | 条件判定、去重、斜杠保护、post-render 提交边界、`submitAutoSend` 编排 |

---

## 3. 自研设计

### 3.1 架构选择

| 方案 | 做法 | 问题/结论 |
|---|---|---|
| A. fork 官方客户端插件 | 复制 `VoiceInput.tsx` 等，加两个功能 | 违背“不要 fork”；官方升级要合并分叉；官方 UI 与增强二选一。**不采用**（社区已有先例，但用户明确排除） |
| B. 独立插件 + 另起语音栈 | 自己录音、自己接 ASR、自己插草稿 | 替换了官方方案，provider/准备/设置页全部重做；与官方麦克风重复或需禁用官方 UI。**不采用** |
| C. **独立增量插件 + 影子占位**（推荐） | 官方 bundle 与 UI 插件保持启用；本插件以 `priority < 0` 注册同一 `conversation.input.activity` 单占位槽，接管麦克风 UI；复用官方 Remote、provider、设置/准备页、插入/提交 API | 满足“保留官方方案、不 fork、只有一个麦克风”；改动面最小；回滚=停用/卸载本插件。风险是依赖官方槽 priority 语义，需实测与升级回归 |
| C'（备用） | 若影子占位在真实渲染中不可用：本插件 bundle patch 中 `disabled: true` 官方 `ui-voice-input`，自己挂载 `speech` Remote 并自建准备设置入口 | 失去官方设置/准备页，需要重做 `plugins.bundle.config`；工作量明显增大；且与“尽量不改官方”相悖。仅作为 C 的降级方案 |

**C' 的启动条件**：仅当 §8.3 的 priority 影子在 dev 第一步失败时启动；启动前先做一次最小验证（官方 `ui-voice-input` 行禁用后，如何取得 `speech` Remote 描述符并挂载、官方准备/设置入口缺失的影响），不在本期展开。

**“影子占位”是什么**：同一个单占位槽允许登记多个组件，只有在同一 priority 才报错；渲染时取 priority 最小（数值最低）的登记。官方登记默认 priority 0；本插件登记 `priority: -1`，于是官方组件仍被登记但**不渲染**；本插件卸载后它自动重新成为渲染者。（`dsh-client-ui-slots/src/client/index.ts:1199-1205`、`1278-1283`；类型 `lib/types/client/index.d.ts:594-633` 有 `priority` 说明。）

### 3.2 包与入口

建议仓库/包名：`dsh-voice-enhance`（工作目录 `...\default-workspace\dsh-voice-enhance`）。

```
dsh-voice-enhance/
  package.json            # name: dsh-voice-enhance; dsh.bundle.patch; dsh.client
  cordis.patch.yml        # 只 insert 本插件行；不禁用官方任何行
  index.js                # Host 入口：export function apply() {}（MVP 无 Host 逻辑）
  lib/client.js           # 构建产物：浏览器 bundle（tsdown/esbuild，按官方 client 包格式）
  src/                    # 客户端源码（tsx/ts/css，按官方包的构建方式）
  locale/{en,zh}.json     # 插件展示元数据 + 界面文案（其余语言可回退 en）
  docs/DESIGN.md
  docs/DETAIL.md          # 插件详情页文档
  icon.svg / NOTICE
  tests/                  # 单元/组件测试；mock ASR provider fixture
```

- `cordis.patch.yml`：`- insert: [{ id: voice-enhance, name: 'dsh-voice-enhance' }]`。**前提**：官方 `@deepseek-ai/dsh-experimental-voice-input-bundle` 已启用（提供 Host 语音栈与 `speech` Remote）。可实现为“bundle 依赖”并在 README/详情页显著说明；不重复插入官方语音栈行（避免与官方 bundle 行 id 冲突）。
- **客户端构建（B 审核的脚手架第一项）**：`lib/client.js` 必须按 DSH 客户端模块格式产出（惰性 factory，注册 id = 包名；具体 wrapping/加载协议以当前 DSH 的第三方客户端插件模板与 `references/ui-plugin.md` 为准，不照抄官方包 `lib/client.js` 的签名）。`dsh.client` 可列包名用于**激活排序**（`inject`），但**运行时代码只允许 `react` / `react/jsx-runtime` 等 loader 基线模块与自有模块**；构建后 `grep` 产物不得出现 `@deepseek-ai/` 的运行时 `require`（类型可用 `import type`，构建时擦除）。脚手架验收：先只做一个“加载后注册一个最小槽组件”的页面测试，确认 dev 页面无 `slot entry crashed`、无模块加载错误，再做业务。
- **客户端禁止运行时 import 任何 Harness Client 包（B 审核 B2）**：不 import `@deepseek-ai/dsh-client-ui-primitives/client`、`dsh-client-ui-slots`、`dsh-client-locale`、`dsh-client-store`、`dsh-client-ui-conversation`、`dsh-api-gateway/client` 等。`ctx.slots` / `ctx.locale` / `ctx.remote` 是 Cordis 服务（经 `inject` 取得），不等于 import 包。UI 用 React 自建按钮/状态点/Tooltip/图标与自有 CSS，主题色用 `--dsw-alias-*` 变量，类名自命名，不依赖官方 CSS module 内部类名。Remote 流失败/重连判断用普通 `Error`，需要 carrier 丢失标记时用 `Object.assign(new Error('speech readiness carrier lost'), { code: 'gateway/carrier-lost' })`；不 import `RemoteStreamCarrierError`。官方 `speech` Remote 仍由官方客户端插件挂载，本插件只通过 `ctx.remote.speech` 消费，不 `$mount`。
- Host 侧 MVP 为空 `apply()`（`index.js`）；若后续需要“主机级默认配置”，再加 Host 插件与 Remote；当前新增设置走浏览器 `localStorage`（见 §3.8）。
- 资源释放：所有 listener/stream/Recording 都在 `ctx.effect`/组件 cleanup 里释放；locale 字典注册通过 `ctx.effect` 归还（避免官方 `dsh-voice-scribe` 提到的热重载重复 apply 问题）；客户端模块被卸载/重装时，slot 登记由 `ctx.slots.inject` 的 disposer 自动撤销/重装。
- 许可证/署名：官方代码为 MIT；若参考/复用 `audio.ts`/`readiness.ts` 的行为或片段，在 `NOTICE` 标注来源与许可证；更稳妥的是按同行为重写，仅复用公开接口与思路。

### 3.3 唯一入口、注册方式与回滚

**槽注册必须走 `ctx.slots.inject()`（B 审核 B1）**，不能裸 `ctx.slots.register()`：`register` 要求目标槽此刻已声明（`conversation.input.activity` 由 `dsh-client-ui-conversation` 声明；`plugins.bundle.config` 由插件管理 UI 声明），直接注册会在槽未声明或 owner 重挂时失败/不重装；`ctx.slots.inject(key, () => ctx.slots.register(...))` 会在槽声明存在（或变为存在）时执行，并在 owner 重挂时自动撤销并重装。模块级声明与骨架（实现时按此形态写，细节可调）：

```js
// 客户端模块入口：模块级 inject；slots/locale/remote 是 Cordis 服务
export const inject = ['remote', 'slots', 'locale']
export const name = 'voice-enhance'

export async function apply(ctx) {
  // 等官方客户端插件挂载 speech Remote；不要自己 ctx.remote.$mount
  await ctx.inject(['remote.speech'], async (scope) => {
    scope.slots.inject('conversation.input.activity', () =>
      scope.slots.register({
        name: 'conversation.input.activity',
        priority: -1,                 // 官方默认 0；最低 priority 渲染
        locale: NS,
        inject: () => actions,
      }, VoiceEnhanceInput))
    // 自己的设置卡同样走 slots.inject（key = 本插件 bundle 名）
    scope.slots.inject('plugins.bundle.config', () =>
      scope.slots.register({
        name: 'plugins.bundle.config',
        key: 'dsh-voice-enhance',
        locale: NS,
        inject: () => actions,
      }, VoiceEnhanceSettings))
  })
}
```

- `ctx.slots.inject('conversation.input.activity', ...)` 在官方 activity 槽声明/重建时重装登记；`register` 返回的 disposer 由 `inject` 管理；官方条目仍是 priority 0，本插件 priority -1 胜出；停用/卸载本插件时本插件条目注销，官方条目自动重新渲染。`plugins.bundle.config` 同样用 `slots.inject`；其 `key` 为本插件 bundle 名。
- **注册冲突诊断（非阻塞增强）**：若另一个第三方已用 `priority: -1` 占用 activity（同 priority 会抛错），捕获注册异常并记录可诊断信息，保证页面不崩、官方麦克风仍可用；若对方 priority 更低（如 -2），本插件静默不显示且官方也不显示——README 说明“同一 activity 槽只有一个入口生效”，避免用户误以为插件坏了。
- 官方 `speech` Remote 仍由官方客户端插件挂载；`ctx.inject(['remote.speech'], ...)` 只等待它，不重复 `$mount`。官方 `plugins.bundle.config`（准备/Provider/语言/设备/下载源）与 `plugins.bundle.activation` 仍在，用户设置不受影响。
- 回滚：停用 `dsh-voice-enhance` → 其槽登记注销 → 官方组件应自动恢复渲染、官方行为回来；**不需要修改官方包或 web profile 的语音行**。生效时机：预期**停用无需刷新即恢复**（槽 disposer 触发重渲染）；卸载后预期**刷新页面/按平台要求重载后恢复**。dev 测试分别验证并记录实际时机；若平台要求刷新才能恢复，测试报告如实记录（见 §4.1、§5.1）。
- 与官方设置卡的关系：官方页仍显示“语音输入（官方 bundle）”；我们的设置卡注册在 `plugins.bundle.config` 且 `key: 'dsh-voice-enhance'`，放本插件开关和“打开官方语音输入设置”的跳转（`pluginNavigation.openBundle('@deepseek-ai/dsh-experimental-voice-input-bundle')`，`pluginNavigation` 是可选服务，缺失时不显示该按钮，沿用官方 `mount.ts:46` 的调用）。

### 3.4 界面与状态机

活动行复用官方视觉语言（24–34px 圆形按钮、波形、状态点、`role="status"`），但按钮文案明确区分“重试识别（同一段音频）”与“重新录音”。建议状态：

| 状态 | 行内容 | 可用操作 |
|---|---|---|
| idle | 麦克风按钮（与官方同位置、同尺寸） | 点击 → requesting/recording；若不可用 → 打开官方设置 |
| requesting / recording | ✕、波形、●停止 | ✕ 取消并丢弃；停止 → transcribing；到 `maxDurationSeconds` 自动停止 |
| transcribing | ✕、spinner、`识别中（本地/云端）` | ✕ 取消并丢弃（abort）；重试/重录按钮禁用 |
| feedback（失败/空结果） | ✕、错误文案、**重试识别**（文字按钮，同段音频）、**重新录音**（麦克风图标，新开麦）。本期只有官方 provider，**没有**“回退到另一 provider”按钮（B7 回退属下一期云 provider，本期 out of scope） | 失败后保留音频；多次重试（同一 provider）；点击重试不重新开麦；“重新录音”丢弃旧音频；✕ 丢弃 |
| feedback（插入冲突） | ✕、冲突文案、**插入**（使用新的 `captureInsertion()` 插入 pending）；无音频 | 插入；✕ 丢弃；不自动发送 |
| feedback:expired | ✕、“录音已过期，请重新录音”、**重新录音**；无“重试识别”/“插入”、无音频 | 重新录音（新开麦新音频）；✕ 回 idle；不会用旧音频发请求 |
| 插入成功 | — | 若自动发送条件满足 → `submit()` 后回 idle；否则回 idle，文本留在草稿 |

- `onActiveChange(true)` 在非 idle 时上报、idle 时 false（`useLayoutEffect` + 卸载时 false），与官方 `VoiceInput.tsx:96` 一致。
- 键盘/失焦：`Escape` 取消并丢弃；录音中窗口 blur 或页面 hidden 取消并丢弃（与官方 `:105-124` 一致）；转写/反馈阶段的 blur/hidden 不丢音频（用户切回来可重试）；切换 `sessionId`、卸载、插件停用、刷新页面都立即释放音频与 abort。
- **不可用状态**（未连接/Provider 未准备/需要登录）：不再重做官方 `VoiceSetupDialog`；点击麦克风时若 `pluginNavigation` 存在就打开官方语音输入 bundle 详情页，否则给一条本地化提示“请到 插件 → 语音输入 完成模型准备/登录”。设置卡里也提供同一跳转。已知取舍：官方准备引导弹窗（预计耗时、下载源选择、Sign in 按钮）仍在官方详情页，不在本工具条里。可作为 v2 补一个简化引导。
- 样式/图标（B 审核 B2）：**不 import 官方 primitives**；用 React 自建圆形按钮、状态点、Tooltip（悬停/聚焦显示，可用 `title`/自建浮层）、麦克风/关闭/停止 SVG 图标与波形（`AnalyserNode` 或从 `Recording` 暴露电平）；样式用自有 CSS/CSS module 与 `--dsw-alias-*` 主题变量，类名自命名，不依赖官方内部类名；保持官方视觉语言（细线条、圆形按钮、紧凑工具条），不要求像素级一致。
- 测试钩子：给可点控件加稳定属性（不依赖文案/SVG 结构）：根行 `data-voice-enhance`、`data-voice-enhance-phase`，操作 `data-voice-enhance-action="retry|rerecord|discard|insert|fallback"`，设置开关 `data-testid="auto-send-toggle"`；可与官方 `data-voice-activity` 并用便于识别“官方入口未渲染”。这些属性只在测试/调试需要处稳定输出（生产也可保留无敏感信息）。
- 本地化：`locale/en.json`、`locale/zh.json`，界面 `ctx.locale.register(NS, …)`；文案键包括 `retryTranscribe`（重试识别）、`rerecord`（重新录音）、`discard`（丢弃音频）、`transcribing`、`failure.rate-limited` 等、`conflict`、`autoSend` 设置说明、`retainedNotice`、`expired`（“录音已过期，请重新录音”）、回退按钮按目标 provider 命名。不 import 官方 locale 表；`ctx.locale` 是服务（`inject: ['locale']`）。

### 3.5 同段音频重试（核心）

数据：录制成功后保留 `audio: Uint8Array`（官方 `encodeWave` 的 16kHz mono PCM16 WAV，≤`catalog.maxAudioBytes`）以及该次录音的固定元数据 `{ providerId, language, span, startDraft, cloud, emptyAtStart }`。`audioBase64` 可首次需要时生成并缓存（≤约 5.3MB 字符串）；`AudioContext` 与媒体轨道在 `stop()` 后即释放（不需为了重试保持麦克风）。

- 转写请求统一走一个 `attempt(purpose: 'initial'|'retry')`：用当前 `audio` 生成 `{audioBase64, providerId, language}`，`AbortController` 绑定本次尝试；`providerId/language` 固定为录制开始时的选择（不随默认选择变化）。
- 失败（`!result.ok`，包括 `speech/transcription-failed` 的各类 code，或 Remote 网络错误）→ 保留 `audio`，进入 `feedback`；不改草稿；不自动重试。
- **空结果的判定（B3）**：先做空白归一化再判断，而不是只判断 `text === ''`。定义 `INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g`，`visibleText(text) = text.replace(INVISIBLE, '')`，`isBlankText(text) = visibleText(text).trim() === ''`（JS `trim` 已覆盖普通空白、`\t\n`、NBSP `U+00A0`、全角空格 `U+3000`、行/段分隔符等 `\s`；`INVISIBLE` 覆盖零宽空格/连接符、bidi 控制、word joiner、BOM 等）。`isBlankText(text)` 为真时按“空结果”处理：**不插入、不提交**，保留音频并提示“未识别到语音”，可重试/重录。不要用 `.trim()` 后的文本替换识别结果去插入（非空文本原样插入）。
- 插入成功与否：非空文本且 `insertText(text, span)` 返回 false（草稿已变/提交锁定）→ 保留 `pending` 文本、清空音频（识别已成功，重试音频无助于解决冲突）；显示“插入”按钮，点击时用 `inputActions.captureInsertion()` 重新取插入点插入；不自动发送（见 §3.6）。
- 非空文本且插入成功 → 清空音频 → 按 §3.6 决定是否提交 → 不满足自动发送则 idle。
- 重试按钮：每次点击发起一次新 `attempt('retry')`，**手动可无限次**（不做自动重试或次数上限，避免重复计费；若产品后续要上限，可加 `maxRetries` 设置，默认无限制）。进行中禁用按钮并显示 `识别中`；`X` 取消并丢弃音频。每次尝试的取消/失败都恢复/保持 `feedback`，不影响 `span`。**重试只调用 `transcribe`，不调用 `Recording.start`/`getUserMedia`**（可观测判据见 §4/§5）。
- 重录按钮：丢弃当前音频，调用 `start()` 新开麦克风（新的 `captureInsertion()`、新的 `providerId/language/emptyAtStart/startDraft` 快照）。
- **保留期 TTL（B4）**：`RETAIN_TTL_MS = 600_000`（10 分钟），从 `src/retention.ts` 导出；生产构建固定该值，不是用户设置。测试构建（构建开关 `__VOICE_ENHANCE_TEST__`，仅测试用构建脚本置位）允许通过 `window.__voiceEnhanceTest.ttlMs` 覆盖为小值（如 3000）并暴露只读探针；生产构建不读取该全局、也不暴露探针（死代码消除）。
  - 计时语义：TTL 是 `feedback` 状态（有保留音频）的**空闲保留窗口**。进入带音频的 `feedback` 时开始计时；点击重试/取消/重录/切会话/卸载即清除计时；重试失败或再次得到空结果回到 `feedback` 时**从该时刻重新计时**（不沿用最早录音时刻，也不在 in-flight 期间过期）。时间计算用单调时钟（`performance.now()`）记录 `retainedAt`，定时器到点及 `visibilitychange`/重新聚焦时都复核 `elapsed >= ttl`（后台标签定时器被节流也不会超期滞留）。
  - 过期判据与可观察结果（`elapsed >= ttl`，含正好等于）：丢弃音频（`hasAudio=false`、`audioBytes=0`、清空 base64/计时器），进入只显示“录音已过期，请重新录音”的 `feedback:expired` 行：**没有“重试识别”/“插入”按钮**，只有“重新录音”与 ✕；点击“重新录音”发起新 `getUserMedia` + 新录音（不是旧音频重试），✕ 回 idle。之后任何请求都不得携带旧音频；迟到结果按 generation 丢弃。切换会话、卸载插件、刷新页面同样清除且无提示要求。
- 并发/取消：`attemptSeq`/AbortController 保证只接受最后一次尝试的结果；`start()`、`retryTranscribe()` 用 `attemptingRef` 防重入；取消或新会话时 abort 并忽略迟到结果。请求超时由 Host/provider 侧控制（DeepSeek 30s 等）；Remote 超时表现为失败 → 保留音频可手动重试。本 MVP 不加客户端短超时，避免误杀慢的云/本地推理。
- 单飞约束：同一时刻只有一个 `attempt`；重试期间不能“重录”，必须先取消（或取消后再点麦克风）。

### 3.6 自动发送（核心）

**默认关闭**；在 `settings.autoSend === true` 时才可能触发。一次成功识别后最多触发一次提交（通过 `runtime.submitAutoSend` → `SessionInput.submit(mode,'enter')`，不是 `inputActions.submit()`）。

#### 3.6.1 条件与忙时语义（B2 已更新：跟随默认 Enter）

**B2 最终语义（lead 通知，覆盖修订 3 的“固定排队”）：自动发送在生成中必须跟随输入框默认 Enter 行为，不能写死 queue，也不能破坏手动 Ctrl+Enter。** 核对与实现路径：

- `InputActions.submit()` 只是 `this.submit('queue')`，**不能**代表默认 Enter；默认 Enter 的真实路径在 ui-conversation：`resolveSubmitMode(preferred, running, 'enter', steeringAvailable)` 得到 mode，再由 `keyboard.submit(mode, 'enter')` 提交（`keyboard` 就是 per-session `SessionInput` facade；手动 Ctrl+Enter 走 `accelerated`，得到相反模式；空草稿且可 steer 队列时还会优先 `steerQueue()`）。本插件不注册 Enter/Ctrl+Enter 键盘处理，因此不会破坏它。
- 自动发送改为调用 **同一个 per-session `SessionInput` 的 `submit(mode, 'enter')`**：`ctx.sessions.scope(sessionId)` 取 session 作用域 → `actx.get('conversation').input.for(actx)` 取 facade → `submit(mode, 'enter')`（与 composer keymap 相同的提交事务/裁定/发送路径）；不再调用 `inputActions.submit()`。
- mode 的解析严格照默认 Enter：
  - `running = sessionSnapshot.running === true`；`steeringAvailable = subagent === null || subagent.address.mode === 'continuable'`（与 InputBar 相同；`ctx.sessions.sessionOf(actx).getSnapshot()` 读取）。
  - **不忙或 steering 不可用 → `queue`**（这是 `resolveSubmitMode` 的结果，不是硬编码偏好）。
  - **忙且 steering 可用 → 当前 `ui-conversation.busyEnter` 偏好**（当前 web profile 为 `steer`）：通过 `ctx.configForms.get('ui-conversation').getSnapshot().value.busyEnter` 读取；该 form 与 ui-conversation 的 `ComposerSubmissionPolicy` 同源，变更即时生效。
  - 若忙且 steering 可用、但偏好读不到/不可判定：**跳过自动发送**（文本留在草稿），不猜测、不擅自退回 queue；日志 `console.warn('[voice-enhance] auto-send skipped:', reason)`。
- 设置页文案相应改为：“生成中自动发送遵循输入框默认 Enter 行为（`ui-conversation.busyEnter`：排队或打断当前回答）；手动 Ctrl+Enter 的反向模式不受影响。” 不再出现“固定排队”。
- 验收：`busyEnter=steer` + 生成中 + steering 可用 → 自动发送产生一次 **steer**；`busyEnter=queue` → 一次 queue；空闲或 steering 不可用 → 一次 queue；手动 Ctrl+Enter 仍按原反向模式/`steerQueue` 行为；生成中切换 busyEnter 后下一次自动发送按新值；偏好不可用时无提交、文本在草稿。均只提交一次、不重复。

触发条件（全部满足才发送；否则只插入草稿）：

1. `autoSend` 开启（localStorage，默认 false）。
2. 录制开始时草稿为空：`isBlankText(startDraft) === true` 且 `occurrences.length === 0` 且 `attachmentIds.length === 0`，并且当时 `phase === 'plain'`、`!locked`（称 `emptyAtStart`）。
3. 提交时刻（见 §3.6.2 的“提交边界”）最新已提交的输入快照仍为：`phase === 'plain'`、`attachmentIds.length === 0`、`occurrences.length === 0`、`!locked`，且草稿**正好等于**预期插入结果 `expectedDraft`。
4. `insertText(text, originalSpan)` 返回 `true`（草稿文本/引用自录制开始未变；CAS `draftRev` 成功；附件不参与该 CAS，由条件 3 的提交边界单独检查）。
5. `text` 非空（`!isBlankText(text)`），且 `visibleText(text).trimStart()` **不以 `/` 开头**（否则提交会把识别文本当斜杠命令裁定/执行；必须拒绝自动发送，仅留在草稿）。零宽字符不应绕过该检查。**实施点（修订 5）**：`handleInsert` 用 `core.canScheduleAutoSend`（内部 `isSlashPrefixed`）决定是否排程；`autoSendGate` 用 `isSlashPrefixed(input.draft, expectedDraft)` 再检查一次；两处都基于 `visibleText` + `trimStart`，不是简单 `text[0] === '/'`。
6. 该次录音尚未提交过（`submitted` 标志），且当前组件仍挂载、仍是同一 `sessionId`。

**（B2 的旧“排队”决定已废弃；`resolveSubmitMode` 的默认 Enter 路径与手动反向模式保持原样。）**

#### 3.6.2 最新状态的读取机制（C/B 的 B1/B3：插入后 post-render 提交边界）

现状核对：`InputActions` 没有草稿/附件 getter；`useInput` 是 `SnapshotSelectorHook`（`bindSnapshotSelector` 返回的函数只接收 selector，不暴露 `getSnapshot/subscribe` 给组件），**组件拿不到可同步读取的 store 句柄**。因此不在转写完成回调里读 React ref 来做最终判断——那种 ref 可能仍是旧渲染的值，而 `addAttachments` 不改 `draftRev`（`addAttachments` 只改 `attachmentIds` 并 publish；`insertText` 的 CAS 只覆盖 draft/引用/quote 变化），于是“带附件自动发送”的竞态确实存在。引用/quote 变化会经 `onEditorUpdate` 使 `draftRev++`（`projectionContentChanged` 比较 occurrences/quotes），可被 `insertText` 的 CAS 拦住；附件不能。

**方案：插入后强制一次 React 提交，在 `useLayoutEffect` 里用该次提交的 `useInput` 快照做最终闸门，然后才按默认 Enter 路径提交。** 依据：`useInput` 走 `useSyncExternalStore`，React 保证提交时读到的是 store 的一致快照（变更会触发重渲染，防撕裂）；`useLayoutEffect` 在 DOM 提交后、浏览器绘制/下一个用户事件之前同步执行，其间没有其他 JS 任务可插入。此时读取 session 当前 running/subagent、`ui-conversation.busyEnter`，解析 mode 并调用 `SessionInput.submit(mode,'enter')`；Shell 状态与刚提交的快照一致（`insertText` 的 `publish()` 已同步更新 store）。

**`locked` / `sessionId` 的读取（B 审核 B3）**：`InputState` 里没有 `locked` 和 `sessionId`（只有 `draft/attachmentIds/draftRev/phase/claim/occurrences/queue`）；`locked` 来自槽 owner（`InputBar` 的 `removed || inert || !live || blocked !== undefined`），`sessionId` 来自会话 props。二者在 `finish()` 的 `await transcribe()` 之后可能已过期，**不能用闭包旧值**。设计：用 `useRef` 在每次 render 同步更新 `lockedRef.current = locked`、`sessionIdRef.current = sessionId`、`settingsRef.current = settings`、`mountedRef`；`finish()` 的 `await` 返回后与 `useLayoutEffect` 都读这些 ref（以及本次提交的 `useInput` 快照）。`pendingAutoSend` 里同时记录录制时的 `sessionId`，effect 中再比对 `sessionIdRef.current`。若 `locked` 在转写期间变为 true、会话切换、`autoSend` 被关掉、附件/引用新增，effect 前的 render/ref 或提交快照必有一项反映变化，任一项不满足就不发送、文本留在草稿、清除 `pendingAutoSend`；测试必须覆盖这些变化。若实现时发现 props/ref 与提交快照之间仍有时序缺口，按“宁可只插入不发送”处理，不得放宽条件。

步骤：
1. 录制开始时记录 `startDraft = input.draft`、`span = inputActions.captureInsertion()`，并评估 `emptyAtStart`（条件 2）。若 `emptyAtStart` 且 `autoSend` 可能与本次相关，计算 `expectedDraft = startDraft.slice(0, span.start) + text + startDraft.slice(span.end)` 的前置校验：仅在 `span.start >= 0 && span.end >= span.start && span.end <= startDraft.length` 时允许自动发送（`emptyAtStart` 时没有引用芯片，`startDraft` 与插入坐标同一投影；dev 单测用空白/含空格草稿验证）。
2. 识别成功（非空）后**同步** `insertText(text, span)`。返回 false → 走 §3.5 的 pending/conflict，不进入自动发送。
3. 若 `settings.autoSend && emptyAtStart` 且 `expectedDraft` 可计算，则设置 React 状态 `pendingAutoSend = { token, expectedDraft, sessionId }`（token 为本次录音的唯一 id），同时清空音频；这触发一次重渲染。（若 `autoSend` 关闭或 `emptyAtStart` 为 false，不设置，直接 idle 收尾，insertion 已发生。）
4. 该次渲染提交后，`useLayoutEffect` 读取**已提交的** `input`（`useInput` 返回值）、`lockedRef.current`、`sessionIdRef.current`、`settingsRef.current` 与 `mountedRef`：
   - 只有 `pendingAutoSend` 的 `token` 仍匹配、`mountedRef.current` 为真、`sessionIdRef.current === pending.sessionId`、`settingsRef.current.autoSend` 仍为 true、`lockedRef.current === false`、`input.phase === 'plain'`、`input.attachmentIds.length === 0`、`input.occurrences.length === 0`、`input.draft === expectedDraft`、`!submitted` **全部成立**，才设置 `submitted = true` 并调用一次 `runtime.submitAutoSend(rec)`。该函数：先解析 `actx = ctx.sessions.scope(sessionId)`、`conversation.input.for(actx)`、`sessionSnapshot`；`running` 且 `steeringAvailable` 时读取 `busyEnter`（缺失则返回 `{ok:false}` **不提交**，文本留草稿）；`mode = defaultEnterMode({running, steeringAvailable, preferred})`；最后 `SessionInput.submit(mode,'enter')`。`running` 由 session 快照读取，`steeringAvailable = subagent === null || subagent.address.mode === 'continuable'`，与 InputBar 相同。
   - 任一不成立：清除 `pendingAutoSend`，**不提交、不重试、不等待**，并把 phase 置回 `idle`（不能停在 `transcribing`；文本留在草稿，若用户改过草稿则是用户改后的文本+可能的插入文本，绝不由本插件提交）；若 `input.draft !== expectedDraft` 说明插入后被编辑/规范化，安全地不发送。
   - 无论通过与否，`pendingAutoSend` 处理一次后清空；不会在后续渲染/定时器里再次尝试。effect 必须在所有分支（包括提前 return）把 phase 收回 `idle` 并上报 `onActiveChange(false)`。
5. **竞态覆盖（对应 C 的 4 个用例）**：
   - 转写中新增附件（`addAttachments` 不改 `draftRev`，`insertText` 仍可能 true）：附件在 effect 前的某次 store 更新后，提交渲染的 `useInput` 会包含非空 `attachmentIds`；effect 失败 → 不发送，文本留在草稿（带附件，未发送）。测试用 mock 在识别结果返回前调用真实附件添加或注入输入状态。
   - 转写中插入引用 chip：`onEditorUpdate` 使 `draftRev++`（occurrences 变化）；`insertText` 返回 false → pending/conflict，不发送；音频清空。
   - 转写中按 Enter/点发送（草稿进入 `sending`）：`draftRev`/`phase` 改变；`insertText` 失败 → pending/conflict，不发送；若只是空草稿按 Enter（no-op），草稿仍为空、`insertText` 可成功，后续按正常边界判定，空草稿不会产生用户消息。
   - 识别完成瞬间用户连按 Enter/点发送：若 Enter 在 effect 之前被处理，`phase` 非 plain 或 `draft` 已变 → effect 不发送（若草稿已被用户发送，`insertText` 也可能失败）；若 Enter 在 effect 之后，`submit()` 已把 `phase` 置为非 plain，第二次按 Enter 被提交机忽略。任一交错最多一条消息。E2E 用可控延迟和 race 脚本验证。
6. `submit()` 为 no-op 的可观察结果：草稿保留（文本仍在草稿），会话不新增消息，`submit()` 只被调用一次，之后不再重试。这不算失败，也不回滚插入。

伪代码：

```
async function finish() {
  const audio = await capture.stop(limit)          // WAV；失败路径按官方
  try {
    const result = await transcribeOnce(audio)     // 固定 providerId/language
    if (!result.ok) { fail(result); return }       // 保留 audio
    const text = result.value.text
    if (isBlankText(text)) { failEmpty(); return } // 保留 audio；不插入不提交
    if (!inputActions.insertText(text, span)) {    // 录制开始时的 span（CAS）
      pending = text; clearAudio(); feedback(conflict); return
    }
    clearAudio()
    if (settings.autoSend && emptyAtStart && expectedDraftUsable(startDraft, span)) {
      setPendingAutoSend({ token, expectedDraft: composeExpected(startDraft, span, text), sessionId })
    } else { setPhase('idle') }
  } catch (e) { fail(e) }                          // 保留 audio
}

useLayoutEffect(() => {
  if (pendingAutoSend === null) return
  const p = pendingAutoSend
  setPendingAutoSend(null)                    // 一次处理，永不重试
  const settle = () => setPhase('idle')       // 所有分支都必须回 idle
  if (p.token !== currentToken || p.sessionId !== sessionIdRef.current || !mountedRef.current) { settle(); return }
  if (!settingsRef.current.autoSend || lockedRef.current || submitted) { settle(); return }
  const i = committedInput                    // 本次提交的 useInput 快照
  if (i.phase !== 'plain' || i.attachmentIds.length !== 0 || i.occurrences.length !== 0) { settle(); return }
  if (i.draft !== p.expectedDraft) { settle(); return }   // 插入后被编辑或规范化
  submitted = true
  runtime.submitAutoSend(rec)                 // SessionInput.submit(mode,'enter'); mode 按默认 Enter 解析
  settle()
}, [pendingAutoSend, committedInput])
```

说明：`expectedDraft` 的精确相等是安全闸门；若官方编辑器对插入文本做了规范化（例如去掉某种占位符）导致正常场景也失配，应在 dev 中定位并让 `composeExpected` 精确模拟插入规则，**不得**改成“只要非空就发送”。`submitted` 是本次录音的闭包/ref 标志，只置位一次；`token`/`generation` 在取消、切会话、卸载、重录时递增，确保过期回调/effect 不会提交。

#### 3.6.3 去重与不发送的情况

- 不等待提交结果、不做提交重试；`submit()` 是 no-op 时也不重试，文本留在草稿/发送流程自行处理。
- 无论 `submit()` 是否实际发出，只调用一次；`insertText` 失败时不会进入提交路径，因此不会出现“识别成功但未插入却发送”。
- 重复点击/回车不会重复发送：提交后 `phase` 非 plain，后续 `submit()` 被提交机忽略；成功瞬间连按 Enter、转写中已点发送、自动发送后再点发送均由 §3.6.2 的边界与提交机双重拦截。测试要覆盖：双击重试、成功瞬间连按 Enter、转写中用户已点 Send、自动发送后再点发送。
- 自动发送被拒绝/`submit()` no-op 时不自动重试、不清空草稿。
- 不自动发送的其他情况：草稿原本非空；有附件/引用；识别文本为空/仅空白；识别文本（去零宽后）以 `/` 开头；`locked`；`insertText` 失败；`autoSend` 关闭。**生成中仍会按默认 Enter 语义自动提交**（B2 修订 4）：空闲/不能 steer 时为 queue，运行中且可 steer 时按 `ui-conversation.busyEnter`（当前 web 为 steer）→ `SessionInput.submit(mode,'enter')`；若忙时偏好读不到则**跳过自动发送**（文本留草稿），不退化为 queue。

### 3.7 音频生命周期与隐私

- 仅浏览器**内存**：`Recording` 的 WAV 字节/重试 base64 不写 localStorage、IndexedDB、文件或日志；不上传到非官方语音入口。音频只经官方 `speech` Remote（已有鉴权/取消机制）发往 Host，再由所选 provider 处理（Host 本地 provider 不出 Host；云 provider 出网，由官方语音设置页标明）。
- 结束点：成功插入、插入冲突（识别已成功）、取消、新录、会话切换、页面刷新/关闭、组件卸载、插件停用、`RETAIN_TTL_MS` 过期 → 清除音频/待发送内容并 abort 进行中的请求。过期进入 `feedback:expired` 行（只可“重新录音”/✕），不保留旧音频，也不会用旧音频再发请求（详见 §3.5）。
- 失败反馈期间保留音频属于本次需求（为了重试），UI 要有“重试识别 / 重新录音 / ✕”三个明确出口；状态文本/提示里说明“录音仅保留在此页面，用于重试；切换会话/刷新会清除”。
- 不把音频或识别原文写入日志；错误提示只展示分类文案；调试日志不打印 base64/文本。
- 麦克风权限/安全上下文：与官方相同（HTTPS 或 localhost；HTTP 局域网 IP 不可用）；`getUserMedia` 约束照官方（回声消除+降噪，可后续加设备选择）。
- **可观测性（B6）**：仅测试构建暴露只读探针 `window.__voiceEnhanceTest`（生产构建不定义、不读取），字段限定 `{ phase, hasAudio, audioBytes, attempt, pendingAutoSend, submitted, retainedForMs }`，不暴露音频/base64/识别文本/草稿。`getUserMedia` 调用次数、音轨 `readyState`、请求哈希由 Playwright 初始化脚本与 mock ASR provider 记录；mock 只记录 WAV 的 SHA-256/长度、providerId、language、请求序号，不记录音频/base64。

### 3.8 设置与持久化

- 存储：`localStorage['dsh-voice-enhance.settings.v1']`，JSON：`{ "autoSend": false }`（后续扩展保留字段）。按浏览器/设备生效，不跨设备同步；读取失败/不可用时用默认值并禁用写入不报错。**默认 `autoSend: false`**。
- 设置卡：在官方插件详情页之外，本插件 bundle 的详情页里注册 `plugins.bundle.config`（key 为本插件包名）：
  - 开关“识别成功后自动发送”，说明“仅在草稿原本为空、无附件/引用、且识别文本不是斜杠命令时发送；默认关闭；**生成中自动发送遵循输入框默认 Enter 行为（ui-conversation.busyEnter：排队或打断当前回答）；手动 Ctrl+Enter 的反向模式不受影响**”。（B2 修订 4：不得写死 queue。）
  - 链接/按钮“打开语音输入设置”→ `pluginNavigation.openBundle('@deepseek-ai/dsh-experimental-voice-input-bundle')`，用于切换 ASR provider/语言、准备 SenseVoice 等；
  - 说明音频仅内存保留、重试规则、单麦克风（本插件接管官方按钮）。
- `autoSend` 的关闭是“默认安全”：首次安装不会自动发消息。用户明确打开后才生效；转写/重试期间用户关闭 `autoSend`，提交边界的 effect 读到最新设置后不提交（只留草稿）；UI 不提供录音中的开关。
- 不新增 Host 配置 schema（MVP）；如后续要做跨设备/管理员策略，再改为 Host 插件 Config + Remote（会扩大改动面）。
- **保留期不是设置项**：`RETAIN_TTL_MS` 生产固定 10 分钟；仅测试构建（`__VOICE_ENHANCE_TEST__`）可通过 `window.__voiceEnhanceTest.ttlMs` 覆盖，用于 E2E 在数秒内验证过期。测试报告必须注明使用了测试值；生产不读取该全局。

### 3.9 错误、超时与边界清单

| 场景 | 行为 |
|---|---|
| provider 返回失败码 | 保留音频，显示对应分类文案（与官方相同的 code 集合），提供重试/重录/丢弃；不自动重试。本期只有官方 provider，**无跨 provider 回退按钮**（下一期云 provider 的 B7 回退见 §3.10.3，本期 out of scope） |
| 云 provider 重试（**下一期，out of scope**） | 向同一云 provider 重发同一 WAV，固定 providerId/language；每次手动一次、单独计费；转写中禁用按钮；取消 abort；失败/成功行为同上。本期不交付云 provider，无此路径 |
| 回退到官方 provider（**下一期，out of scope**） | B7 未拍板且本期不适用；下一期如交付云 provider 再按 §3.10.3 定目标与按钮（必须显示真实目标名）。本期无此按钮/请求 |
| 云 provider key 缺失/错误/额度不足（**下一期，out of scope**） | 下一期按 B8 契约；本期不交付云 provider。官方 DeepSeek 的现有登录/Key 错误仍按官方 `sign-in-required`/`api-key-invalid` 等分类处理 |
| 空识别文本/仅空白/零宽字符 | 按 §3.5 的 `isBlankText`（去零宽/格式字符后 trim）判定为空：**不插入、不提交**，保留音频，提示“未识别到语音”，可重试/重录 |
| Remote 断线/不可用 | 保留音频（若已录完）或取消录音；显示错误，重试可用性取决于后续重连；麦克风按钮在 catalog 不可用/未连接时引导去官方设置 |
| 音频超过 `maxAudioBytes` | `stop` 后先检查，提示失败；不发送；丢弃音频（无法用超限音频重试） |
| 草稿在转写中被编辑/提交 | `insertText` 返回 false → pending + conflict；不发送；用户点“插入”用新插入点；音频清空 |
| 用户转写中按 Enter 发送了草稿 | 草稿 phase 变 sending，插入失败 → pending/conflict；不自动发送；无重复消息 |
| 草稿原本非空 | 正常插入，不自动发送 |
| 录音期间新增附件 | 附件不改 `draftRev`，`insertText` 可能仍成功；由 §3.6.2 提交边界的已提交快照检查 `attachmentIds`，非空则不发送，文本留在草稿（带附件）。转写中或提交边界前均相同 |
| 录音/转写期间插入引用 chip | 插入引用使 `occurrences`/`draftRev` 变化；`insertText` CAS 失败 → pending/conflict，不发送；音频在识别成功后清空 |
| 提交边界渲染前草稿被编辑/提交 | effect 读到 `draft !== expectedDraft` 或 `phase !== 'plain'`/`locked` → 不发送、不重试；文本按用户编辑后的状态留在草稿 |
| 识别文本以 `/` 开头（含前面有零宽字符） | 正常插入，不自动发送（`visibleText(text).trimStart().startsWith('/')` 时拒绝；防止命令执行/被当消息直发） |
| 识别文本含换行、`@`、Markdown | 原样插入；`insertText` 本身会去掉引用占位符（官方实现），不自动发送的条件不受影响（`@` 不是引用芯片，只是文本） |
| 双击重试/停止 | 以 `attemptingRef` 防重入；只处理第一次 |
| 请求期间取消/切会话/卸载 | abort，忽略迟到结果，不插入 |
| 录音中 blur/页面隐藏 | 取消并丢弃（与官方一致） |
| 转写/反馈中页面隐藏 | 不取消；回来仍可重试/看结果 |
| 插件被停用/卸载 | 官方组件恢复；音频/请求随组件卸载清理 |
| 官方 UI 未启用/被别家更低 priority 抢占 | 本插件不激活或不在渲染中；README 说明依赖；不注册第二个入口 |

### 3.10 ASR provider 选择与中英混合候选（**v0.1.0 历史：下一期、本期 out of scope；v0.2.0 已按修订 6 纳入 Qwen3-ASR Flash 主插件集成，见 `docs/CLOUD-ASR.md`**）

> **范围声明（lead 2026-12-26 拍板）**：本期只交付主插件（重试 + 自动发送），**不交付任何云 ASR provider**；本节全部为下一期调研/设计参考，**不进入本期验收、不计入本期工作量**。下一期的触发条件是用户对 DeepSeek 官方 ASR / SenseVoice 质量得出结论并决定是否换模型。B7（回退目标）与 B8（无 key 契约）均属下一期，**本期不适用**。

**本节结论顺序（按最新证据更新）**：官方 DeepSeek ASR / 本地 SenseVoice 仍是默认与回退，**不设任何第三方云 provider 为默认**；按 lead 转述的社区混合评测小样本（2026-12-26，**小样本、未独立复核**），**腾讯混元 3.0、讯飞语音听写（中英）V2.0 优于 Qwen3-ASR-Flash**。因此 **Qwen3-Flash 保留为候选，但不作为首选/默认**；如要交付第一个云 provider，优先评估 **讯飞 V2.0** 与 **腾讯混元 3.0**（取决于账号、API 文档与接入成本确认），Qwen 作为低成本候选/后续补充。**当前没有任何云 provider 已实现或交付**；本节是 provider 接入契约与候选评估。

#### 3.10.1 接入方式与交付边界

- **不改官方 provider。** 新增独立 Host-only bundle（如 `dsh-voice-asr-iflytek`、`dsh-voice-asr-tencent`、`dsh-voice-asr-qwen` 之一或多个，按拍板交付）。**Host 模块级声明 `export const inject = ['speechToText']`**（B 审核 B4；参照 `dsh-speech-to-text-deepseek/src/index.ts:21-22`），`apply(ctx, config)` 内 `ctx.effect(() => ctx.speechToText.register({ info, preparation, transcribe }), '...')`；注册返回的 disposer 由 effect 管理。这样即使 provider bundle 先于 `speech-to-text` 插件加载，Cordis 也会等待服务就绪，不会访问未定义的 `ctx.speechToText`；不得在未声明 inject 时直接 `ctx.speechToText.register(...)`。provider 信息在官方 `catalog/follow` 中自动出现，官方语音设置页可选择/设为默认；本插件与官方麦克风（影子前）都通过官方 `speech` Remote 使用；重试固定 providerId/language 的机制对它同样生效。**不在主插件内注册 provider**，provider 是独立包，可单独安装/停用/回滚。
- 命名：providerId 唯一且不要用 `auto`（官方保留）；候选：`iflytek-zh-en`、`tencent-hunyuan-asr`、`qwen3-asr`。**不做本地新 provider**（本地 Qwen3-ASR 安装已暂停；SenseVoice 是官方现有本地回退）。多个插件注册同一 id 会抛错；README 写明不要与同类插件同时装。
- 能力声明：`languages` 必须包含 `'auto'`。**中英混合 provider 建议只声明 `['auto']`**，这样官方 `resolve()` 永远传 `auto`，不会把用户保存的 `zh` 传给“混合语种不要指定 language”的服务（Qwen 文档明确如此；讯飞/腾讯 API 的语言/引擎字段需按其文档确认【待确认】）。代价是官方语言菜单不会给该 provider 单列 zh/en，符合自动识别定位。
- 错误映射：按各厂商响应分类为官方 `SpeechFailureCode`：认证失败→`api-key-invalid`、余额/额度→`quota-exceeded`、请求超时→`timeout`、429/限流→`rate-limited`、5xx/网络→`service-unavailable`/`service-error`、音频无效→`invalid-audio`；抛出 `SpeechTranscriptionError(code, message, { cause })`；不要吞掉 `AbortSignal`，取消应尽快中止 fetch/WebSocket 并清理定时器。日志不打印音频/base64/key。具体状态码到 code 的映射在 provider 实现时按各官方文档写单测（Qwen 的 HTTP 映射已核对；讯飞/腾讯【待确认】）。
- 密钥：各 provider 读各自环境变量（Qwen：`DASHSCOPE_API_KEY`；讯飞：AppID/APIKey/APISecret，如 `IFLYTEK_APP_ID`/`IFLYTEK_API_KEY`/`IFLYTEK_API_SECRET`；腾讯云：`TENCENTCLOUD_SECRET_ID`/`TENCENTCLOUD_SECRET_KEY` 等），或 config 指定环境变量名。**key 只在 Host 读取**，不在浏览器/日志暴露，不写进前端 bundle、不写入仓库。MVP 用环境变量；后续可接 DSH 凭据服务，非本期。
- **无 key 的 preparation 契约（B8；下一期适用，本期 out of scope，尚未拍板）**：可选 (a) 或 (b)，见 §3.10.3；两种都不得把“没配 key”映射成官方 `unavailable`（其唯一 reason `sign-in-required` 会被官方 UI 显示成“登录 DeepSeek”）。
- 配置（Host Config，按 provider 分别定义）：`providerId`、`model`/引擎、`baseUrl`（按官方文档；若需 workspace/region 专属域名则覆盖；实现前必须固定确切默认值并写进配置文档）、`apiKeyEnv`（或凭据引用）、`timeoutMs`（建议 30–45s）、`maxRequestBytes`，以及厂商的热词/上下文参数（见下）。定义 `Config` schema（至少含上述字段，默认值/范围明确）；provider 包自身也需 `package.json` 的展示元数据、`locale`、`icon`、`files`、`engines.dsh`（按 DSH 文档与已测版本，例如 `^0.3.0-rc.4`；当前 prerelease 下 `>=0.3.0-rc.4 <0.4.0-0` 也需实测，最终按 `references/dsh-version.md`）。**环境变量注意**：web/桌面启动方式可能不继承交互 shell 的环境变量；实现阶段必须确认 key 的真实可用路径（`apiKeyEnv` 指向已注入的环境变量，或改用 DSH 凭据服务），并写进 provider 文档；严禁把 key 写入前端 bundle、日志或错误消息。**Qwen 接入草图（仅候选示例）**：`POST {baseUrl}/chat/completions`，`Authorization: Bearer <key>`，`model: qwen3-asr-flash`，`messages`：可选 system 上下文 + `{role:'user', content:[{type:'input_audio', input_audio:{data:'data:audio/wav;base64,...'}}]}`，`stream:false`，顶层 `asr_options:{ enable_itn: true }`（混合语种不传 language）；解析 `choices[0].message.content`；`audioSeconds` 由 WAV 长度计算。**讯飞 V2.0 / 腾讯混元 3.0 的请求/鉴权/响应细节本次未核对，标【待确认】**；实现前须按官方文档补全并写映射测试，不能照抄 Qwen 草图。

**上下文/热词偏置**：各厂商能力不同：Qwen3-ASR-Flash 用 system message 传背景/实体词表（官方文档定位为上下文 Context，不是角色提示）；讯飞 V2.0 官网列出应用级热词/会话热词/上下文；腾讯混元 3.0 的热词/上下文参数【待确认】。本项目的做法：provider 配置一个**静态、可关**的 `context`/词表（默认示例：“dsh agent、dsh、DeepSeek Harness、DSH、MCP、plugin、commit、PR”等产品术语，用户可编辑，长度按厂商限制截断），并记录是否实际提升了术语命中；**默认不把当前草稿/会话文本发给云 ASR**（避免隐私外泄）；如要做“上下文取自草稿”，必须显式开启并说明会发给云厂商。上下文能否真正降低“dsh agent”错误必须用样例 A/B 验证。

#### 3.10.2 云端候选对比与建议（核对截至 2026-12-26；价格以官网为准）

| 候选 | 中英混合/语言 | 热词/上下文偏置 | 延迟（参考） | 价格 | 隐私/部署 | 接入与结论 |
|---|---|---|---|---|---|---|
| **讯飞语音听写（中英）V2.0** | 官网宣传“中英混合也能自然记录”“202 种方言自动识别”；**社区混合评测小样本优于 Qwen3 Flash**【小样本/未独立复核】 | 应用级热词、会话热词、上下文信息（官网） | 流式；延迟【待确认】 | 按小时/套餐，官网有价格（本次未逐项核对）【待确认】 | 云（讯飞）；key 存 Host | **优先候选之一**：若账号/套餐可得且能接受自有 WebSocket 鉴权接入，建议先做 A/B；接入工作量高于 Qwen；协议细节【待确认】 |
| **腾讯混元 3.0（腾讯云 ASR）** | **社区混合评测小样本优于 Qwen3 Flash**【小样本/未独立复核】；中英混合与具体引擎/模型相关，官方细节【待确认】 | 热词/自学习等（需按具体 API 核对）【待确认】 | — | 按量计费【待确认】 | 云（腾讯）；key 存 Host | **优先候选之一**：先确认腾讯云账号、混元 3.0 的 API/鉴权/计费与热词参数；本次未核对，不能直接承诺接入量 |
| **Qwen3-ASR-Flash（阿里云百炼）** | 官方 API 文档：含多语种（中英日韩等）时不要指定 language；同族开源说明支持 30 语言 + 22 方言；中英混说实际效果**社区小样本不如讯飞 V2/腾讯混元 3.0**，需自测 | 支持 system message 上下文/实体词表；ITN | 非流式；10s 延迟【待实测】 | 中国大陆约 0.00022 元/秒（≈¥0.79/小时；10s≈¥0.0022）；国际区口径不一【待确认】 | 云（阿里云）；key 存 Host | **候选，不作为首选/默认**：OpenAI 兼容、接入最简单，适合做 provider 机制打通或作为后续补充；是否设默认必须由用户拍板且经 A/B |
| 火山引擎豆包语音识别 | 官网宣传“中英文混合识别” | 热词/上下文（官网宣传） | 流式/非流式，未给统一值【待确认】 | 有计费/免费额度【待确认】 | 云（火山） | 备选；自有签名协议；本次未评估 |
| DeepSeek 官方 ASR（现状） | 官方 provider 只声明 `auto`，按服务自动识别；对“中文为主夹英文术语”一般，是用户当前痛点来源 | 无用户可配热词/上下文（官方 provider 仅 auto；DeepSeek `/v1/tools/asr` 是否支持额外提示未暴露）【待确认】 | 云端，未知 | 按 DeepSeek 账号/Key 计费 | 云（DeepSeek） | **保留为默认 + 官方回退**；不改 provider 与默认顺序 |
| SenseVoice-Small（官方本地） | 中文/英文/粤语/日/韩等；中文强、速度快；中英混说术语一般（用户反馈）；无热词 | 官方 package 无 hotword 配置 | 本地 CPU 快 | 免费；约 230–242MB 模型 | 本地 Host | **保留为官方本地回退/隐私兜底**；本次不新增本地模型 |
| Google Chirp 2 | 多语种；中英混说无公开专项证据 | 短语/词表适配（中文支持【待确认】） | 云；国内网络/账号门槛高 | 按分钟【待确认】 | 云（Google） | 不推荐：国内可用性差、混合场景无优势证据 |
| Whisper large-v3 / turbo | 多语种；中英混说一般，易在噪声/短音频上幻觉 | 通过 prompt 偏置，弱于专用上下文 | — | 云 API 按量或本地免费 | 云/本地 | 不推荐 |
| Qwen3-ASR 开源 / Fun-ASR 本地 | 需自行部署 | 取决于推理框架 | 本机 4GB 显存：1.7B 大概率不可行 | 免费但需硬件/运维 | 本地 | **已按用户决定暂停/不纳入**；不进入工作量 |

**推荐**：

1. **官方 ASR 保持默认/回退**：不修改 `speech-to-text` 的 `defaultProvider: auto` 与 `autoOrder: [deepseek-asr, sensevoice-local]`；不替换 DeepSeek provider；不把任何云 provider 设为默认。用户不装新 provider 时，重试、自动发送照常工作。本期**不提供**跨 provider 回退按钮；下一期若交付云 provider 再按 B7 设计。
2. **（下一期）若交付云 provider，首选顺序（基于现有证据，待 lead 确认账号与接入条件）**：**讯飞 V2.0** 与 **腾讯混元 3.0** 优于 Qwen3 Flash，优先对这两家做 A/B 与接入评估；其中讯飞的中英混合/热词/上下文文档较明确，腾讯混元的 API 细节需先核对。**Qwen3-Flash 保留为候选**（接入最简单、成本低，但不作为默认/首选；可作为后续补充或快速打通 provider 机制）。
3. **（下一期）不预设交付哪一个**：provider 是可选独立包。**lead 已拍板本期不交付云 provider**；下一期再按账号/key 与用户对 DeepSeek/SenseVoice 质量的结论决定是否做、做哪家。
4. **不做本地新 provider**；不推荐 Google/Whisper/本地 Fun-ASR。

**A/B 验证集（建议 15–20 条，各 5–120s）**：纯中文技术口语；中文为主夹 `dsh agent` / `dsh` / `DeepSeek Harness` / `MCP` / `plugin` / `commit` / `PR`；英文为主夹中文；数字/缩写；安静与带噪各半。候选至少包含：DeepSeek、SenseVoice、讯飞 V2.0、腾讯混元 3.0、Qwen3 Flash（以及火山如可得）。指标：术语命中率、整体 CER、首字延迟、失败率、每次成本。通过线：混合集的 `dsh agent` 与 `dsh` 命中率明显高于 SenseVoice/DeepSeek，纯中文 CER 不劣化超过 1–2 个百分点；**社区小样本只用于排序候选，不替代本项目自测**，未自测不设为默认。当前未做真实 A/B。

#### 3.10.3 云 provider 下，重试、回退与自动发送如何配合

- **默认与选择**：官方 `auto` 仍先走 `deepseek-asr`，不可用时才到 `sensevoice-local`；讯飞/腾讯/Qwen 是显式选择（官方语音设置里切换），不改变官方默认顺序。用户在官方设置里选中云 provider 后，本插件从 `catalog.selection` 读到并在新录音中固定使用它。**没有 key 时该 provider 是否可选/能否录音由 B8 契约决定**。
- **同段音频重试**：录制开始固定 `providerId/language/span/startDraft/emptyAtStart`；失败后保留音频；点“重试识别”仍向**同一个云 provider** 重发同一份 WAV（同一哈希）。每个云请求计费一次；所以只有**用户手动**重试，**不自动重试、不并行重试**；转写中按钮禁用；X 取消会 abort 请求，若服务端已受理是否计费由厂商规则决定，UI 不承诺免费。`cloud` 标记来自 provider 的 `location === 'cloud'`，转写状态显示“云端识别中”。重试不调用 `getUserMedia`。
- **失败分类**：可重试类（`rate-limited`、`timeout`、`service-error`、`service-unavailable`、provider 网络错误）→ 主按钮“重试识别”（同一 provider、同段音频），可多次手动重试；配置/额度类（`api-key-invalid`、`sign-in-required`、`quota-exceeded`）→ 重试仍可用，但主导航应是修正设置或官方回退（见下）。
- **回退目标与 `autoOrder`（B7；下一期适用，本期 out of scope，尚未拍板）**：客户端 `SpeechCatalog` 只有 `providers` 和 `selection`，**读不到 `autoOrder`**，所以“固定 `deepseek-asr`→`sensevoice-local`”只是启发式，可能与用户自定义自动顺序/显式选择矛盾。下一期可选（沿用 v2 方案，等下一期拍板）：
  - **(a) 固定启发式**：`deepseek-asr` 优先，否则 `sensevoice-local`；按钮文字必须显示实际目标名（如“用 DeepSeek 识别重试”或“用 SenseVoice 重试”），不能只写“改用官方识别”。实现最简；自定义 autoOrder/显式 SenseVoice 时可能与用户意图不一致。
  - **(b) 显式优先 + auto 启发式（推荐）**：若 `selection.mode === 'explicit'` 且选中者是官方 provider，则回退目标用它；若 `selection.mode === 'auto'`（或显式选的是非官方 provider），按 `deepseek-asr`→`sensevoice-local` 中第一个 `canRecord` 的；按钮文字显示目标名。比 (a) 更尊重显式选择；`auto` 下仍是启发式（无 `autoOrder`）。
  - **(c) 让用户选**：在可录制的官方 provider 中弹菜单选目标（1–2 项）；最准确，但多一次交互/UI 状态；`auto` 下同样需要默认排序。
  - 共同规则（下一期适用，本期 out of scope）：录制 provider 本身是官方 provider 时不显示回退按钮；没有可录制官方 provider 时按钮隐藏并显示“打开语音输入设置”；回退必须用户点击，**不静默发送给第二个厂商**；点击后用同一 WAV、同一 `span`、显式 `providerId` 重发一次；成功后按 §3.6 判定是否自动发送；再次失败保留音频。测试矩阵见 §4.10（本期标为不适用，下一期再启用）。
- **新 provider 无 key 的展示（B8；下一期适用，本期 out of scope，尚未拍板）**：
  - **(a) `preparation: failed` + 明确 message（推荐）**：无 key 时 `canRecord=false`；官方设置页显示失败原因“需配置 `DASHSCOPE_API_KEY`/讯飞凭据/腾讯云凭据（配置后重启 DSH）”，并可重试检查；点击麦克风引导去官方语音设置页，**不发起录音/请求**；不误显示“登录 DeepSeek”（只用 `failed`，不用 `unavailable`）。优点：不浪费录音；缺点：首次配置前用户不能“先录了再报错”，需要在设置里配好 key；需要确认官方 UI 的 `failed` 文案能显示我们的 message。
  - **(b) 始终 `ready`，录制后返回 `api-key-invalid`**：实现简单；用户录完才发现没配 key，但音频保留，可重试/回退；官方设置页不会提前显示失败原因，只能靠错误文案提示。需确保错误文案不泄露 key、不误报登录。
  - 无论 (a)/(b)：未配置 key 的 provider **绝不能被自动选为默认**（官方 `autoOrder` 不含它；`catalog.selection` 必须仍是官方 provider）；测试断言 profile 的 `defaultProvider/autoOrder` 未被改动。若用户显式选了无 key 的 provider，按所选方案表现。
- **自动发送**：自动发送只取决于“识别成功 + 插入成功 + §3.6.2 提交边界条件”，与 provider 是本地还是云无关；云延迟更长，期间输入框保持可编辑：用户若编辑/发送，`insertText` 的 CAS 或提交边界失败 → pending/冲突或留在草稿、不自动发送；用户不动且条件满足，云识别成功后走一次默认 Enter 提交（`SessionInput.submit(mode,'enter')`，按 `busyEnter`/running/steering 解析）。失败/超时/回退失败都不会触发自动发送。重试或回退成功后的提交仍用**原始录制**的 `emptyAtStart` 与提交边界状态判定，并受“一次录音最多一次提交”约束。
- **超时**：云 provider 的 `timeoutMs` 建议 30–45s（各厂商协议要求另定；Qwen 默认 30s）。超时 → `timeout` 失败 → 保留音频，可重试/回退；UI 不设更短的客户端超时。用户在转写中取消即 abort；若本地网络断开，Remote 报错 → 同样保留音频可重试。
- **隐私**：音频出网到所选云厂商；本插件不把草稿/会话文本发给云 provider（静态热词/`context` 除外，且可关）；切换 provider 回退必须用户点击。官方语音设置页的 provider 位置标记（云/本地）与计费提示仍然有效；设置卡显示当前 provider 及“云端/本地”。

---

## 4. 验收标准（C/B 审核用，已并入 B1/B3/B4/B6 与 B 审核项）

> “清除音频”在 JS 中只能释放引用并让 GC 回收，**不承诺安全擦除物理内存**；验收只断言“不再保留引用、不再发出旧音频请求”，文案写“不再保留/已丢弃”，不写“彻底删除内存”。

**功能**

1. **入口与注册（B 审核 B1、C 的禁用/卸载时机）**
   - 单测：`slots.register` 只出现在 `ctx.slots.inject` 的回调里（activity 与 `plugins.bundle.config` 都是）；activity 的 `priority=-1`、name、locale 正确；owner 槽移除/重新声明时登记自动撤销/重装；不直接 `ctx.remote.$mount`。
   - dev：官方语音 bundle + 官方客户端插件 + 本插件启用时，DOM 只有本插件麦克风（`[data-voice-enhance]` 恰 1 个，`[data-voice-activity]` 0 个）；官方设置/准备页仍可打开并生效；页面无 `slot entry crashed`/模块加载错误。
   - **停用**（不刷新页面）→ 官方麦克风恢复；**卸载**（刷新页面后）→ 官方恢复；记录实际生效时机。若平台要求刷新才能停用恢复，报告中如实记录并调整本项为“停用并刷新后恢复”，不承诺即时。
   - 同一 priority 的第三方占用：注册异常被捕获、不导致整页崩溃，官方麦克风仍可用（诊断信息可见）；README 说明“更低 priority 的第三方会静默占优”。
2. **失败重试与“不重新开麦”（B6 可量化）**
   - mock ASR：`rate-limited`/`timeout`/`service-error` 各失败一次后第 4 次成功；每次请求的 WAV **SHA-256/字节长度与首次相同**（base64 相等）、`providerId`/`language` 相同、`span` 相同；连续失败 3 次后仍可重试；不点击就没有重试请求。
   - Playwright 包装 `navigator.mediaDevices.getUserMedia` 计数：首次录音后，全部重试（含 4 次）期间调用次数**不再增加**；只有点“重新录音”/过期后“重新录音”/新录音才 +1。录音停止后所有采集音轨 `readyState === 'ended'`；重试开始后无 live 音轨。
3. **重录/丢弃/残留（B6）**
   - “重新录音”：`getUserMedia` +1，新 WAV 哈希不同，旧 `span` 被新快照替代；旧音频不可再重试。
   - ✕/切会话/卸载/刷新：此后无新 `transcribe` 请求；延迟的 mock 结果不触发 `insertText`/`submit`；探针 `hasAudio=false`、`audioBytes=0`；所有采集音轨 ended。切会话后无迟到插入/提交。
4. **自动发送默认关闭**：新装 `autoSend=false`；localStorage 缺省、损坏 JSON、`localStorage` 抛错时都按 false 处理且功能可用；识别成功只插入，不提交。
5. **自动发送条件与四个竞态（C 的 B1、B 审核 B3）**——全部用可控 mock/真实输入状态验证提交数：
   - 正例：开启 + 草稿原本为空（仅空白也可）+ 无附件/引用 + 普通文本 + 插入成功 + 提交边界快照满足 → `submit` 恰 1 次、会话恰多 1 条消息、内容为识别文本、草稿清空；无重复（双击重试、成功后连按 Enter、快速点发送、自动发送后再按 Enter）。
   - 反例（均 `submit` 0 次，文本留在草稿或进入 pending/冲突）：草稿原本非空；有附件；有引用 chip；草稿在转写中被编辑；用户已发送（`sending`）；识别文本以 `/` 开头（含去零宽后）；`insertText` 返回 false；`input.draft !== expectedDraft`；`locked` 变 true；切会话；`autoSend` 在转写中关闭。
   - **斜杠回归（C 实测阻塞 bug；autoSend 开、空草稿、mock 返回以下文本）**：`/A`、`  /A`（空格+/A）、`\u200B/A`（零宽+/A）、`\u3000/A`（全角空格+/A）→ 文本正常插入草稿；**草稿保留完整文本未被清空；会话无新消息、无生成/steer/queue 触发；不调用提交；探针最终 `phase=idle` 且无自动发送**；不出现 `pendingAutoSend` 的提交路径。对照：普通文本（如 `hello dsh agent` 或 `A /B`，斜杠不在开头）仍自动发送一次。手动在草稿中按 Enter/Ctrl+Enter 的原有 slash 处理保持不变。
   - **4 个竞态**：① 转写中新增附件（且在结果完成前刚新增、尚未重渲染）；② 转写中插入引用 chip；③ 转写中按 Enter/点发送（草稿进入 sending）；④ 识别完成瞬间用户连按 Enter/点发送。期望均为不重复发送，至多一条消息；附件竞态由“提交渲染后的 `useInput` 快照”捕获（见 §3.6.2）。
   - `submit()` 为 no-op：草稿保留、无新消息、`submit` 恰 1 次、不再重试、不回滚插入。
   - **忙时（B2 修订 4，本期必测）**：用 `ui-conversation.busyEnter` 与真实/可控的 session running、subagent 状态矩阵验证：
     - `busyEnter=steer` + 生成中 + steering 可用 → 自动发送走一次 **steer**（`SessionInput.submit('steer','enter')`），不重复；
     - `busyEnter=queue` + 生成中 + steering 可用 → 一次 **queue**；
     - 空闲（running=false）或 steering 不可用（非 continuable 的 subagent）→ 一次 **queue**（与 `resolveSubmitMode` 一致）；
     - 生成中把 busyEnter 从 steer 切到 queue（或反向）→ 下一次自动发送按新值；
     - 手动 Ctrl+Enter 仍走原反向模式（空草稿且可 steer 队列时仍为 `steerQueue`），插件不拦截/不改变键盘行为；
     - 忙且可 steer 但读不到 `busyEnter` → 不提交、文本留在草稿（不得静默退回 queue）；
     - 设置文案含“遵循输入框默认 Enter 行为 / ui-conversation.busyEnter / 手动 Ctrl+Enter 不受影响”，不含“固定排队”。
     - 以上均只触发一次提交（按 mode 可观察到 queue/steer 的差异），无重复消息。
6. **取消/切换/卸载**：转写中 ✕ → abort，无新请求；迟到结果不插入/不提交；探针 `hasAudio=false`；音轨 ended。切会话、卸载、插件停用同样；重试期间按钮禁用、连点只处理一次。
7. **插入冲突**：文本保留在工具条；点“插入”用新的 `captureInsertion()` 插入当前光标，不丢文本，不自动发送；识别成功后音频已清空（`hasAudio=false`）。
8. **空结果与仅空白（C 的 B3）**：`''`、空格/换行/tab、NBSP `U+00A0`、全角空格 `U+3000`、零宽字符（`U+200B` 等）及混合空白：**不插入、不提交**、保留音频、提示“未识别到语音”、可重试/重录；DOM 文本不变。含可见字符的文本（即使夹零宽）按原文插入。
9. **不可用状态**：无网/未连接/Provider 未准备（如官方 DeepSeek 需登录/Key 或 SenseVoice 未准备）点麦克风 → 有 `pluginNavigation` 则打开官方语音输入设置页，否则本地化提示；不发起录音/请求、不崩溃。无 key 的第三方 provider 属下一期（B8 out of scope）。
10. **云 ASR provider、无 key 契约与跨 provider 回退：本期 out of scope（下一期）**
    - 本期交付不包含任何云 provider、provider 插件、B7 回退按钮/目标选择、B8 无 key preparation 契约；不要求测试覆盖这些路径。验收与测试计划中涉及这些的条目一律标“不适用（下一期）”。
    - 下一期触发条件：用户对 DeepSeek 官方 ASR / SenseVoice 的识别质量得出结论并决定是否换模型；届时再按 §3.10 与 §4（原 v2 版本）的矩阵/契约另行拍板与验收。本期不修改官方 `defaultProvider/autoOrder`，不新增 provider。
11. **零官方修改与零 Harness Client 运行时依赖（B 审核 B1/B2）**
    - `@deepseek-ai/*` 安装目录无 diff；**本期只新增主插件 bundle/包记录**（不含任何 provider bundle）；回滚仅停用/移除本插件。
    - 构建产物 `grep` 不到 `@deepseek-ai/` 的运行时 `require`（`import type` 已擦除；`react`/`react/jsx-runtime` 等基线除外）；`dsh.client.inject` 仅用于激活排序；页面 console 无模块加载/槽崩溃。
12. **音频保留、TTL 与不落盘（C 的 B4/B6）**
    - 测试构建探针 `window.__voiceEnhanceTest`：识别成功后、冲突后、取消后、切会话后、卸载后、过期后 `hasAudio=false`、`audioBytes=0`；录音中为 true 且字节数等于 WAV 大小；重试期间不累加（只有一份）。
    - TTL（单测 fake timers + 可注入 TTL）：9:59 仍有音频/重试入口；10:00（`elapsed >= ttl`）→ `feedback:expired`，无重试/插入，提示“录音已过期，请重新录音”，仅“重新录音”/✕；点“重新录音”→ `getUserMedia` +1、新 WAV，无旧音频请求；重试开始清计时、失败回到 feedback 重新计时（如 9:00 点重试、9:05 失败 → 19:05 才过期）；in-flight 期间不因 TTL 过期而丢音频；`visibilitychange` 恢复时复核时间。E2E 用测试 TTL=3000ms 验证，报告注明测试值。
    - 存储/日志：localStorage 只允许 `dsh-voice-enhance.settings.v1`；IndexedDB 无该 origin 的音频；console、Host 日志、mock 记录无音频/base64/识别文本（mock 仅 hash/长度/providerId/language/序号）；网络只有 `speech` Remote 帧承载 base64（不断言“网络无 base64”）；生产构建不暴露探针、不读取 TTL 全局。
13. **兼容/UX**：中英文文案完整；Escape/焦点；`onActiveChange` 展开/收起与卸载复位；暗/亮主题可读；过期文案与 B2 文案（跟随默认 Enter、`busyEnter`、手动 Ctrl+Enter 不受影响；不得写“固定排队”）一致；`data-voice-enhance-action` 等测试钩子稳定。回退/无 key 文案属下一期（本期无入口）。
14. **升级回归**：rc.4 上全过；记录需手工回归的耦合点；无第二版本环境时标“未验证跨版本”，不承诺兼容。
15. **性能**：录音/转写/重试不冻结 UI；重试期间按钮禁用；只保留一份音频；TTL 过期后无计时器/订阅泄漏（卸载后探针与定时器清理）。

---

## 5. dev 测试计划

### 5.1 环境、隔离与清理（C 的 B5；lead 已拍板：**共享 dev**，不新建 `voice-test`）

**已拍板（lead 2026-12-26）：测试使用共享 dev profile；不新建专用 profile；窗口由 lead 协调。** 以下清单按 C 的 B5 执行：

1. **窗口**：向 lead 申请并确认测试窗口（dev 是共享的、当前未运行；3091 空闲；3000/5173/4173 不要占用）。在窗口内启动 `dsh --profile dev --port 3091 --no-open`（或 lead 指定的等价方式）；结束后关闭该实例。**不触碰 web profile / 3080 运行中的实例**。
2. **备份**：窗口开始前备份 `C:\Users\qiuju\.dsh\profiles\dev\package.json`、`cordis.patch.yml` 到 `docs/backups/`（或 lead 指定位置），记录原 bundle 列表、语音相关配置（`defaultProvider`/`autoOrder`/language）与 provider 选择原值；同时记录时间戳与来源，供结束时比对。
3. **最小改动**：只在 dev 中增加本测试所需项——启用官方 `@deepseek-ai/dsh-experimental-voice-input-bundle`（当前 dev 没有）、安装本插件、安装 `tests/fixtures` 的 mock provider（**mock 绝不安装进 web profile**）；**不修改/不删除他人 bundle**（`dsh-hint`、`dsh-opencode-go`、`dsh-web-search-free`、`dsh-suggest-ghost` 等）。测试期间需要调小 `maxAudioBytes`/`maxDurationSeconds` 时，仅在 dev 临时配置，结束时恢复原值。
4. **provider 选择复位**：测试前记录当前 provider 选择（`defaultProvider`/`autoOrder`/language）；测试中需要 mock 时只通过 dev 临时配置/显式选择，测试后复位为原值（或 `auto`），并确认 `catalog.selection` 回到官方 provider。**本期不改官方 provider 默认，不安装云 provider。**
5. **测试顺序（每步记录）**：官方语音基线（不装本插件；若 mock 会干扰基线选择，先在基线阶段不装 mock）→ 启用本插件 → 功能/失败/自动发送（含 B2 默认 Enter 忙时语义）/TTL → **停用**（验证官方恢复时机：预期不刷新；若需刷新则记录）→ **重新启用** → **卸载**（验证刷新后官方恢复）→ 基线复查（唯一麦克风、官方设置页可开、provider 选择与原值一致）。每步记录 DOM 中 `[data-voice-enhance]`/`[data-voice-activity]` 数量与 `localStorage` 设置。
6. **生效时机**：**停用 = 不刷新页面应恢复官方麦克风**（槽 disposer 触发重渲染）；**卸载 = 刷新页面（或平台要求重载）后恢复**。若实测平台必须刷新才能停用恢复，测试报告记为平台限制并修改验收 1 的表述，不承诺即时。
7. **清理**：清理测试会话（固定标题前缀 `[voice-enhance-test]`，不使用用户已有会话）；移除 dev 中安装的 mock provider 与临时配置；关闭 3091 实例；确认 web 3080 未被重启、web profile 未变；对比 dev `package.json`/`cordis.patch.yml` 与备份（可保留本插件记录则先记录基线再比较差异，mock/临时配置必须移除）；把差异与清理结果写入 `docs/TEST-REPORT.md`。dev 与 web 共用 `~/.dsh`（会话、凭据、模型缓存）；SenseVoice 模型在 `~/.dsh/speech-to-text/sensevoice` 可能被 dev 下载复用，记录是否发生；不清理用户已有模型/凭据。
8. E2E 用本机 Playwright 启动的独立 Chromium（当前 browser_use 不能传假麦克风启动参数；workspace 没有 playwright 依赖，测试阶段单独准备固定版本）；测试会话/ID 固定前缀、可清理。

**mock 与假麦克风**：
- mock Host provider（`tests/fixtures/dsh-asr-mock`）：providerId `mock-asr`，`languages:['auto']`、`location:'cloud'`；由 env/文件控制第 N 次失败、失败码、延迟、返回文本（含空/空白/零宽/斜杠）；记录请求序号、WAV 的 SHA-256/长度、providerId、language；**不记录音频/base64/文本内容**。本期**不需要**注册 `deepseek-asr`/`sensevoice-local` 的替身（回退矩阵属下一期，out of scope）。
- 假麦克风：独立 Playwright 启动 Chromium，参数 `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<16k mono WAV>`；`addInitScript` 包装 `navigator.mediaDevices.getUserMedia`（计数、保存返回的 tracks 供断言 `readyState`）与 `MediaStreamTrack` 观测；页面 origin 固定（`http://localhost:3091`，不要混用 `127.0.0.1`）。
- 测试构建（`__VOICE_ENHANCE_TEST__`）提供 `window.__voiceEnhanceTest` 只读探针与 TTL 覆盖；生产构建无探针、无 TTL 覆盖。音频夹具用 16k mono WAV；**在 dev 的临时配置**把 `maxAudioBytes`/`maxDurationSeconds` 调小（如 100KB/5s）以覆盖超限与自动停止，测试结束恢复原值（本期不新建测试 profile）。

### 5.2 自动化（单测 + E2E；逐项对应 §4）

**单元/组件（vitest + jsdom，无需浏览器/真实模型）**
- mock：`Recording`（固定 WAV、记录 start/stop/dispose、轨道）、`transcribe`（按序返回失败/空/空白/零宽/文本/延迟/拒绝；尊重 AbortSignal）、`inputActions`（记录 `insertText/submit` 序列与参数）、`useInput`（可受控快照）、`locked`/`sessionId` props（可动态变化）、`ctx.slots`（断言 `inject` 调用与回调内 register、priority）、`ctx.locale`。
- 断言：同一 WAV 哈希跨重试相等；`insertText` 失败时 `submit` 0 次；`submit` 总次数 ≤1；取消后不再有 `insertText/submit`；成功/冲突/取消/切会话/TTL 后 `hasAudio=false`；`span` 始终是录制开始时的；providerId/language 固定；并发 `attemptSeq` 只接受最后一次；`onActiveChange` 只在非 idle 为 true、卸载时 false；`slots.inject` 仅在回调内注册；构建产物无 `@deepseek-ai/` 运行时 require。
- **自动发送真值表**（覆盖 §3.6.2 全部组合）：autoSend 开/关 × emptyAtStart × 草稿被改 × 附件 × 引用 × locked × phase × 斜杠 × 空白文本 × submitted × draft 与 expectedDraft 不一致 × submit no-op；期望“提交 1 次”或“0 次”；专测 4 个竞态、locked 变 true、session 切换、autoSend 转写中被关闭、附件在结果前刚加入（提交渲染的快照含附件）。
- 空白/零宽：`''`、`' '`、`'\n'`、`'\u00A0'`、`'\u3000'`、`'\u200B'` 及其组合 → 空结果；含可见字符正常插入。
- TTL（fake timers）：9:59 / 10:00 / 重试后重新计时 / in-flight 不因 TTL 丢弃 / 过期后只可重录、探针清零。
- 设置：默认 false、损坏 JSON、localStorage 抛错、刷新持久化、读出类型为布尔。
- 回退矩阵（B7）与无 key（B8）**本期 out of scope，不写测试、不进入验收**；`data-voice-enhance-action` 稳定选择器。

**dev E2E（独立 Playwright + 假麦克风 + mock ASR；对应 C §3.2 的 11 类）**
1. 基线：官方语音（不装本插件）唯一麦克风、失败后重说、成功不自动发送。
2. 装插件：只有 `[data-voice-enhance]` 麦克风（官方 `data-voice-activity` 不出现）；官方设置/准备页可开；priority 生效；`ctx.slots.inject` 在 owner 重挂后仍注册。
3. 失败/重试：4 类失败 → 重试 4 次（第 4 次成功）；第 4 次请求哈希相同、`getUserMedia` 次数不变、无自动重试；点击“重新录音”才 +1；停止后音轨 ended。
4. 自动发送：开/关、空草稿、非空、附件、引用、斜杠、空白文本、用户编辑、用户先发送、双击/连按 Enter/快速点发送、结果前刚加附件、转写中 locked、切会话、关闭 autoSend；**斜杠回归（C 的阻塞 bug）**：autoSend 开 + 空草稿 + mock 返回 `/AUTO_SLASH_C`、`  /AUTO_SLASH_C`、`\u200B/AUTO_SLASH_C`、`\u3000/AUTO_SLASH_C` → 草稿保留文本、无新消息/无生成、无自动提交；普通文本 → 自动发送一次；**B2 忙时**：按 `busyEnter=steer/queue` × running × steering 可用的矩阵验证提交 mode（steer/queue）、只提交一次、不重复；手动 Ctrl+Enter 的相反模式/`steerQueue` 仍照旧；忙时偏好不可读时不提交。
5. 取消：转写中 ✕、切会话、blur/页面隐藏、卸载；abort、无迟到插入/提交、音轨 ended、探针无残留。
6. 过期：测试 TTL=3000ms；过期后无重试/插入入口、只有重录/✕；重录 `getUserMedia` +1、无旧请求；报告注明测试值。
7. （**下一期 out of scope**）回退矩阵不在本期执行；本期无回退按钮、无云 provider。
8. 冲突：转写中编辑草稿 → “插入”用新 `captureInsertion()`，点击后插入成功、不自动发送。
9. 停用/卸载/重启用：按 §5.1 的时机定义验证官方恢复、本插件无请求/日志；每步记录麦克风数量。
10. 设置：详情页开关、刷新持久化、默认关闭、localStorage 损坏/不可用。
11. 空结果：`''` 与仅空白/零宽。

**可观测/隐私检查清单（B6）**
- `getUserMedia` 调用计数（Playwright 初始化脚本）；每次录音的 tracks 在 stop 后 `readyState === 'ended'`；取消/过期后无 live track。
- 探针 `window.__voiceEnhanceTest`：`{ phase, hasAudio, audioBytes, attempt, pendingAutoSend, submitted, retainedForMs }`，不含音频/base64/文本/草稿。
- 网络：音频只出现在 `speech` Remote 帧（mock 记录 hash/长度）；不断言“网络无 base64”。
- 存储/日志：localStorage 只允许 `dsh-voice-enhance.settings.v1`；IndexedDB 无音频；console、Host 日志、mock 记录无音频/base64/文本；生产构建无探针。
- 探测脚本/测试依赖固定版本；E2E 测试会话带固定前缀，结束后清理。

### 5.3 真实 ASR 冒烟（共享 dev 窗口内）

- 官方基线：走官方 `auto`（DeepSeek 云 → 本地 SenseVoice，视账号/key 与准备状态）；真实麦克风说“帮我把 dsh agent 的配置改一下”等 5 句；确认识别、失败路径（选择未配置/不可用的云端，或停掉 SenseVoice 进程）后同段音频重试成功；抽查存储/日志无音频。
- DeepSeek ASR（账号或 API Key 可用时）：至少 2 句；与 SenseVoice 各做基本冒烟（不设默认、不改官方 `defaultProvider/autoOrder`）。
- **云 provider（讯飞/腾讯/Qwen）本期不做、不测**；属下一期，待用户对 DeepSeek/SenseVoice 质量的结论与是否换模型的决定后再排期。
- 真实失败用例：官方 DeepSeek 的账号/Key 失效（`sign-in-required`/`api-key-invalid`）与 SenseVoice 未准备/进程停止可触发失败，验证保留音频、重试同段音频、打开官方设置入口；不重复自动请求，避免按量计费。

### 5.4 通过标准

- **本期范围（主插件 only）**：§4 的 1–9、11–15 全部有对应测试通过；§4 第 10 条（云 provider/回退/无 key）标“不适用（下一期）”；B2 修订 4 的 busyEnter/运行中/steering 矩阵与手动 Ctrl+Enter 用例通过。
- 本期明确**不验证**识别质量改善/云 provider；报告写“仅解决同段音频重试 + 识别后自动发送，识别质量维持官方 DeepSeek/SenseVoice 现状；是否换模型由用户决定后下一期再做”。不做“至少交付一个云 provider”的要求。
- 未满足外部条件（无 key/账号/模型、无第二 DSH 版本）的条目逐条标“未验证/不适用”，不得写成通过。
- 测试报告 `docs/TEST-REPORT.md`：DSH 版本、Chromium/Playwright 版本、dev/3091、mock 配置、TTL 测试值、每条用例通过/未验证/失败、备份与清理结果（含 dev 与 web 的差异）、残余差异；不写真实 key/音频。

---

## 6. 上线与回滚

### 6.1 上线顺序（C 通过、lead 排期后）

**前置**：C 通过；B 复审通过（或明确遗留项）；lead 确定 web 维护窗口（web 3080 正被当前会话使用，不能随时重启）；已在共享 dev 窗口用同一构建演练过安装/启用/停用/卸载/回滚。**本期只上线主插件，不安装任何云 provider。**

1. 打包**主插件**（`lib/client.js`、`cordis.patch.yml`、index.js、locale、icon、docs、NOTICE）；在共享 dev 窗口用最终产物完成一次安装/启用/停用/卸载/回滚演练并记录（按 §5.1 备份/恢复）。
2. 上线前备份：`~/.dsh/profiles/web/package.json`、`cordis.patch.yml`、bundle 列表与当前语音相关配置（`defaultProvider`/`autoOrder`/language/凭据引用名，不记录 key 值）；由 lead 统一操作/确认路径。不要改 `node_modules` 里的官方包。
3. 安装与启用：按 lead 既有插件管理流程（Plugins 安装/启用 bundle，或等价 CLI）把**主插件**加入 web profile。**不修改官方语音 bundle/5 行语音栈/`ui-voice-input`**；不安装/不切换任何云 provider；不改 `defaultProvider/autoOrder`。
4. 在维护窗口重启/重载 web 实例；检查启动日志无插件激活失败/槽崩溃；打开 Web GUI：只有一个麦克风（本插件）、官方语音设置/准备页可开、DeepSeek/SenseVoice 至少一个可用、provider 选择未被意外改动。
5. 上线冒烟（真实语音，每项一次即可，避免重复计费）：官方默认识别成功；失败→重试同音频；开 `autoSend`→空草稿→自动发送→关闭（并确认忙时入队文案/行为）；停用/启用插件验证官方麦克风恢复；验收 `hasAudio`/无残留按测试报告。记录到 `docs/ROLLOUT.md` 或测试报告。
6. 云 provider（下一期）：本期无此步骤；待用户对 DeepSeek/SenseVoice 质量的结论与换模型决定后，再按 §3.10 走下一期设计与 A/B。

### 6.2 回滚

- **停用**：Plugins 里停用 `dsh-voice-enhance`（预期无需刷新即恢复官方麦克风；若需刷新按 §5.1 记录）；音频/设置只在本浏览器，`localStorage['dsh-voice-enhance.settings.v1']` 可手动清理（非必须）。**不承诺“内存安全擦除”**，只承诺不再保留引用/不再发旧音频请求（页面关闭即释放）。
- **卸载**：移除本插件 bundle/包并刷新（或按平台要求重载）；验证官方麦克风与 legacy 行为（失败后重说、成功不自动发送）。
- **本期无云 provider**：回滚不涉及 provider bundle；下一期若交付云 provider，再停用/移除其 Host bundle 并把官方语音设置改回 DeepSeek/SenseVoice。
- 极端：按上线前备份恢复 web `package.json`/`cordis.patch.yml`，重启实例；不要改 `node_modules`。
- 回滚演练：在共享 dev 窗口至少执行一次“停用→官方恢复→重新启用→卸载→官方恢复”（按 §5.1 备份/复位）；web 回滚由 lead 在窗口内执行并记录。
- 回滚验证：页面只有一个麦克风；官方设置页可开；无本插件请求/日志；provider 选择与官方配置与备份一致（允许保留本插件前先记录差异）。

### 6.3 维护与升级

- **本期只有主插件**：耦合点为 `speech` Remote 方法、`conversation.input.activity` 单占位槽与 priority、`ctx.slots.inject` 语义、`inputActions` 三个方法、`useInput` 字段、`locked`/`sessionId` 槽 props、官方 bundle id 与 `pluginNavigation.openBundle` 参数。**这些都不是稳定公开 API**。下一期若加 provider，再纳入 `ctx.speechToText.register` 契约、`SpeechFailureCode` 与 provider 注入。
- 策略：`engines.dsh` 限定已测线（如 `^0.3.0-rc.4` 或 `>=0.3.0-rc.4 <0.4.0-0`，以 dev 实测为准）；README 标明依赖 experimental 语音包；升级 DSH 后跑 §4 的 1/2/5/11/12 回归与 priority 影子、`slots.inject` 重挂、提交边界、无 Harness Client 运行时 import 的检查；若官方改为不允许不同 priority、或 `submit` 行为变化，按 §3.1 的 C' 降级方案或收紧版本（C' 为应急，不在本期展开）。
- 客户端**不依赖官方 primitives/CSS module**；样式只依赖自有 CSS 与 `--dsw-alias-*` 主题变量；若主题变量变化按当前 DSH 调整自有样式。下一期 provider 的 `inject=['speechToText']` 与 `ctx.effect` 注册按 §3.10.1。

---

## 7. 工作量与风险

### 7.1 估算（人日，不含等待审核）

| 工作 | 估算 |
|---|---|
| 脚手架/构建（客户端模块格式、无 Harness Client 运行时 import）/`slots.inject`/priority 影子验证 | 1.0–1.5 |
| Recording/WAV/音轨清理/只读探针（测试构建） | 0.5–0.75 |
| UI 状态机 + 重试 + 取消/冲突/TTL + 自动发送提交边界/竞态 | 1.0–1.25 |
| 设置卡 + 中英文案 + 插件元数据/详情/图标 | 0.5 |
| 单元/组件测试 + mock provider + dev E2E（含 4 竞态/过期/忙时默认 Enter） + 修复 | 1.0–1.5 |
| **本期主插件 MVP 合计** | **约 3–5 人日**（B 审核重估；不含云 provider） |
| （下一期）一个云 provider（如 Qwen 类 HTTP，含 key/错误处理/回退/测试）+ 真实冒烟 + A/B + 修复 | +1.5–2.0（累计约 5–7 人日） |
| （下一期）讯飞 V2.0 provider（自有协议）与真实冒烟 | +1.5–2.5 |
| （下一期）腾讯混元 3.0 provider（待确认 API/账号） | +1.5–2.5【待 API 核对】 |
| 本期不做本地新 provider / 云 provider | 0 |

### 7.2 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| `priority` 影子在真实渲染/热重载下不生效或与官方登记冲突（同 priority 抛错） | 无麦克风或报错 | 第一步 dev 实测；用 `ctx.slots.inject` 而非裸 register；同 priority 冲突捕获并诊断；若失败改用 C'（禁用官方 UI 行）或联系 lead 调整 |
| 客户端误用 Harness Client 运行时 import / 槽注册早于声明 | 构建/加载失败、slot 崩溃 | 构建产物 grep 检查；只 React+自有组件；activity 与设置卡都经 `slots.inject`；脚手架先做最小槽加载验证 |
| 自动发送提交边界（post-render）实现有误/`expectedDraft` 与编辑器规范化不一致 | 漏发或误发 | 按 §3.6.2 的提交边界实现；`locked/sessionId` 用 ref；expected 不一致一律不发送；4 竞态 + locked/会话/autoSend/附件测试；dev 实测后再放行 |
| （下一期）云 provider 候选结论仅来自社区小样本 | 选错 provider、用户仍不满意 | 讯飞 V2/腾讯混元 3.0 优先做 A/B，Qwen 仅候选；本项目自测后再定是否设为默认；不默认切换官方 provider；本期不交付云 provider |
| （下一期）无 key/凭据路径不确定（web/桌面不继承 shell env） | provider 无法用或误报 | 下一期按 B8 拍板无 key UI 并确认 key 的真实宿主路径；本期不适用 |
| 官方 `experimental` 升级改变槽/Remote/`submit` | 功能坏 | 限定兼容版本；回归清单；升级前读官方变更 |
| 自动发送误发 | 用户消息误发 | 默认关闭；空草稿+无附件+非斜杠+插入成功+一次提交；不自动重试；e2e 覆盖 |
| （下一期）同段音频重试导致云 ASR 重复计费/隐私担忧 | 成本/隐私 | 本期只在官方 DeepSeek/SenseVoice 上重试；下一期仅手动、不自动重试、不默认启用云 provider |
| 音频内存保留 | 隐私/内存 | 仅 WAV 一份；成功/取消/切换会话/TTL 清除；不落盘；最大 4MiB/120s |
| 与第三方语音插件冲突（同槽/同 provider/重复麦克风） | 入口重复/报错 | README 说明兼容性；只复用官方、不注册 provider；检测/提示 |
| （下一期）云 provider 质量/可用性不达预期、请求失败/额度不足、用户 key 问题 | 用户仍不满意或识别失败 | 本期不交付/不验收；下一期用用户样例 A/B（讯飞 V2/腾讯混元 3.0 优先，Qwen 候选）后再定，按 B8 契约处理 key；官方 DeepSeek/SenseVoice 始终保留 |
| 测试污染共享 dev/web | 影响他人 | **lead 已拍板共享 dev 窗口**：按 §5.1 备份/窗口/只增必要项/provider 复位/会话清理/对比清单执行；不新建 voice-test；web 仅在 C 通过且维护窗口内由 lead 上线；测试会话固定前缀 |
| 官方设置页依赖：本插件假定官方客户端插件启用 | 若用户只关 UI 插件，本插件不显示 | README/详情页写明必须保留官方语音输入 bundle 启用；可做运行时检查/提示（v2） |

---

## 8. 未决问题、拍板结果与待实测

### 8.1 已解决（不再作为未决）

- 空结果判定用 `isBlankText`（含空白/全角/零宽），空/仅空白不插入不提交（§3.5、§4.8）。
- TTL 生产固定 10 分钟，测试构建可注入（`window.__voiceEnhanceTest.ttlMs`）；过期判据/重新计时/过期 UI 已定义（§3.5、§4.12）。
- 自动发送最新状态：改为**插入后 post-render 提交边界**（`useLayoutEffect` + 提交渲染的 `useInput` + `lockedRef/sessionIdRef/settingsRef`）；不再用转写回调里的旧 ref 做最终判断（§3.6.2）。
- 槽注册必须经 `ctx.slots.inject`（activity 与设置卡）；客户端零 Harness Client 运行时 import；Host provider 模块级 `inject=['speechToText']`（§3.2、§3.3、§3.10.1，provider 为下一期）。
- 本地 Qwen3-ASR 安装暂停；不做本地新 provider；官方 DeepSeek/SenseVoice 保持默认与回退（§0、§3.10）。
- 不承诺“清除音频=安全擦除内存”，只承诺不再保留引用/不再发旧音频请求（§4、§6.2）。

### 8.2 lead 已拍板（2026-12-26）

1. **C-B2 自动发送忙时语义 = 跟随输入框默认 Enter（lead 修订 4，覆盖此前的固定排队）**：通过 `ctx.configForms.get('ui-conversation')` 读取 `busyEnter`，`ctx.sessions.scope/sessionOf` 读取 running/subagent，`conversation.input.for(actx).submit(mode,'enter')` 复用输入框提交路径；`resolveSubmitMode` 等价逻辑：不忙/不能 steer → queue，运行中且可 steer → busyEnter（当前 web 为 steer）。手动 Ctrl+Enter 的反向模式不受影响。偏好不可判定时跳过自动发送，不退回 queue。验收 §4.5、§5.2 已更新。
2. **本期交付范围 = 主插件 only（同段音频重试 + 识别后自动发送）**：云 ASR provider **顺延下一期**，等用户对 DeepSeek 官方/SenseVoice 质量的结论和是否换模型的决定；本期不安装/不交付/不验收任何云 provider，不改官方 `defaultProvider/autoOrder`。**B7 回退目标、B8 无 key 契约本期不适用，明确标为 out of scope**（§3.10、§4.10、§5、§6 已按此调整）；B7/B8 的选项只保留在 §3.10.3 作为下一期参考。
3. **测试环境 = 共享 dev profile**：不新建 `voice-test`；按 §5.1 的 C 备份/窗口/复位/清理清单执行；窗口由 lead 协调，3091 独立端口，不碰 web 3080。专用 profile 方案撤回。
4. **本期不要求“至少交付一个云 provider”**：B 审核的该项建议在下一期适用；本期报告明确“只解决重试 + 自动发送，识别质量维持官方现状，未验证换模型收益”。

### 8.3 仍待 lead/协调（不阻塞设计）

- **共享 dev 窗口**：与 lead 约定测试窗口与备份路径；窗口内按 §5.1 执行并在结束后恢复/清理。
- **Web 上线窗口/备份**：C 通过、B 复审后由 lead 定维护窗口；3080 当前被会话占用，不能随时重启；上线前需在共享 dev 窗口用同一构建演练上线/回滚。
- **合规/许可**：复用官方 `audio.ts`/`readiness.ts` 片段或仅参考重写，由 B 审核在开发前定；若复用则在 NOTICE 标注 MIT 来源。
- **下一期（不在本期范围）**：云 provider 选型（讯飞 V2.0 / 腾讯混元 3.0 优先、Qwen 候选，均不默认）、账号/API/价格核对、B7 回退目标、B8 无 key 契约、A/B 与是否换默认——等用户先对 DeepSeek/SenseVoice 质量下结论。
- **官方 UI 客户端插件被禁用时**：本插件依赖其挂载 `speech` Remote 与准备/设置页；禁用官方 UI 后本插件不激活。是否做“自挂 Remote + 自建设置入口”的兜底（会增加重复 $mount 风险）留作后续，不在本期。

### 8.4 待 dev 实测（不阻塞设计，但阻塞上线）

- priority 影子在首屏、启用/停用（不刷新）、卸载（刷新）、HMR、owner 重挂后的实际表现与恢复时机（§4.1、§5.1）。
- `ctx.slots.inject` 在 `conversation.input.activity` 与 `plugins.bundle.config` 的真实重挂/重装。
- 提交边界方案在真实页面的行为：`useInput` 提交快照新鲜度、`lockedRef/sessionIdRef` 更新时序、`expectedDraft` 与官方编辑器插入规范化的精确匹配（若失配则安全不发送；调整 expected 计算，不放宽条件）；`submit()` 后只一条消息。
- `addAttachments` 不递增 `draftRev`、引用/quote 递增 `draftRev` 的实际表现（源码已核对，页面再验证）。
- **B2 默认 Enter 忙时语义（修订 4）**：`busyEnter=steer` + 生成中 + steering 可用 → 自动发送为 steer；`busyEnter=queue` → queue；空闲/不能 steer → queue；生成中切换 busyEnter 后下一次自动发送按新值；手动 Ctrl+Enter 仍走反向模式/`steerQueue`；忙且可 steer 但偏好读不到时无提交、文本留草稿；设置文案不含“固定排队”。
- 测试构建的 TTL 覆盖/探针不进入生产包；`getUserMedia`/音轨/存储/日志断言在独立 Playwright 假麦克风下跑通。
- 共享 dev 的备份/复位/清理：`package.json`、`cordis.patch.yml`、bundle 列表、provider 选择、测试会话与 mock 清理后，dev 恢复基线且 web 3080 未受影响。
- 真实会话下的重试/取消/冲突/附件/引用/切会话/生成中自动发送行为（不涉及云 provider）。

---

## 9. 对 B/C 审核意见的逐项回应

| 审核项 | 结论/落点 | 说明 |
|---|---|---|
| lead 拍板（2026-12-26） | **已更新**：§0、§3.6.1、§3.8、§4.5、§4.10、§5.1、§5.3/5.4、§6.1/6.2、§7.1、§8.2、§9 | 本期仅主插件；B2 按 lead 修订 4 改为跟随默认 Enter（busyEnter，手动 Ctrl+Enter 不受影响），不再固定 queue；云 provider 顺延下一期，B7/B8 out of scope；共享 dev 测试（不建 voice-test），窗口由 lead 协调 |
| C B1 自动发送前最新状态同步读法 + 4 竞态 | **已改**：§3.6.2、§4.5、§5.2 | 承认组件拿不到同步 store 句柄；改为插入后 post-render `useLayoutEffect` 以提交渲染的 `useInput` 为准，`locked/sessionId` 用每次 render 更新的 ref，`expectedDraft` 精确匹配；4 竞态 + locked/会话/autoSend 关闭/结果前刚加附件/提交边界/`submit` no-op 全部列入验收与测试 |
| C B2 busyEnter/queue 语义 | **已按 lead 修订 4 更新**：§3.6.1、§3.8、§4.5、§5.2、§8.2-1 | 不再固定 queue：读取 `ui-conversation.busyEnter`（当前 web 为 steer）+ running/steering 解析 mode，经 `conversation.input.for(actx).submit(mode,'enter')` 复用输入框默认 Enter 路径；手动 Ctrl+Enter 反向模式不受影响；偏好不可判定时不提交，不退回 queue |
| C B3 空白/零宽绕过 | **已改**：§3.5、§4.8 | `isBlankText` = 去零宽/格式字符后 trim；不插入不提交、保留音频；含空白/全角/NBSP/零宽的用例 |
| C B4 TTL 不可测 | **已改**：§3.5、§3.8、§4.12、§5.2 | 生产 10 分钟；测试构建 `__VOICE_ENHANCE_TEST__` + `window.__voiceEnhanceTest.ttlMs`；开始/重试/失败重新计时、in-flight 不过期、`elapsed >= ttl` 判据、过期 UI/无旧请求、9:59/10:00/重试后重计时的单测 |
| C B5 隔离/清理/生效时机 | **已拍板：共享 dev**：§5.1、§6.1、§6.2、§8.2-3 | 不新建 `voice-test`；按 C 的备份/窗口/只增必要项/provider 复位/会话清理/对比清单执行；窗口由 lead 协调；停用=预期不刷新恢复、卸载=刷新后恢复并记录实际；上线演练在共享 dev 窗口内 |
| C B6 不可量化的“不开麦/无残留” | **已改**：§3.7、§4.2/3/6/12、§5.2 | `getUserMedia` 计数、音轨 `readyState`、WAV 哈希、无新请求/迟到不插入、只读探针 `{hasAudio,audioBytes,...}`、存储/日志/网络检查清单、假麦克风启动参数与独立 Playwright |
| C B7 回退目标与 autoOrder 冲突 | **本期 out of scope（下一期）**：§3.10.3、§8.2-2 | 本期只有官方 provider、无回退按钮/目标；下一期若交付云 provider，再按 (a)/(b)/(c) 拍板；按钮必须显示真实目标名 |
| C B8 新 provider 无 key 契约 | **本期 out of scope（下一期）**：§3.10.3、§8.2-2 | 本期不交付云 provider，无无 key provider 契约；下一期按 (a)/(b) 拍板；本期官方 DeepSeek 仍按官方错误/引导处理 |
| B B1 槽注册必须 `ctx.slots.inject` | **已改**：§3.2、§3.3 | 模块级 `inject=['remote','slots','locale']`；activity 与 `plugins.bundle.config` 都经 `scope.slots.inject`；等 `remote.speech`；不裸 register、不自行 $mount；冲突捕获/诊断 |
| B B2 客户端禁止运行时 import Harness Client 包 | **已改**：§3.2、§3.4、§3.7、§4.11 | 仅 React/自有模块；自建按钮/Tooltip/SVG/CSS，用 `--dsw-alias-*`；carrier 丢失用带 `code:'gateway/carrier-lost'` 的普通 Error；构建产物 grep 无 `@deepseek-ai/` 运行时 require；`dsh.client.inject` 仅排序 |
| B B3 `locked`/`sessionId` 不在 InputState + 插入后附件/引用刚变更未重渲染 | **已改**：§3.6.2、§4.5、§5.2 | ref 保存最新 props；插入成功后 post-render 复查；effect 读提交快照 + ref；`draft !== expectedDraft` 不发送；插入成功→待提交间隙的 autoSend 关闭/会话切换/locked 变化/附件引用新增都会取消发送；测试覆盖 |
| B B4 Host provider 必须 `inject=['speechToText']` | **已改**：§3.10.1 | 模块级 `export const inject=['speechToText']`，`ctx.effect(() => ctx.speechToText.register(...))`；Config、包元数据、`engines.dsh`、key 环境路径注意 |
| B 非阻塞：工作量偏乐观 | **已改**：§0、§7.1 | **本期主插件 3–5 人日**；云 provider 顺延下一期（一个 HTTP provider +1.5–2.0；讯飞/腾讯各 +1.5–2.5，均不计入本期） |
| B 非阻塞：若目标含识别质量应至少交付一个云 provider | **下一期适用（本期不交付）**：§3.10、§5.4、§8.2-2 | lead 已拍板本期只做主插件；云 provider 等用户对 DeepSeek/SenseVoice 质量的结论与换模型决定后再做；本期报告明确不验证识别质量改善 |
| B 非阻塞：回退按钮显示真实目标 | **下一期适用（本期无回退按钮）**：§3.10.3 | 若下一期交付云 provider，按钮文案必须“用 {目标 provider 名} 重试”；本期无该入口 |
| B 非阻塞：不要承诺“清除音频=安全擦除” | **已改**：§4 开头、§6.2 | 只承诺不再保留引用/不再发旧音频请求，文案用“不再保留/已丢弃” |
| B 非阻塞：构建方式/脚手架先验证 | **已纳入**：§3.2 | 客户端模块格式先做最小槽加载验证；不照抄官方签名 |
| B 非阻塞：`insertText` 同步 boolean | **已改**：§2.4 | 明确“业务语义异步填入；函数同步返回 boolean，勿 await” |
| B 非阻塞：同时安装/同 priority 冲突诊断 | **已纳入**：§3.3、§4.1、§7.2 | 捕获注册异常并诊断；README 说明只有胜出者生效 |

---

## 附：关键证据索引

**官方包**（根 `C:\Users\qiuju\AppData\Local\npm-cache\_npx\248517fe40313f6a\node_modules\@deepseek-ai\`；版本 0.3.0-rc.4）：

- `dsh-experimental-voice-input-bundle/cordis.patch.yml:1-16`（5 行语音栈）；`package.json:39-45`（bundle 依赖）
- `dsh-experimental-speech-to-text/src/index.ts:48-267`；`src/types.ts:16-25,95-96,111-150`
- `dsh-experimental-api-speech-to-text/src/index.ts:27-111`；`src/types.ts:14-25`
- `dsh-speech-to-text-deepseek/src/index.ts:40-122`；`src/config.ts:21-27`；`README.md:30,46`
- `dsh-experimental-client-ui-voice-input/src/client/index.ts:1-15`；`mount.ts:20-88`；`VoiceInput.tsx:23-36,51-68,96,98-104,105-124,129-157,158-181,195-198,232-238`；`audio.ts:41-188`；`readiness.ts:20-40`；`guidance.ts:20-59`
- `dsh-client-ui-conversation/lib/types/client/contract/input.d.ts:258-322`；`contract/slots.d.ts:514-521,671-675,757-761,792-795`；`src/client/input/facade.ts:183-197,469-502`（`insertText` 同步布尔、`submit('queue')` 读当前 projection）；`src/client/input/editor/runtime.ts:154-163,319-324`（`discrete` 更新）；`src/client/skeleton/InputBar.tsx:159-160`（`locked` 来源）；`contract/slots.ts:686`（activity single）
- `dsh-client-ui-conversation/lib/client.js`：`SessionInputShell.actions`（`insertText` / `submit:()=>this.submit('queue')`）、`insertAsyncText`、`applyEdit` 的 `editor.update(...,{discrete:true})`、`submit(mode='queue')`、`onEnter` 的空草稿/斜杠分支、`publish()`（压缩为单行，按符号检索）；**默认 Enter 路径**：`resolveSubmitMode(preferred, running, gesture, steeringAvailable)`、`ComposerSubmissionPolicy`、`const submissionPolicy=new ComposerSubmissionPolicy(ctx.configForms.get('ui-conversation'))`、`registerComposerBar` 的 `inject` 返回 `keyboard: shell` 与 `hooks.busyEnter: submissionPolicy.busyEnter`、InputBar 的 `const busyEnter=useBusyEnter(s=>s)`/`const primarySubmitMode=resolveSubmitMode(...)`/keymap `keyboard.submit(resolveSubmitMode(...), 'enter')`（用于核对 mode 解析与提交路径）
- `dsh-client-ui-conversation/lib/types/client/input/submission-policy.d.ts`（`resolveSubmitMode` 语义）；`contract/composer-submission.d.ts`（`InputSubmitMode`/手势）；`input/facade.d.ts`（`SessionInput.submit(mode?, source?)`）；`dsh-api-session-controller/lib/types/client/contract/sessions.d.ts`（`ISessions.scope/sessionOf`）、`contract/snapshot.d.ts`（`running`、`subagent`）；`dsh-client-ui-settings/lib/types/client/config-form.d.ts`（`ctx.configForms.get`、`ConfigFormSnapshot.value`、`busyEnter`）
- `dsh-client-ui-slots/src/client/index.ts:815-851,1199-1205,1269-1284,1353-1362,1383-1388,1428-1449`（影子/优先级/声明检查/排序/ disposer/entriesOfSlot）；`lib/types/client/index.d.ts:594-633`；`dsh-client-ui-renderer/src/client/scoped-slots.tsx:1489-1493`（single 渲染第一个）；`dsh-cordis-client-runner/src/client/slot-catalog.ts:74`（must wrap with `slots.inject`）
- `dsh-agent-preset/skills/dsh-doc/references/practices.md:36-37`、`verification.md:5`（禁止运行时 import Harness Client 包）；`ui-plugin.md:3,9`；`host-plugin.md:60-67`；`dsh-version.md:1-11`（`engines.dsh`）
- `dsh-api-gateway/src/client/stream-client.ts:14-22`（重连按 `error.code === 'gateway/carrier-lost'`，可用普通 Error）；`dsh-speech-to-text-deepseek/src/index.ts:21-22,48-53`（`inject=['speechToText']` + `ctx.effect` 注册）
- `dsh-client-ui-voice-input/package.json:66-83`（`dsh.client` manifest 模板）
- 审核文档：`docs/REVIEW-TEST.md`（C）、`docs/REVIEW-DEV.md`（B）；回应见本文 §9。

**外部链接**：

- 社区：[dsh-plugin-voice-autosend](https://github.com/ma1833577561/dsh-plugin-voice-autosend)、[dsh-talk](https://github.com/PerryLink/dsh-talk)、[dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode)、[dsh-voice-scribe](https://github.com/PensiveFei/dsh-voice-scribe)、[dsh-voice-prompt-enhancer](https://github.com/Fishsb/dsh-voice-prompt-enhancer)、[NewDaNew/dsh-voice-input](https://github.com/NewDaNew/dsh-voice-input)、[lovelycheng/dsh-voice-input](https://github.com/lovelycheng/dsh-voice-input)、[GooDAnDReaDY/dsh-voice](https://github.com/GooDAnDReaDY/dsh-voice)、[martindye/dsh-voice](https://github.com/martindye/dsh-voice)、[dsh-voice-chat](https://github.com/maoyuching/dsh-voice-chat)、[dsh-voice-ptt](https://github.com/zmq6931/dsh-voice-ptt)、[dsh-voice-space](https://github.com/mbcc5732/dsh-voice-space)、[官方 Discussion #5049](https://github.com/deepseek-ai/deepseek-harness/discussions/5049)；npm 检索：`https://registry.npmjs.org/-/v1/search?text=dsh%20voice`、`...text=dsh%20speech`（2026-12-26）
- ASR：[Qwen3-ASR 开源](https://github.com/QwenLM/Qwen3-ASR)、[Qwen-ASR API 参考](https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference)、[qwen3-asr-flash 模型页](https://help.aliyun.com/zh/model-studio/qwen3-asr-flash)、[百炼模型价格](https://help.aliyun.com/zh/model-studio/model-pricing)、[Qwen3-ASR-Flash 实时版](https://help.aliyun.com/zh/model-studio/qwen3-asr-flash-realtime)、[腾讯云语音识别产品页](https://cloud.tencent.com/product/asr)（混元 3.0 具体 API/计费【待确认】，本次未核对）、[FunASR](https://github.com/modelscope/FunASR)、[FunASR 官网](https://www.funasr.com/)、[火山引擎豆包语音识别](https://www.volcengine.com/product/asr)、[讯飞语音听写（中英）V2.0](https://www.xfyun.cn/services/spark_asr_zh_en_v2.0)、[讯飞语音听写说明](https://www.xfyun.cn/doc/asr/voicedictation/voicedictation-description.html)、[Google Chirp 2](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-2)、[SenseVoice](https://github.com/FunAudioLLM/SenseVoice)
- 社区混合评测“讯飞 V2.0/腾讯混元 3.0 优于 Qwen3 Flash”为 lead 于 2026-12-26 转述的小样本结论，**本文未独立复核**；不替代本项目按 §3.10.2 做的 A/B。

> 注：社区与 ASR 信息为 2026-12-26 的公开页面核对；价格、API 区域、模型效果以官方最新页面与实测为准。除特别注明外，本文的“未发现/预计/待实测”均不是已证实事实。
