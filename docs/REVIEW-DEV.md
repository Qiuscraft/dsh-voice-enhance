# 语音输入增强（dsh-voice-enhance）开发审核（B）

- **结论：不通过（架构主线可行；修正 4 项必须修改后复审）**
- 审核人：B（voice-upgrade-b，开发可行性）
- 日期：2026-12-26
- 基线：DSH `0.3.0-rc.4`，安装目录 `C:\Users\qiuju\AppData\Local\npm-cache\_npx\248517fe40313f6a\node_modules\@deepseek-ai\`
- 审核范围：只读审核 `docs/DESIGN.md`、官方语音包源码与 DSH 插件文档；未写实现、未安装、未改官方包/profile、未启动测试。
- 说明：下文“已核实”只代表源码/文档层面的核对；标“待 dev 实测”的行为本次未运行验证。

## 0. 结论摘要

设计的方向和主要技术判断成立：

- `conversation.input.activity` 是单占位槽；同一槽位可以在**不同 priority** 共存，最低 priority 胜出，渲染器只挂载胜出者。因此 `priority: -1` 的影子入口在源码机制上可行，卸载后官方组件会自动恢复；官方准备/Provider/语言设置卡仍在另外两个槽中，不受影响。**这是本设计最关键的可行性点，已核实。**
- 复用官方 `speech` Remote、`inputActions.captureInsertion/insertText/submit`、`useInput` 的路径基本正确。`InputActions` 里 `insertText` 其实是**同步返回 boolean**（文档里的“asynchronous text”指业务语义，不是 Promise）；同步 `insertText → submit` 在源码上可行，`submit()` 读取的是编辑器当前 projection，而不是 React 上一帧快照。仍建议按设计在 dev 第一步实测。
- 新增独立 Host provider bundle、通过 `ctx.speechToText.register()` 注册、由官方 `catalog/follow` 自动发现，与官方 provider 共存的架构可行；不修改、不 fork 官方包的要求可满足。
- WAV 仅存浏览器内存、失败保留、成功后清除、取消/切会话/卸载清理、自动发送默认关闭并只提交一次，这些设计与需求一致。

但设计文档里有 4 处**照稿实现会出问题或越过自动发送安全边界**，必须先改：

1. 客户端槽注册写成了直接 `ctx.slots.register()`，缺少 `ctx.slots.inject()` 的等待/重装语义。
2. 客户端计划在运行时加载 `@deepseek-ai` 的 Client 包（primitives、api-gateway 等）；当前 DSH 插件规范明确禁止这样做。
3. 自动发送条件声称从 `useInput` 的“最新快照”验证 `!locked` 和 `sessionId`，但 `InputState` 里没有这两个字段；`locked`/`sessionId` 来自 props，在 await 之后可能过期。
4. 新增 Host provider 未写明 `inject = ['speechToText']`；官方 provider 依赖加载顺序，按稿直接访问 `ctx.speechToText` 可能失败。

因此本次结论为**不通过**。修好上述四项后可进入开发，不需要改变“独立增量 + 影子占位”的架构；是否复审由 lead/A 决定。

## 1. 已核实成立的部分

### 1.1 priority 影子机制

- 单占位槽的注册只禁止**相同 priority**：`src/client/index.ts:1277-1284` 的报错文案就是 “register at a different priority to shadow it (lowest renders)”。官方 `VoiceInput` 未指定 priority，即默认 `0`；本插件用 `-1` 不会与官方冲突。
- 槽内条目按 priority 升序稳定排序：`dsh-client-ui-slots/src/client/index.ts:1353-1362`。
- `entriesOfSlot()` 对 single 槽只取第一个有效条目：同文件 `:1430-1449`。
- single 槽渲染只挂载 `entriesOfSlot(slotKey)[0]`：`dsh-client-ui-renderer/src/client/scoped-slots.tsx:1489-1493`。因此不会同时挂载两个麦克风。
- 注册 disposer 会从槽中移除条目并触发重渲染：`dsh-client-ui-slots/src/client/index.ts:1383-1388`。本插件停用后，官方 priority 0 的条目重新成为胜者。
- 官方三个槽是分别注册的（`dsh-experimental-client-ui-voice-input/src/client/mount.ts:65-73`），活动槽被影子接管不影响 `plugins.bundle.config` / `plugins.bundle.activation` 的官方准备、Provider、语言和设备设置。
- 官方 `speech` Remote 由官方客户端插件在激活时 `$mount`（`mount.ts:83-88`），不随 `VoiceInput` 是否渲染而撤销。因此本插件只消费 Remote、不重复挂载，方向正确。

注意：上述是**源码机制**上的确认，真实 dev 页面的首屏渲染、HMR、启用/停用插件后的恢复仍需第一步实测（设计 §8 未决 1 已正确列出）。

### 1.2 输入与提交接口

- `InputActions` 契约：`dsh-client-ui-conversation/src/client/contract/input.ts:258-286`。`captureInsertion(): TokenSpan`、`insertText(...): boolean`、`submit(): void` 都在公开的 per-session action face 中。
- `insertText` 实际实现（`src/client/input/facade.ts:186-190`）先判断提交冻结与 `span.draftRev` CAS，再调用 `draftEditor.insertAsyncText`；后者通过 `applyEdit` 使用 `editor.update(..., { discrete: true })`（`src/client/input/editor/runtime.ts:154-163,319-324`）。discrete update 在调用返回前提交，`onEditorUpdate` 同步更新 revision。
- `submit()` 不是从 React state 取草稿，而是从 `this.projection.clipboardText`、`this.projection.occurrences` 和 `this.attachmentIds` 取当前值（`src/client/input/facade.ts:469-502`）。所以 `insertText` 返回 true 后同步 `submit()` 在源码路径上是可靠的，不会拿到“上一帧草稿”。设计里“异步插入”的措辞应改为“业务语义上的异步文本插入；返回 boolean 同步”，避免实现者误写成 `await` 或 Promise 判断。
- `InputActions.submit()` 固定调用 `this.submit('queue')`（`facade.ts:196`），所以自动发送走 `queue` 语义，设计已说明无法读取 `busyEnter` 偏好；这是当前公开接口的限制，不是设计遗漏。
- 活动槽 owner 传入 `locked/onActiveChange`（`contract/slots.ts:671-675`），`onActiveChange` 必须上报展开状态并在卸载时复位；设计已覆盖。

### 1.3 Provider 共存

- `speechToText.register(provider)` 要求 `languages` 包含 `auto`、重复 id 抛错（`dsh-experimental-speech-to-text/src/index.ts:81-91`），注册返回 disposer；`snapshot()/follow()` 会把新 provider 暴露给官方设置页（`:117-147`）。
- `resolve()` 按显式 providerId 或保存的 `selection` 解析，`transcribe()` 只调用已解析的 provider，不做静默 fallback（`:234-266`）。
- 官方 DeepSeek provider 本身也是独立 Host 插件，用 `inject = ['speechToText', 'deepseekAuth']`、`ctx.effect(() => ctx.speechToText.register(...))`（`dsh-speech-to-text-deepseek/src/index.ts:21-22,48-53`）。本设计“独立 Host-only provider bundle”与官方结构一致。
- `SpeechCatalog` 只有 provider/selection/上限，不含 `autoOrder`（`dsh-experimental-api-speech-to-text/src/types.ts:22-25`）；因此设计里“客户端取不到 autoOrder，回退目标用启发式”的判断是对的。

### 1.4 官方语音包未被修改

设计的“只新增本插件 bundle 和可选 provider bundle、官方 5 行语音栈与 `ui-voice-input` 保持启用”满足不改官方包、不 fork。只要按第 2 节修正客户端注册和 import 方式，官方 `node_modules` 无需改动。

## 2. 必须修改项（阻塞）

### B1. 槽注册必须走 `ctx.slots.inject()`；并写清模块级 inject

**设计位置**：§3.2 “客户端……manifest”，§3.3 “本插件 `ctx.slots.register({...}, VoiceEnhanceInput)`；`register` 的返回 disposer 交给插件生命周期”，以及 §3.8 的 `plugins.bundle.config` 注册。

**问题**：

- `ctx.slots.register()` 直接调用时要求目标槽**此刻已经声明**，否则抛 `slot "..." is not declared`（`dsh-client-ui-slots/src/client/index.ts:1269-1272`）。`conversation.input.activity` 由 `dsh-client-ui-conversation` 声明（`dsh-client-ui-conversation/src/client/contract/slots.ts:686`）；客户端插件的加载顺序不保证 conversation 先于本插件。
- 即使首屏碰巧顺序正确，conversation 插件重挂/重载时，直接 `register` 也不会自动重装。
- 这不是可选的编码风格：所有官方插件都通过 `ctx.slots.inject(owner, () => ctx.slots.register(...))` 注册，例如官方语音 `mount.ts:65-73`。`dsh-cordis-client-runner/src/client/slot-catalog.ts:74` 明确写：“Wrap every registration in `ctx.slots.inject(key, () => ctx.slots.register(...))`. A slot exists only while the entry that declared it is mounted, and registering into an undeclared slot throws; `inject` runs your registration when the declaration is (or becomes) live and re-runs it if the owner remounts.”
- 本插件还有 `plugins.bundle.config` 的注册，同样必须用 `ctx.slots.inject`，不能只在 `apply` 里直接 `register`。

**必须改成**（示例）：

```js
// client 模块
export const inject = ['remote', 'slots', 'locale']

