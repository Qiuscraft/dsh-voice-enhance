# dsh-voice-enhance（语音输入增强）

DeepSeek Harness 的增量语音插件，v0.8.0。在官方语音输入（`@deepseek-ai/dsh-experimental-voice-input-bundle`）之上提供：

1. **同段音频重试**：识别失败或返回空文本时保留刚录的 WAV；点“重试识别”向同一识别器重发同一段录音，不重新开麦，可手动多次重试；点“重新录音”才会重新开麦。
2. **录音中点亮发送按钮，点击后识别并自动发送**：点击“停止并识别”只把识别文本插入草稿，不提交；录音期间输入框发送按钮会点亮，点击它会停止录音、开始识别，并在识别完成后自动提交。Agent 正在运行且草稿为空时，官方主按钮本来是“停止生成”；录音期间该位置会临时显示为发送箭头，点击只停止录音并在识别后按当前 busy 发送方式（排队/插话）提交，不会停止正在运行的 Agent 任务。识别请求在切换页面、会话或标签页后继续运行；自动发送在后台提交，普通“停止并识别”的结果在回到该会话时补入草稿。插件不拦截手动 Enter/Ctrl+Enter。
3. **可配置的自动重试与指数退避**：任意识别失败或空结果都会用同一段录音、同一识别器自动重试，默认最多 5 次，初始延迟 500 ms，倍率 2，最大延迟 10000 ms，抖动比例 0.1（每次延迟按指数值上下 ±10% 随机，并受最大延迟限制）。次数、初始延迟、最大延迟、倍率和抖动比例均可在插件页修改；二者流程（停止并识别、录音中发送）一致。重试期间输入框状态显示“正在重试（n/m）…”，手动重试显示“正在重试…”，并展示最近一次错误摘要和服务端诊断；重试耗尽后，失败行同时显示本地化错误和诊断详情。
4. **自定义识别提供商（可新增多个）**：在插件页逐个新增识别服务，每个提供商选择 **DashScope** 或 **OpenAI 兼容** 协议，并配置名称、服务地址、模型和 API Key 模式。每个提供商单独注册为一个语音识别器；插件**不提供固定的 OpenAI 兼容提供商**。DashScope 协议同时兼容 Qwen3-ASR-Flash 与 Qwen-Audio-3.1/3.0-ASR-Flash 的原生请求格式。新建后需在“识别服务”或官方语音输入页显式选择，不加入官方自动顺序。
5. **提供商连通性检查**：每个已保存的提供商卡片可点击“检查连通性”，用已保存配置发送约 1 秒测试音频，验证端点、模型和 API Key；显示成功，或失败原因与原始诊断（API Key 无效、额度不足、限流、超时、无法连接等）。Qwen-Audio 对不含语音的测试音频返回 `asr_response_have_no_words` 时，视为端点、模型和鉴权已通过，并提示测试音频未识别到文字。检查可能产生少量费用。

## 配置界面

- 入口：**Plugins → 语音输入增强**（插件详情页）；不在 DSH 自带 Settings 中，也不注册 `settings.section`。
- 识别服务：下拉选择 `auto` 或任意已注册识别器，保存调用官方 `speech.configure`。
- 自定义识别提供商：**新增提供商** / **编辑** / **删除** / **检查连通性**；新增表单字段为名称、协议、服务地址、模型、API Key 模式和 API Key。协议、服务地址、模型和 Key 字段留空时使用灰色占位符所示的协议默认值。
- API Key 两种模式：**从环境变量读取**或**直接填写值**，每个提供商单独选择；只使用所选模式，另一种模式的值会被忽略。环境变量默认 OpenAI 兼容为 `OPENAI_API_KEY`、DashScope 为 `DASHSCOPE_API_KEY`；直填值以密码框写入、保存后不回显，并可单独清除，缺少 Key 时请求不携带 `Authorization`。
- 自动重试：最多重试次数、初始延迟（ms）、最大延迟（ms）、退避倍率、抖动比例（0–1）；留空使用灰色占位符默认值，填写后使用填写值，清空保存后恢复默认。
- 所有配置字段均为 volatile：新增、编辑、删除提供商后会即时同步 Host 的语音识别器注册，无需重启；编辑服务地址、模型或 Key 后下一次请求生效。删除当前选中的提供商后，识别服务自动切回 `auto`。

## 范围与边界

- 单包/单插件：`dsh-voice-enhance` 包含重试、后台继续、录音发送增强与自定义识别提供商管理。
- 不改官方包，不 fork 官方客户端语音插件，不替换官方准备/设置卡；不修改官方 `autoOrder`。自定义提供商仅通过 `speech.configure` 显式选择。
- 仍需官方 `@deepseek-ai/dsh-experimental-voice-input-bundle` 与官方客户端语音插件（`ui-voice-input`）启用；否则本插件不激活，`speech` Remote 与官方设置页也不可用。
- 协议范围：**OpenAI 兼容**实现 Audio Transcriptions（`/audio/transcriptions`，multipart）；**DashScope**实现原生多模态生成（`/services/aigc/multimodal-generation/generation`，JSON + base64 WAV），并按模型选择 `audio`（Qwen3-ASR-Flash）或 `input_audio`（Qwen-Audio-ASR）消息格式。不包含 OpenAI Chat Completions 音频输入、DashScope 流式识别或其他协议。
- 已移除 Qwen 专用提供商、上下文词表、自动更新词表、计费区块与官方语音页追加区块；历史文档 `docs/DESIGN.md`、`docs/DEV-HANDOFF.md`、`docs/TEST-REPORT.md` 等描述的旧能力已不再提供，当前行为以本 README 与 `docs/DETAIL*.md` 为准。

## 前置条件

- DSH `0.3.0-rc.4`–`0.4.x`（`engines.dsh: >=0.3.0-rc.4 <0.5.0-0`）。
- 官方 `@deepseek-ai/dsh-experimental-voice-input-bundle` 与官方客户端语音插件保持启用。
- 麦克风需要安全上下文（HTTPS 或 localhost）。
- Node.js ≥ 22.19（开发/测试）。

## 安装

在 DSH 的 **Plugins** 页面添加本目录或打包后的 tgz，按插件管理器流程启用到目标 profile。主插件 bundle patch 只插入一行 `voice-enhance`，不修改官方语音行。更新后由插件管理器 recomposition / HMR 或刷新/重启生效。

> 从 0.4.x 升级：固定的 `openai-compatible-asr` 不再注册。如果正在使用它，请在插件页重新新增提供商并选择；旧配置顶层的 `baseUrl`、`model`、`apiKey`、`apiKeyEnv` 会被忽略，`customProviders` 会保留。旧版残留的 `contextTerms`、`autoUpdate*` 同样会被忽略。

## 使用