export async function apply(ctx) {
  // 等待官方客户端插件挂载 speech Remote；不要自己 $mount
  await ctx.inject(['remote.speech'], (scope) => {
    // 注册后由 slots.inject 负责在槽声明消失/重建时释放和重装
    scope.slots.inject('conversation.input.activity', () => scope.slots.register({
      name: 'conversation.input.activity',
      priority: -1,
      locale: NS,
      inject: () => actions,
    }, VoiceEnhanceInput))
    // 自己的设置卡同理
    scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
      name: 'plugins.bundle.config',
      key: 'dsh-voice-enhance',
      locale: NS,
      inject: () => actions,
    }, VoiceEnhanceSettings))
  })
}
```

实现时可按官方 `mountVoiceInput` 的写法保留 disposer 和 `ctx.effect`；关键是**不能裸 `register`，不能自己 `ctx.remote.$mount()`**。`ctx.inject(['remote.speech', ...])` 要等待官方 Remote 就绪，不要求本插件先于或后于官方加载。

> 同一 priority 冲突（例如另一个第三方也注册 `priority: -1`）会抛错。设计已提示；建议实现时捕获注册异常并给出可诊断信息，至少保证不是整页崩溃、官方麦克风仍可用。这是非阻塞增强。

### B2. 客户端禁止运行时加载 Harness Client 包；改为只依赖 React 和自有代码

**设计位置**：§3.2 “客户端只使用平台模块（React、primitives、slots、locale、store、`@deepseek-ai/dsh-api-gateway/client` 的 `RemoteStreamCarrierError` 等，与官方一致）”，§3.4 “用官方 `@deepseek-ai/dsh-client-ui-primitives/client` 的 Button/StateDot/Tooltip 与图标”。

**问题**：

- 这是当前文档明确禁止的第三方插件做法：`dsh-doc/references/practices.md:36` 写 “Do not `require('@deepseek-ai/dsh-client-ui-primitives')` or load any other Harness Client package as a module; `dsh.client.inject` entries only order activation and stay allowed.” 同文档 `references/verification.md:5` 也把“插件未 import 任何 Harness Client 包”列为验收项。
- 官方语音包能 import primitives，是因为它属于官方构建产物并自带相应模块表；第三方插件不应复制其运行时依赖。官方 `lib/client.js` 里大量 `require("@deepseek-ai/...")` 是 DSH 内部打包/模块表的结果，不是第三方应依赖的公共 API。
- 这些包属于 experimental / 内部模块，升级后模块表、路径或类名变化会直接让插件 slot 崩溃。
- `RemoteStreamCarrierError` 也没有必要运行时 import：`dsh-api-gateway/src/client/stream-client.ts:14-22` 明确写重连判断只看 `error.code === 'gateway/carrier-lost'`，并说明 `ended` 回调可以返回一个携带该 code 的普通 `Error`。自建读写即可。
- `ctx.slots`、`ctx.locale`、`ctx.remote` 是 Cordis 服务（通过 `inject` 或 `ctx.inject` 取得），不等于 `require('@deepseek-ai/...')`。设计应区分“服务注入”和“运行时 import 包”。

**必须改成**：

- 客户端 bundle 的运行时 `require` 仅限 React / `react/jsx-runtime` 等 loader 明确提供的基线；所有 `@deepseek-ai/*` 引用改为 `import type`（类型在构建时擦除）或全部移除。
- 不 import `@deepseek-ai/dsh-client-ui-primitives/client`。按钮、状态点、Tooltip、图标、样式按官方 `src/*.tsx` / `*.module.css` 的行为和 `--dsw-alias-*` 主题 token **自行实现/重命名类名**；不要依赖官方 CSS module 的内部类名。
- 不 import `@deepseek-ai/dsh-api-gateway/client`。需要 carrier 失败时，返回 `Object.assign(new Error(...), { code: 'gateway/carrier-lost' })` 即可；或者直接使用 `ctx.remote.speech.follow` 的失败路径。
- 不 import `@deepseek-ai/dsh-client-store` / locale / slots / conversation 等运行时模块；用 React `useState/useSyncExternalStore` 自建小型订阅源即可。`ctx.locale` 的注册通过服务方法完成，不需要 import 其 Client 包。
- 包 manifest 的 `dsh.client.inject` 仍可列包名用于**激活排序**，但不要因为它列了就运行时 import。`external` 只放真正的外部模块（如需要），不要把禁用的 Harness Client 包当外部依赖。
- 构建验证项增加：“打包产物中 `grep` 不到 `@deepseek-ai/` 的运行时 require（type import 已擦除）；页面 console 没有 `slot entry crashed`”。

> 这一项会改变 §3.2/§3.4/§3.7 的部分实现描述，但不改变影子方案本身。

### B3. 自动发送的“最新状态”守护不完整：`locked`/`sessionId` 不在 `useInput` 里

**设计位置**：§3.6 条件 3 “提交前最新快照（`useInput` 的 ref）仍为：`phase === 'plain'`、`attachmentIds.length === 0`、`occurrences.length === 0`、`!locked`”；§3.6 条件 6 “当前组件仍挂载、仍是同一 `sessionId`”。

**问题**：

- `InputState` 的字段只有 `draft / attachmentIds / draftRev / phase / claim / occurrences / queue`（`src/client/contract/input.ts:297-322`），**没有 `locked`、`sessionId`**。这两者来自槽 owner/session props（`contract/slots.ts:671-675` 与 `:514-521`）；在 `finish()` 的 `await transcribe()` 之后，闭包里的 `locked`/`sessionId` 可能是旧值，`useInput` 的 ref 也拿不到它们。
- `locked` 不只是提交 phase：`InputBar` 里 `locked = removed || inert || !live || blocked !== undefined`（`src/client/skeleton/InputBar.tsx:159-160`）。如果转写期间出现 block、会话失活或 workspace 关闭，可能仍是 `phase: 'plain'`，但 `locked` 已变 true。此时自动 `submit()` 会越过“!locked”的承诺。
- `attachmentIds`/`occurrences` 也来自 `useInput` 的最近一次**渲染**快照，不是同步可读 store。转写 Promise 与“用户刚加附件但 React 尚未重渲染”存在很窄的竞态窗口。自动发送属于低容错路径，不能只靠“通常已经重渲染”的假设。
- 另，设计伪代码在 `insertText` 后用 `fresh` 检查状态，但 `insertText` 本身会同步改变 `draft`/`draftRev`；这部分不应作为“用户又改动了草稿”的证据，真正能证明改动的是 `insertText` 的 CAS 返回值，以及插入后 `draftRev` 是否又被推进。需在实现中分清。

**必须改成**：

- 用 `useRef` 保存最新的 `locked`、`sessionId`（每次 render 更新）；`finish()` 在 `await` 返回后读取 ref，而不是捕获旧闭包。
- 对输入状态，不要在 `insertText` 之后立刻用上一帧 `useInput` 做最终判断。建议二选一：
  1. 插入成功后只设置 `pendingAutoSend`，在随后的 `useEffect/useLayoutEffect`（或显式 post-render 检查）中读取最新 `useInput`、`lockedRef`、`sessionIdRef`，再决定是否 `submit()`；`submitted` 一次性标记仍在 effect 中落。
  2. 若坚持同步发送，则至少用最新 `lockedRef`/`sessionIdRef`，并在调用前重新 `captureInsertion()` 校验最新的 `draftRev` 未再变化；对附件/引用，必须明确承认 React 渲染窗口并加 post-render 复查。更推荐方案 1。
- 在“插入成功 → 待提交”的间隙，若 `autoSend` 被关闭、会话切换、`locked` 变更、附件/引用新增，应保持文本在草稿并取消自动发送（或重新判定），**不得**继续提交。
- 需有测试：转写中 `locked` 从 false 变 true、会话切换、附件在转写结束前刚加入、`autoSend` 在转写中被关闭；均断言 `submit` 调用 0 次或只提交符合条件的一次。

> 这不是要求放弃“同一 tick 插入+提交”的发现：源码上同步路径成立。但如果要同时满足“最新状态”和多条件安全守卫，post-render 提交更稳，且不改变用户可感知的自动发送结果。

### B4. Host provider 必须声明 `inject = ['speechToText']`，并明确注册生命周期

**设计位置**：§3.10.1 “`apply(ctx, config)` 内 `ctx.speechToText.register(provider)`，并在 `ctx.effect` 中归还 disposer”。

**问题/补充**：设计描述了 `ctx.effect`，但未写 `inject`。若 provider bundle 先于 `speech-to-text` 加载，`ctx.speechToText` 不存在，注册会失败。官方 DeepSeek provider 的做法是 `export const inject = ['speechToText', ...]`（`dsh-speech-to-text-deepseek/src/index.ts:21-22`），再在 `apply` 中 `ctx.effect` 注册。

**必须补充到实现约定**：

```js
export const inject = ['speechToText']
export const Config = /* z.object(...) */
export function apply(ctx, config) {
  const options = resolveOptions(config)
  ctx.effect(() => ctx.speechToText.register({ info, preparation, transcribe }), '...')
}
```

- `Config` 至少覆盖 `providerId`、`model`、`baseUrl`、`apiKeyEnv`、`timeoutMs`、`context`、`maxRequestBytes`；`baseUrl` 写明确切默认值。
- 读取 `DASHSCOPE_API_KEY` 可以，但要说明 web/桌面启动方式可能不继承 shell 环境；至少支持 `apiKeyEnv` 配置，或在实现阶段确认 DSH 的 credentials 路径。严禁把 key 写入前端 bundle、日志或错误消息。
- Provider bundle 作为独立 package 时，需要自己的 `package.json` 展示元数据/`locale`/`icon`/`files`、`engines.dsh`；`engines.dsh` 建议按 `references/dsh-version.md` 用 `^0.3.0-rc.4`（当前版本带 prerelease 时必须接受 `-rc.4`）。设计中的 `>=0.3.0-rc.4 <0.4.0-0` 范围可用，但不如文档推荐写法直接。
- `preparation` 在缺 key 时用 `failed` 还是“ready 但调用时报错”仍是未决 5；两种都可行，但必须在 dev 看官方设置页文案后定，不能两种都写进实现。

## 3. 非阻塞建议

1. **回退按钮的文案与目标**：现在按钮叫“改用官方识别重试”，但实际目标按 `deepseek-asr → sensevoice-local` 启发式选择，可能不是用户当前 `autoOrder`/会话内选中的 provider。建议按钮直接显示目标，如“改用 DeepSeek 识别重试”/“改用本地 SenseVoice 识别重试”，避免云端/本地隐私预期不一致；若用户改过 autoOrder 导致目标不符合预期，至少要在设置页说明。该启发式是因 `SpeechCatalog` 不暴露 `autoOrder`（已核实），属于官方接口限制，不是本插件的错误。
2. **C' 降级方案不够具体**：设计在 §3.1 给了“禁用官方 `ui-voice-input` 行 + 自挂 Remote + 重做设置入口”的方向，但没有写清具体 patch 行如何覆盖、`speech` Remote descriptor 从哪里取得、官方准备/设置卡如何重建。由于影子机制已由源码确认可行，C' 不需要现在展开；但建议列为“若 dev 第一步失败才启动的 contingency”，并先做一次最小验证，不要等到开发中临时选型。
3. **工作量偏乐观**：官方 `VoiceInput.tsx` 约 232 行、`audio.ts` 约 175 行，另有 1000+ 行 locale 与独立的准备卡；本插件还要新增重试、自动发送、冲突、TTS 生命周期、设置卡和 E2E。建议按以下口径重估：
   - 主插件 MVP（不含云 provider）：约 3–5 人日；
   - 含 Qwen provider、dev 真实冒烟与修复：约 5–7 人日；
   - 讯飞 V2.0 另加 1.5–2.5 人日。
   设计表中的 1.5–2.5/2–3.5 适合“只做最小 UI + 单元测试”的乐观情形，不适合还包含官方实验 API 回归和真实页面的交付。
4. **云 provider 的范围**：当前 §0/§7 把 Qwen 写成可选，MVP 甚至不含它。如果本期目标包含改善“中英混合/术语”的识别质量，建议至少交付一个云 provider 并用设计的 15–20 条样例做 A/B；否则本期只解决了“保留音频重试 + 自动发送”，没有解决用户最初的识别质量痛点。保持“未 A/B 前不设为默认”的原则，按 `references` 中的候选顺序先实现接入成本最低者即可，但不要把它写成绝对“效果第一”。
5. **Qwen 接入细节**：设计只写“默认取官方兼容端点”，实现前要固定完整 base URL、`input_audio` 请求体、`asr_options` 位置、错误体解析和响应上限，并用真实 key 冒烟；这些外部 API 结论不能只靠文档引用。失败分类中 401/403 不要混淆账号问题与 key 无效；错误日志只保留状态码/分类，不打印 body、base64、key。
6. **隐私表述**：“清除音频”在 JS 里只能释放引用/让 GC 回收，不能承诺安全擦除内存；设置卡/详情页可写“成功/取消后不再保留引用”，不要写“彻底删除内存”。TTL 建议在每次可见性恢复时也检查时间戳，而不仅依赖定时器（后台页面定时器会被节流）。
7. **构建方式**：设计提到 tsdown/esbuild，但没有给出 `lib/client.js` 的 `window.__ModuleLoader__.load({ id, factory })` 包装、外部模块处理、开发 watch 和安装命令。第三方客户端 bundle 的构建是最早的技术风险之一，建议把“构建产物能在 dev 加载并注册一个最小槽”列为脚手架第一项，不要和业务开发混在一起估时。
8. **文档措辞**：§2.4/§3.6 把 `insertText` 叫“异步文本插入”。请明确它返回 `boolean` 且是同步的；“异步”只指识别结果在时间上的异步。否则实现者容易用 `if (!promise)` 或 `await insertText` 而写错。
9. **安装流程**：§6.1 的 `dsh plugin --profile web add <包路径/tarball>` 与当前 DSH 文档推荐的 `plugin_manager.install_bundle` 流程可能不一致；按 lead 既有插件管理流程执行即可，不要把命令写死为必须步骤。dev 先启用官方语音 bundle、再装本插件，符合“先 dev 后 web”要求。
10. **同 priority 冲突**：若另一个第三方使用了 `priority: -1`，本插件注册会抛错；建议捕获并给出“语音增强未接管，官方麦克风仍可用”的诊断，而不是让激活失败影响页面。若对方用更低的 priority（如 -2），本插件静默不显示、官方也不显示；README 应说明“只有一个 activity 入口生效”，避免用户以为插件坏了。

## 4. 源码证据索引

以下路径均在 `...\node_modules\@deepseek-ai\` 下；行号按 0.3.0-rc.4 核对。

- 槽 priority/单占位/渲染：
  - `dsh-client-ui-slots/src/client/index.ts:1199-1205`（影子说明）、`1277-1284`（同 priority 才冲突）、`1353-1362`（排序）、`1383-1388`（disposer）、`1430-1449`（entriesOfSlot）
  - `dsh-client-ui-renderer/src/client/scoped-slots.tsx:1489-1493`（single 只渲染第一个）
  - `dsh-client-ui-conversation/src/client/contract/slots.ts:686`（activity 为 single）、`671-675`（locked/onActiveChange）、`514-521`（useInput/inputActions/sessionId 的 standard props）
- 官方语音 UI：
  - `dsh-experimental-client-ui-voice-input/src/client/mount.ts:20,65-73,83-88`
  - `.../VoiceInput.tsx:96,129-157,158-181,198`
  - `.../readiness.ts:20-40`
- 输入与提交：
  - `dsh-client-ui-conversation/src/client/contract/input.ts:258-286,297-322`
  - `dsh-client-ui-conversation/src/client/input/facade.ts:183-197,469-502`
  - `dsh-client-ui-conversation/src/client/input/editor/runtime.ts:154-163,319-324`
  - `dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:159-160`（locked 来源）
- 官方插件规范：
  - `dsh-agent-preset/skills/dsh-doc/references/practices.md:36-37`
  - `.../references/verification.md:5`
  - `.../references/ui-plugin.md:3,9`
  - `.../references/host-plugin.md:60-67`
  - `dsh-cordis-client-runner/src/client/slot-catalog.ts:74`
  - `dsh-agent-preset/skills/dsh-doc/references/dsh-version.md:1-11`
- 语音 Host/Remote：
  - `dsh-experimental-speech-to-text/src/index.ts:81-91,117-147,149-163,234-266`
  - `dsh-experimental-speech-to-text/src/types.ts:16-25,95-96,140-150`
  - `dsh-experimental-api-speech-to-text/src/types.ts:22-25`
  - `dsh-speech-to-text-deepseek/src/index.ts:21-22,48-53`
  - `dsh-experimental-voice-input-bundle/cordis.patch.yml:1-16`
- 客户端错误重连：
  - `dsh-api-gateway/src/client/remote-stream.ts:24-36`
  - `dsh-api-gateway/src/client/stream-client.ts:14-22`（按 code 判断 carrier loss，可用普通 Error）

## 5. 待 dev 实测（不属于本次只读审核失败项）

1. `priority: -1` 首屏渲染、启用/停用/HMR 后官方麦克风恢复，页面上确实只有一个 activity 入口，官方设置/准备卡仍可打开。
2. `insertText` 返回 true 后 `submit('queue')` 在真实页面上的草稿/附件/引用行为；`locked` 变化和会话切换时的自动发送守护。
3. 官方语音设置页中 `qwen3-asr` 的展示、`preparation` 缺 key 状态、语言菜单和选择持久化。
4. Qwen3-ASR-Flash 的真实请求格式、延迟、错误分类、计费与 15–20 条 A/B。
5. 音频不落盘、TTL 清理、跨会话/卸载取消、页面隐藏/恢复行为。

> 本次审核未运行上述任何测试；需要在 A 修正 B1–B4 后，由 C 按测试计划验证。

---

## 6. 第二轮复审（2026-12-26 晚，针对修订后的 DESIGN）

- 复审对象：`docs/DESIGN.md`（含 §9 逐项回应）与 `docs/REVIEW-TEST.md`（C 的 8 项）。
- 复审方式：只读源码、类型、设计文档与审核文档；未安装、未启动测试、未改官方包/profile、未改设计文档。
- **结论：不通过（余下阻塞项：C 的 B2、B7、B8 仍待 lead/用户拍板）**。本轮没有发现新的 B 级（开发可行性）阻塞；B1–B4 已解决，C 的 B1、B3、B4、B5、B6 在设计层面已解决。B7/B8 仅在交付云 provider 时阻塞；B2 影响自动发送的既定行为与验收，需先拍板。

### 6.1 B 的 4 项阻塞

| 项 | 结论 | 复核依据 |
|---|---|---|
| B1 `slots.inject` | **已解决** | §3.3 改为模块级 `inject=['remote','slots','locale']`，等待 `remote.speech` 后用 `scope.slots.inject` 注册 activity 与 `plugins.bundle.config`；不再裸 `register`，不自行 `$mount`。与官方 `mount.ts:65-73`、`slot-catalog.ts:74` 及 `practices.md:37` 的用法一致。 |
| B2 禁止运行时 import Harness Client 包 | **已解决** | §3.2/§3.4/§3.7 明确运行时只用 React/`react/jsx-runtime` 与自有模块；不 import primitives/locale/slots/store/api-gateway；carrier 丢失改成带 `code:'gateway/carrier-lost'` 的普通 Error；构建产物以 grep 为验收（§4.11）。与 `practices.md:36`、`verification.md:5`、`stream-client.ts:14-22` 一致。 |
| B3 自动发送最新状态/竞态 | **已解决（设计层面）** | §3.6.2 改为插入后 post-render `useLayoutEffect`：以该次提交的 `useInput` 快照 + `locked/sessionId/settings` refs + `expectedDraft` 精确匹配做闸门；附件竞态由提交快照捕获，引用/quote 由 `draftRev` CAS 拦截；4 个竞态、locked/会话/autoSend 关闭和 `submit` no-op 均列入 §4.5/§5.2。该方案不再依赖 `await` 后旧闭包或旧 ref，源码上成立；真实页面快照新鲜度仍按 §8.3 在 dev 验证。 |
| B4 Host provider 注册 | **已解决** | §3.10.1 明确 `export const inject=['speechToText']` 与 `ctx.effect(() => ctx.speechToText.register(...))`；并补了 Config、包元数据、`engines.dsh`、key 环境路径与错误映射。与官方 `dsh-speech-to-text-deepseek/src/index.ts:21-22,48-53` 一致。 |

**B3 的实现提醒（不新增阻塞）**：

- `submitted` 必须是本次录音的 **`useRef`/模块级标志**，不能是每次 render 新建的局部变量；否则 `setPendingAutoSend(null)` 触发的下一次 render 会让新闭包丢失已提交标记。设计已写“闭包/ref”，实现时固定为 ref。
- `useInput` 必须订阅完整的 `InputState`（至少含 `phase/attachmentIds/occurrences/draft`）；若实现时只选字段，要确保提交边界使用的快照包含 §3.6.2 的全部条件。
- effect 内所有提前 return 都必须执行“清 `pendingAutoSend` + phase 回 idle + 上报 inactive”，且只执行一次；这与设计文字一致，建议列为代码审查清单。
- `expectedDraft` 的精确相等是正确方向：若官方 `insertAsyncText` 对换行/占位符做规范化导致正常文本失配，应按设计修改 `composeExpected` 精确模拟，**不得**退化为“非空且 phase plain 就发送”。

### 6.2 C 的 8 项状态

| 项 | 状态 | 说明 |
|---|---|---|
| C B1 自动发送同步读法 + 4 竞态 | **已解决（设计层面）** | 与 B3 合并解决；已覆盖未重渲染附件、引用 chip、用户 Enter/sending、完成瞬间连按、`submit` no-op。 |
| C B2 `busyEnter`/queue 语义 | **未解决（待拍板）** | §3.6.1/§8.2-1 给出 (a) 排队（建议）、(b) 仅空闲、(c) 等官方 API；但未选定，且 §4.5 明说“拍板前不把忙时行为当既定通过条件”。B2 决定自动发送在 Agent 生成中的可观察行为，A 不能同时按三种语义实现。**需 lead/用户先选。** |
| C B3 空白/零宽绕过 | **已解决** | §3.5 定义 `isBlankText`（去 bidi/零宽格式字符后 `trim`）；不插入不提交、保留音频；§4.8 覆盖 NBSP、全角空格、零宽和混合空白。 |
| C B4 TTL 不可测 | **已解决** | §3.5/§3.8 生产固定 10 分钟；测试构建用 `__VOICE_ENHANCE_TEST__` + `window.__voiceEnhanceTest.ttlMs`；§4.12 定义 9:59/10:00、重试后重新计时、in-flight、过期 UI 和“无旧请求”。 |
| C B5 测试隔离/清理/生效时机 | **已解决（设计层面；执行需 lead 批 profile）** | §5.1 优先 `voice-test`，并给出共享 dev 的备份/窗口/mock/复位/会话清理清单；§5.1 定义停用不刷新、卸载刷新后恢复并记录实际。新建 profile 仍需 lead 批准，不影响设计通过。 |
| C B6 “不重新开麦/无残留”量化 | **已解决** | §3.7/§4.2/§6/§12 增加 `getUserMedia` 计数、音轨 `readyState`、SHA-256、无新请求/迟到丢弃、测试只读探针 `{phase,hasAudio,audioBytes,attempt,pendingAutoSend,submitted,retainedForMs}`（不含音频/文本）；§5.2 给独立 Playwright 假麦克风与存储/日志检查清单。 |
| C B7 回退目标 vs `autoOrder` | **未解决（待拍板；仅交付云 provider 时阻塞）** | §3.10.3/§8.2-2 给 (a) 固定启发式 + 显示目标名、(b) 显式官方优先 + auto 启发式（建议）、(c) 菜单选择；§4.10 的矩阵仍按“B7 拍板后”条件化，尚无唯一验收。另：按钮显示真实目标名已纳入（§3.4/§3.9），这点本身已解决。 |
| C B8 无 key 的 provider 契约 | **未解决（待拍板；仅交付云 provider 时阻塞）** | §3.10.1/§3.10.3/§8.2-3 给 (a) `preparation.failed` + 明示 message（建议）或 (b) ready + 录后 `api-key-invalid`；§4.10 也未定唯一断言。未配置 key 不默认选中、不误报“登录 DeepSeek”已明确。 |

### 6.3 修订是否引入新问题

本轮**未发现新的 B 级阻塞**；有两处实现/验证提醒：

1. **可选依赖的 await 方式**：§3.3 在 `apply` 内 `await ctx.inject(['remote.speech'], ...)`。这与官方语音插件等待自身 Remote 的写法一致，且设计已声明依赖官方客户端插件；但如果用户禁用官方 UI、`remote.speech` 永不出现，本插件 `apply` 可能长期 pending。请脚手架实测确认这不会拖住客户端激活/就绪；若会，改为不 await 的 `ctx.inject` 只监听并注册 UI（官方 UI 缺失时保持不显示）。不作为本轮阻塞。
2. **`insertText` 语义与 `expectedDraft`**：§2.4 已改为“同步返回 boolean”，正确；§3.6.2 的精确匹配会在官方规范化文本时**保守地不自动发送**，这是安全行为。需 dev 实测常见文本（换行、连续空格、`@`、Markdown、零宽字符）是否被误判为不一致；若失配，按设计修 `composeExpected`，不放宽条件。

### 6.4 对 ASR 供应商排序的说明

已核对 §3.10：官方 DeepSeek/SenseVoice 保持默认与回退，不设第三方为默认；讯飞 V2.0/腾讯混元 3.0 列为优先评估，Qwen3-ASR-Flash 降为候选；社区小样本已标注未独立复核。**该优先级调整不在本轮 B 阻塞范围内**；仍需 lead/用户决定是否把“至少交付一个云 provider + A/B”纳入本期范围（§8.2-4）。这不影响主插件的 B1–B4 结论。

---

## 7. 第三轮确认（2026-12-26 晚，DESIGN v3）

- **结论：通过（设计层面；可进入开发）**。B1–B4 继续关闭；C 的 B2 已拍板、B7/B8 本期 out of scope、共享 dev 已拍板；本轮未发现新的阻塞项。
- 说明：本文 §6.4 写于 lead 拍板前；v3 已明确“本期只交付主插件、云 provider 顺延下一期”，以本 §7 为准。

### 7.1 拍板项与设计一致性

| 拍板项 | 核对结果 |
|---|---|
| C-B2 = (a) 排队 | §3.6.1 已写死：自动发送走 `InputActions.submit()` 的 `submit('queue')`；Agent 生成中只入队一次、不 steer、不打断；§3.8 要求设置文案写“生成中自动发送会排队（不打断当前回答）”；§4.5 已列必测项，§5.2 E2E 已覆盖。与 `facade.ts:196` 的 `submit('queue')` 实现一致；(b)/(c) 明确不采用。**B2 关闭。** |
| 本期只交付主插件；B7/B8 下一期 | §0、§4.10、§5.4、§6.1/6.2、§7、§8.2 一致声明：本期不安装/不交付/不验收任何云 provider 或 provider bundle；B7 回退按钮、B8 无 key 契约不适用。§3.4/§3.9 的相应行已标 out of scope，本期状态机只有“重试识别/重新录音/✕/插入”，无跨 provider 回退按钮。**B7/B8 不再构成本期阻塞。** 下一期如恢复，按 §3.10.3 与 §4.10（原矩阵）再拍板。 |
| 共享 dev profile | §5.1 已按 C 的 B5 重写：不建 `voice-test`；窗口由 lead 协调；备份 `dev/package.json` 与 `cordis.patch.yml`；只增官方 voice bundle、本插件、测试 mock；记录并复位 `defaultProvider/autoOrder/language`；清理 mock、测试会话、临时配置；记录 dev 与 web 差异。**B5 在设计层面关闭**；实际窗口/备份路径由 lead 协调，不阻塞开发。 |
| 本期交付范围不含云 provider | §4.11 明确本期只新增主插件 bundle/包记录；B1–B4 中与 provider 相关的 B4 仍保留为下一期参考，但本期主插件不注册 provider。B1/B2/B3 不回退：§3.2/§3.3 的 `slots.inject` 与零 Client 运行时 import、§3.6.2 的 post-render 提交边界均保留。 |

### 7.2 新问题检查

**未发现阻塞项。** 保留以下非阻塞实现/验证提醒：

1. **`fallback` 测试动作残留**：§3.4 的 `data-voice-enhance-action="retry|rerecord|discard|insert|fallback"` 仍列了 `fallback`；本期没有回退按钮，建议删除或标注“下一期”，避免实现者误加回退入口。§3.10 的云 provider 内容已明确 out of scope，保留作下一期参考没有问题。
2. **`await ctx.inject(['remote.speech'])` 的可选依赖行为**：官方 UI 禁用时 `remote.speech` 永不出现，`apply` 可能长期 pending。请脚手架第一步确认这不拖住客户端激活/就绪；若会，改为不 await 的 `ctx.inject` 只监听并注册 UI（官方 UI 缺失时保持不显示）。不影响本期“必须启用官方 UI”的正式使用路径。
3. **B3 实现细节**：`submitted` 固定用 ref；`useInput` 订阅完整 `InputState`；`pendingAutoSend` 的 effect 所有分支都要清空并回 idle/上报 inactive。`expectedDraft` 精确匹配遇官方规范化时“宁可只插入不发送”；若 dev 失配，只修 `composeExpected`，不放宽条件。
4. **B6/测试构建**：探针与 TTL 覆盖仅测试构建；生产包不得读取 `window.__voiceEnhanceTest`。E2E 用独立 Playwright 假麦克风，不能用当前 browser_use 的默认实例。

### 7.3 B 审核在开发前的两个明确意见

1. **许可（§8.3 要求 B 定）**：建议**按行为重写** `audio.ts` 的录音/WAV 编码与 `readiness.ts` 的订阅逻辑，不直接复制官方源码；如实现阶段确需复用官方代码片段，必须在 `NOTICE` 保留 MIT 版权与许可声明。该决定不阻塞开发。
2. **开发第一步**：先做最小客户端 bundle + `slots.inject` + `priority:-1` 影子加载验证（官方麦克风不渲染、官方设置页仍可开），再实现录音/重试/自动发送；这是 §8.4 的第一个待实测项，不能等到功能完成后再发现构建/加载协议问题。

### 7.4 最终状态

- B1–B4：**已关闭**。
- C-B1、B3、B4、B5、B6：**已关闭（设计层面）**；C-B2：**已关闭**；C-B7、B8：**本期 out of scope，不适用**。
- 结论：**设计通过，可进入 A 开发**；§8.4 的 dev 实测项和 C 的测试通过仍是上线前的 gate，不是设计阻塞。