- 输入框只有一个麦克风（本插件 `priority: -1` 影子占用 `conversation.input.activity`）；停用本插件后官方麦克风恢复。
- 选择识别器：插件页“识别服务”或官方 **Plugins → 语音输入** 页面；两处修改的是同一份官方语音选择。
- 新增自定义识别提供商：在插件页“自定义识别提供商”点“新增提供商”，填写名称并选择协议；打开可选填服务地址与模型，选择 API Key 模式并填写环境变量名或直填值，保存后该提供商出现在“识别服务”下拉框与官方语音输入页。
- 检查连通性：在提供商卡片点“检查连通性”。检查使用已保存的配置发送约 1 秒测试音频；修改配置后需先保存再检查。成功显示“连通性正常”，失败显示原因；部分服务可能拒绝非语音测试音频，此时会提示服务可达但测试音频被拒绝（可检查模型名）。
- 失败/空结果：**重试识别**（同段音频，手动）、**重新录音**（新开麦）、**✕ / Esc**（丢弃）。插入冲突时文本保留在工具条，点“插入”按当前光标插入。
- 录音中：输入框的官方发送按钮会点亮（蓝色可用外观）。点击它表示“停止录音 → 识别 → 自动发送”；点击“停止并识别”则只插入草稿。
- 后台继续：识别开始后切换页面、会话或浏览器标签页不会中止请求；录音中切换界面、窗口失焦或页面隐藏会自动结束录音并转入识别。录音中点击发送的意图在识别后继续提交；“停止并识别”的结果在回到该会话时插入草稿（返回时识别若仍在进行，会在完成后直接插入）。
- 自动重试：两种流程都不区分错误类型，任何识别失败或空结果都会用同段音频、同一识别器重试；达到配置次数后，停止并识别显示失败操作行，录音发送在后台提示失败。未配置时默认 5 次。手动“重试识别”不重新开麦；是否自动重试只由配置的重试次数决定。
- 重试状态与错误：自动重试等待及重试请求期间显示“正在重试（n/m）…”；手动“重试识别”期间显示“正在重试…”。重试和最终失败时，状态下方显示最近错误摘要与原始诊断（过长会截断，悬停可看完整内容）。成功或开始新录音后清除。
- 识别完成：文本插入当前光标处；输入框发送按钮由草稿状态驱动。此后由用户点击发送按钮或手动按 Enter 才发送；插件不拦截手动 Enter/Ctrl+Enter。
- 失败操作按钮：**重试识别**与“插入”采用 DSH 小号按钮样式（28px 高、圆角、内描边或 ghost 悬停反馈），其中“重试识别”带重试图标；“重新录音”保持官方同款 32px 圆形图标按钮。
- 不再提供“识别成功后自动发送”开关；历史浏览器设置 `localStorage['dsh-voice-enhance.settings.v1']` 会被忽略。
- 音频只保留在当前页面内存；成功、取消、卸载、刷新或 10 分钟过期后不再保留（生产构建无 TTL 测试探针）。后台识别完成时只保留待补入文本。

## 配置字段

在插件页留空即使用协议默认值；默认值也以灰色占位符显示。

| 提供商字段 | 默认值 / 选值 | 说明 |
| --- | --- | --- |
| `name` | 必填 | 识别器显示名；同一配置内不可重名 |
| `protocol` | `openai` / `dashscope` | 新建时默认 OpenAI 兼容；决定协议、默认地址与模型 |
| `baseUrl` | OpenAI：`https://api.openai.com/v1`；DashScope：`https://dashscope.aliyuncs.com/api/v1` | 可填基址或完整端点；仅 http(s)，拒绝账号、查询参数、片段。千问 AI 平台的 Qwen-Audio-ASR 需填该地域的接入地址，例如北京：`https://cn-beijing.maas.qianwenaiapi.com/api/v1` |
| `model` | OpenAI：`whisper-1`；DashScope：`qwen3-asr-flash` | 请求中的模型名 |
| `apiKeyMode` | `env` | `env` 读取环境变量；`value` 使用直填值 |
| `apiKeyEnv` | OpenAI：`OPENAI_API_KEY`；DashScope：`DASHSCOPE_API_KEY` | `env` 模式下 Host 进程读取的变量名 |
| `apiKey` | 未设置 | `value` 模式的直填 Key，secret 字段：界面不回显，可单独清除，保存到 profile 配置 |
| `id` | 自动生成 | 内部语音识别器注册 id，无需填写 |

自动重试字段：`retryMax` 默认 `5`（0–50）、`retryInitialDelayMs` 默认 `500`（0–60000）、`retryMaxDelayMs` 默认 `10000`（0–300000）、`retryBackoffFactor` 默认 `2`（1–10）、`retryJitterRatio` 默认 `0.1`（0–1，对称抖动，0 关闭抖动）。

请求：OpenAI 兼容模式为 `POST {baseUrl}/audio/transcriptions`，`multipart/form-data` 字段 `model` 与 `file`（`recording.wav`，`audio/wav`）。DashScope 模式为 `POST {baseUrl}/services/aigc/multimodal-generation/generation`：Qwen3-ASR-Flash 发送 `input.messages[].content[].audio`（`data:audio/wav;base64,...`）与 `parameters.asr_options.enable_itn = true`，读取 `output.choices`；Qwen-Audio-3.x-ASR-Flash 发送 `content[] = { type: "input_audio", input_audio: { data } }`、`parameters.format = "wav"`、`parameters.sample_rate = "16000"` 和请求头 `X-DashScope-SSE: disable`，读取 `output.text`。单次转写超时 60 s，音频上限 8 MiB / 120 s，响应体上限 256 KiB。

千问 AI 平台（`platform.qianwenai.com`）的 Qwen-Audio-ASR 使用地域接入地址，API Key 也必须属于同一平台和地域；北京示例：`https://cn-beijing.maas.qianwenaiapi.com/api/v1`。只填协议默认地址 `https://dashscope.aliyuncs.com/api/v1` 不能调用该模型。

API Key 直填值保存在 profile 配置中，界面只写不回显；不希望明文落盘时请使用环境变量。环境变量由 Host 进程读取，修改后需重启 Host。`apiKeyMode` 为 `env` 时不回退到直填值，为 `value` 时不回退到环境变量；缺失时请求不携带 `Authorization`（适用于无密钥本地服务）。

## 构建与测试（非付费）

```sh
npm test            # 生产构建 -> 产物检查 -> 全部 Node 测试
npm run check       # 只检查当前构建产物（需先 build）
npm run build       # 生产构建：lib/client.js、lib/index.js、lib/provider.js
npm run build:test  # 测试构建（带 window.__voiceEnhanceTest 探针）；测完务必再 build
```

- 当前测试：**23 个测试全部通过**。覆盖双协议端点/请求/响应解析（含 Qwen-Audio-ASR 的 `input_audio`/`output.text`）、两种 API Key 模式、动态多提供商注册/改名/删除、错误诊断提取与截断、Config 默认值/secret 校验、浏览器端重试归一化/指数退避与抖动、探测音频 WAV/base64、离场后的后台继续判定、插件页槽注册与产物检查。
- 运行时 `require` 只有 `react`；客户端没有 import 任何 Harness Client 包。Host 模块依赖 DSH 安装自带的 `@deepseek-ai/schemastery`、`@deepseek-ai/dsh-experimental-speech-to-text`，不额外打包依赖。
- 测试构建的探针字段与 TTL 见 `docs/DEV-HANDOFF.md`；生产构建无探针/无 `VOICE_CLOUD_PAID_OK`。
- 真实麦克风与真实第三方识别端点未由自动化测试调用；自动化测试只使用 loopback mock。

## 已知限制

- 依赖 experimental 的语音/槽位/插件管理器/设置接口；升级 DSH 后需回归输入框麦克风、失败重试、录音中发送按钮、自定义提供商增删改与后台提交。
- 发送/停止按钮通过官方多语言 `aria-label` 与 SVG 形状启发式识别；官方界面结构变化可能导致录音中发送按钮失效。
- 自动重试固定使用同一段音频与同一 provider，不自动回退；需手动“重新录音”换新音频。
- 自定义提供商不会加入自动顺序，必须显式选择；仅支持 OpenAI Audio Transcriptions 与 DashScope 原生多模态生成，不支持 Chat Completions 音频输入或流式识别。Qwen-Audio-ASR 的请求结构按模型名识别（`qwen-audio-3.1-asr-flash`、`qwen-audio-3.0-asr-flash`），其他 DashScope 模型使用 Qwen3-ASR-Flash 格式。
- OpenAI 兼容模式的 DashScope `/compatible-mode` 等其他协议路径未经官方保证；如需 DashScope 模型请选择 DashScope 协议。
- 直填 API Key 虽在界面不回显，但仍以明文存储在 profile 配置中。
- 连通性检查会发送约 1 秒测试音频，可能产生少量费用；Qwen-Audio-ASR 对无语音测试音频返回 400 `asr_response_have_no_words` 时，显示为“连通性正常（测试音频未识别到文字）”；其他模型若拒绝测试音频，会显示“服务可达，但测试音频被拒绝”及原始诊断。
- 官方语音输入页顶部仍使用 DeepSeek 计费/说明文案；本插件不再追加计费区块。
- 后台继续依赖当前浏览器页面存活：切换页面/会话/标签页有效，关闭或刷新页面会中止请求。识别完成但尚未回到原会话的文本仅保存在本页内存。

## 许可

MIT，见 [LICENSE](LICENSE)。本插件为独立实现，未复制官方源码；说明见 [NOTICE.md](NOTICE.md)。
