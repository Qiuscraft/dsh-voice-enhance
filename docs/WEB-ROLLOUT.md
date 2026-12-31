# Web 上线方案 — dsh-voice-enhance（v0.1.0 原始方案；v0.2.0 增量见顶部横幅）

> ## ⚠ v0.2.0 增量（2026-12-27 12:31，A 只读核实）与当前 web 实际状态
>
> - **实现变化**：v0.2.0 把 Qwen3-ASR Flash 云识别（Host provider `qwen3-asr-flash`）、volatile `contextTerms`、主设置卡 provider 选择/计费/词表、官方语音 bundle 页 `plugins.detail.section` 计费区块内置进主插件。**不安装独立 `dsh-voice-asr-qwen`**；不安装额外云 provider/mock。`DASHSCOPE_API_KEY` 的 DSH 凭据已存在（本插件无 key 输入框、不打印）。
> - **web 当前已有 v0.1.0**：`C:\Users\qiuju\.dsh\profiles\web\package.json` 的 `dsh.profile.bundles` 已含 `dsh-voice-enhance`，依赖为 `file:C:/.../dsh-voice-enhance-0.1.0.tgz`；`node_modules` 中为 **0.1.0**（60404 bytes、无 Qwen），**不是本轮 A 安装的**（A 本轮未安装/未重启）；PID 18604 仍在服务。0.1.0 的安装点为回滚参照，勿删旧 tgz 直到 0.2.0 验证通过。
> - **v0.2.0 升级路径（替代下文“全新安装 0.1.0”的版本细节）**：在项目目录 `npm test`（当前 43/43）、`npm run build`（当前 `lib/client.js` 96373 bytes）→ `npm pack` 生成 `dsh-voice-enhance-0.2.0.tgz` → 备份 profile → Web **Plugins** 中对旧 0.1.0 执行卸载/更新（或用 Add plugin 安装 0.2.0 后 Enable now；按插件管理器实际提示）→ 等待 HMR（无重启，必要时只刷新浏览器；若返回 `restart-required` 走 §5 最短窗口）→ 按 `docs/CLOUD-ASR.md` §6 做 Qwen 用户自测。**当前 web 仍停留在 0.1.0，不会出现 Qwen，必须更新到 0.2.0 后才可测。**
> - 本文 §1–§9 写于 v0.1.0 全新安装时，其中“无云 provider / 不安装云 provider / 不测试云”等旧表述只作历史参考；安装/备份/回滚/HMR 机制仍适用，tgz/版本号相应改为 0.2.0；Qwen 选择、计费、词表与验收以 `docs/CLOUD-ASR.md` 为准。
> - 当前生产构建（v0.2.0）：`lib/client.js` 96373 bytes；`npm test` 43/43、`npm run check` 通过。A 本轮只改项目目录，未安装/重启 dev/web。

> 状态：**方案，尚未执行**。本轮不改 web profile、不安装、不重启、不触碰 3080 运行实例。
> 目标：DSH `0.3.0-rc.4`；`web` profile；当前实例 `http://127.0.0.1:3080`（公网入口 `https://laptop-1h57enet.tail3d140b.ts.net/`，PID `18604`）。
> 前置：C 的 dev 实测由 lead 收尾（已测范围通过，残余边界记录、不阻塞）；实现生产构建 `lib/client.js`（60,404 bytes，2026-12-27 01:47:58）已通过 `npm test`（14/14）与 `npm run check`。
> 本文所有“现状”均为 2026-12-27 早上只读核对；上线前请由执行人按 §3 重新确认一次。

## 0. 结论（先看）

1. **安装/加载本插件不需要重启 Host，前提是走插件管理器且当前 web 的 HMR 生效。** 当前 web 组合已包含 `plugin-manager`、`hmr`、`client-hmr`，启动方式为 `dsh web`（profile 上下文存在），HMR 被 `dsh-base` 默认启用；插件管理器文档明确“有 HMR 时配置变更立即生效、无 HMR 才需重启”，并且“有 HMR 时安装/启用/移除都交给 HMR recomposition”。本插件 Host 入口为空（只做标记），只增加一个客户端插件，是最适合 HMR 的场景。
2. **但“web 可热更新”有两个限定**：
   - 用 **Web 的 Plugins → Add plugin → Enable now**（或等价的 `plugin_manager` 工具）才会走插件管理器 + HMR；用 `dsh plugin --profile web add` **只相当于 pnpm add**，不选 bundle、不走热重载，不能单独完成上线。
   - 当前 HMR `root: []` **不监听工作区源码改动**。workspace 里改 `lib/client.js` 不会自动让 web 生效；后续更新要重新打包/重装（或在链接安装时通过插件管理器的操作触发 recomposition）。这不是“安装/启用”场景的阻塞。
3. **推荐上线路径（零 Host 重启）**：`npm pack` 生成本地 tgz → Web Plugins → Add plugin → 选绝对路径 tgz → Install → **Enable now** → 等待页面同步（必要时只刷新浏览器，不重启 Host）→ 按 §7 验收。若插件管理器结果出现 `restart-required`（`no-hmr` / `package-moved` / HMR pending）或启用后仅刷新浏览器仍不见插件，则停止并转 §5 的最短窗口流程。
4. **当前实际 `busyEnter` 是 `queue`，不是此前口头说的 `steer`**：`web/cordis.patch.yml:335-338` 与 `dsh --profile web --dump-config` 均为 `busyEnter: queue`（C 在 dev 临时改过 steer 并已恢复；web 未被改）。上线**不要顺手改**它；验收按现值 queue，若用户想改 steer 另行在 Settings 中调整并记录。插件本身在运行中会实时读取该值（`ctx.configForms.get('ui-conversation')`），不写死。
5. **`suggest-ghost` 当前 `llmEnabled: false`（自动补全关闭）**，在 `web/cordis.patch.yml:160-172`。本次安装**完全不触碰**该行及其配置。
6. 浏览器页面预期自动同步；若 5–10 秒内麦克风还没出现，**只刷新浏览器页面**（不是重启 Host）。如果刷新后仍没有或出现重启提示，才走 §5。

## 1. 核实：0.3.0-rc.4 下如何安装/加载，以及“无需重启”是否成立

### 1.1 安装方式与加载行为

| 方式 | 做法 | 记录到 profile 的内容 | HMR 下是否无需重启 Host |
|---|---|---|---|
| **本地 tgz（推荐）** | 项目根运行 `npm pack` 生成 `dsh-voice-enhance-0.1.0.tgz`；Web **Plugins → Add plugin** 填绝对路径（tarball）→ Install → **Enable now** | `package.json` dependencies 增加 `"dsh-voice-enhance": "file:<绝对路径>.tgz"`；`dsh.profile.bundles` 增加 `dsh-voice-enhance`；pnpm-lock 更新 | **是**（当前 HMR 生效时；见 §1.2） |
| **绝对本地目录 / link** | Plugins → Add plugin 填 `C:\Users\qiuju\Documents\deepseek-harness\default-workspace\dsh-voice-enhance`（或等价的 `plugin_manager install_bundle` 目录目标） | 依赖记录为本地路径（`file:` 或 `link:`，以 pnpm 实际记录为准）；bundle 加入列表 | **是**；且之后改工作区文件后，在插件管理器触发一次 recomposition 即可替换运行中的客户端模块（`root: []` 不自动监听源码，需要操作触发） |
| **agent `plugin_manager` 工具** | `action: install_bundle`，target 用绝对本地目录（工具文档明确支持目录）；若接受 tarball 也可 | 同上 | **是**；结果里的 `application`/`restart-required` 是最终判断依据；需要 danger-full-access/审批 |
| **CLI `dsh plugin --profile web add <tgz>`** | 只转发给 pnpm，**不选 bundle**、不添加 `dsh.profile.bundles` | 只有 dependency；bundle 列表不更新 | **否/不完整**：还需手工把 bundle 加进 profile 的 `bundles` 并重启/或走插件管理器；**不用于热上线** |

加载链（本插件）：profile bundle 选择 → 读 `dsh-voice-enhance/cordis.patch.yml` 插入 `voice-enhance` Host 行（`lib/index.js` 仅 `apply(){}`，不注册 Service/Provider）→ profile 的客户端模块图加载 `./client`（`lib/client.js`，`window.__ModuleLoader__.load`）→ 客户端在 `conversation.input.activity` 以 `priority: -1` 影子接管；`remote.speech` 由**官方客户端语音插件**挂载，本插件只等待/消费。**没有新的 Host 服务/Provider，没有安装脚本，没有运行时依赖**。

### 1.2 “web 可以热更新、不需要重启”的核实结果

**结论：对“通过插件管理器安装并启用本插件”成立；对“CLI/手动编辑”与“改工作区源码后自动生效”不成立。** 依据（均为当前安装的 `0.3.0-rc.4` 源码/文档 + 当前 web 组合）：

1. **当前 web 的 HMR 生效条件满足**：
   - `dsh-base/cordis.patch.yml` 的 `hmr`（`@deepseek-ai/dsh-hmr`）与 `plugin-manager` 的 `disabled` 都是 `!!js "!ctx.get('profileContext')"`；HMR 配置默认 `root: []`，注释为“Profile configuration reloads by default; module roots are opt-in”。
   - 当前 web 由 `dsh web --host 127.0.0.1 --port 3080 …` 启动（PID 18604，父进程为启动器；web 是 profile 启动，具备 profileContext）。
   - 只读核对 `dsh --profile web --dump-config`：组合结果含 `- id: plugin-manager`、`- id: hmr`、`- id: client-hmr`、`- id: ui-plugin-manager`；`web/cordis.patch.yml` 中没有任何 `disabled:` 覆盖；运行时客户端 HMR 接收器处于活动状态。
2. **插件管理器的规则**（`@deepseek-ai/dsh-plugin-manager/README.md`）：
   - “With HMR enabled in YAML, configuration changes apply immediately; without HMR, the running composition remains until restart.”
   - “Without HMR, installing a new package, enabling a bundle and a successful removal publish the profile's runtime resolution; **with HMR, every operation leaves publication to HMR's recomposition** …”
   - 限制条件列出的 `restart-required` 原因只有 `no-hmr`、`package-moved`、HMR pending reason；安装全新包/新 bundle 不属于 package-moved，当前也不是 no-hmr。
   - 没有 HMR 时才会 `restart-required` with `no-hmr`；`Package replacements require restarting the process without HMR`（反过来说有 HMR 不需要）。
3. **Web 插件页的规则**（`@deepseek-ai/dsh-client-ui-plugin-manager/README.md`）：
   - **Add plugin** 接受 package name、Git、**tarball** 或 **absolute local path**；安装完成提供 **Enable now**，它“switches the new bundle on”。
   - “A profile with HMR recomposes before the operation completes; one without HMR … toast.”
   - 行开关/客户端状态：“the tree recomposes at once on a profile with HMR … **the page follows the client module graph without reloading**”；页面顶部还有 “Syncing plugins on this page…” 与失败重试。
4. **HMR 自身规则**（`@deepseek-ai/dsh-hmr/README.md`）：
   - 基础 bundle 在 launcher 提供 profileContext 时启用 HMR（`root: []`）；
   - “Profile recompositions run by HMR's profile watches and by Plugin Manager also replace plugins whose loaded files below the profile directory changed on disk. This covers installed packages below `node_modules` and the targets of linked packages … without a restart at the next such recomposition; **source watching through `root` is not required**.”
   - 因此“`root: []` 没有源码监听”不等于“安装/启用需要重启”；它只意味着**工作区改文件不会自动触发**。
5. **本插件的适配性**：Host 行是空 `apply`；客户端是标准 `dsh.client` 插件；无 Host Provider 注册、无 `speech` Remote 自挂载、无官方包改动；新增 bundle 只添加一个 Loader 行和客户端模块。没有会要求 Host 重启的模块形态（非 startup-only 的包替换；首次安装且包名唯一）。
6. **仍需以运行结果为准**：以上是源码/文档/组合配置的核实，不是一次真实安装。执行时插件管理器的结果若给出 `restart-required`（`restartReason`），必须按 §5 处理，不能忽略；若结果没有重启提示但页面未同步，先做浏览器刷新，再做 §5 判断。

**“不需要重启”的准确表述**：Host 进程无需重启；插件管理器完成 recomposition 后客户端模块图同步。浏览器通常无需刷新；如果旧页面没跟上，刷新浏览器一次即可（不是 Host 重启）。**不承诺**“任何工作区代码改动都自动热更新”，也不承诺“CLI 安装无需重启”。

### 1.3 HMR 预检（上线前只读）

```powershell
dsh --version                                  # 期望 0.3.0-rc.4
dsh --profile web --dump-config | Select-String -Pattern '^- id: (hmr|client-hmr|plugin-manager|ui-voice-input|voice-enhance)$'
# 现测：hmr、client-hmr、plugin-manager、ui-voice-input 存在；voice-enhance 尚不存在
Select-String -Path "$env:USERPROFILE\.dsh\profiles\web\cordis.patch.yml" -Pattern 'disabled:|busyEnter|suggest-ghost|ui-voice-input'
# 现测：无 disabled:；busyEnter: queue；suggest-ghost 行存在；ui-voice-input 未在 patch 中被禁用
```

- 确认 3080/PID 仍是提供当前 UI 的进程（只读）。
- 确认没有其他插件安装/更新正在同时进行（插件页的安装互斥；测试时避免同时点其他安装）。
- 当前 HMR 没有「关闭源码监听」以外的限制；不必为了上线修改 HMR 配置。

## 2. 当前 web profile 现状（只读核实，2026-12-27）

### 2.1 状态快照

- **DSH 版本**：`0.3.0-rc.4`；安装目录 `C:\Users\qiuju\AppData\Local\npm-cache\_npx\248517fe40313f6a\node_modules\@deepseek-ai`。
- **进程/入口**：PID `18604`，`dsh web --host 127.0.0.1 --port 3080 --public-url https://laptop-1h57enet.tail3d140b.ts.net/ --trusted-host laptop-1h57enet.tail3d140b.ts.net`；启动时间 2026-12-25 21:54:53；3080 监听正常。
- **profile 路径**：`C:\Users\qiuju\.dsh\profiles\web`；DSH_HOME `C:\Users\qiuju\.dsh`。
- **bundles（15 个，按 package.json 顺序）**：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@deepseek-ai/dsh-session-auto-resume`、`@deepseek-ai/dsh-timeline`、`@deepseek-ai/dsh-experimental-session-titles-bundle`、`@deepseek-ai/dsh-experimental-terminal-bundle`、`dsh-notify-me`、`dsh-browser-use-automation`、**`@deepseek-ai/dsh-experimental-voice-input-bundle`**、`@deepseek-ai/dsh-experimental-forge-bundle`、`dsh-config-manager`、**`dsh-suggest-ghost`**、`@anysearch/anysearch-dsh`、`dsh-opencode-go`、`@deepseek-ai/dsh-experimental-auto-review`。
- **voice-enhance 现状**：不在 bundles；不在 dependencies；`web/node_modules/dsh-voice-enhance` 不存在。即本次是全新安装。
- **官方语音栈（必须在，且不得禁用）**：`speech-to-text`、`speech-to-text-sensevoice`、`speech-to-text-deepseek`、`api-speech-to-text`、`ui-voice-input` 均在组合中；无 disabled 覆盖。`ui-voice-input` = `@deepseek-ai/dsh-experimental-client-ui-voice-input`，它挂载 `speech` Remote 并提供官方准备/Provider/语言设置页；本插件 `inject` 了 `remote.speech`，**不能停用**该客户端插件。
- **语音包位置**：官方语音包由 DSH 安装本体提供，不在 `web/node_modules/@deepseek-ai`；不要往 profile 塞/改官方包。
- **`ui-conversation.busyEnter` 现值**：`queue`（`web/cordis.patch.yml:335-338`；`--dump-config` 同）。与早先“当前 web 是 steer”的口头信息不一致，已按实际文件核对；**本方案不修改**。上线后插件读实时值；若用户要 steer，走 Settings，不要改代码/硬编码。
- **`suggest-ghost`**：`web/cordis.patch.yml:160-172` 存在，配置中 `llmEnabled: false`（自动补全关闭）；**本次不修改、不重新启用、不触碰其配置**（该配置还包含当前会话历史字段；不要复制到仓库或对外分享）。
- **`dsh-voice-enhance` 包形态**：`engines.dsh: >=0.3.0-rc.4 <0.4.0-0`；无 `dependencies`/运行时依赖/安装脚本；`dsh.client` platform web；`cordis.patch.yml` 只插入 `voice-enhance` 行；`lib/client.js` 仅 `require('react')`。
- **当前生产构建**：`lib/client.js` 60,404 bytes（2026-12-27 01:47:58），已含斜杠修复与 `busyEnter` 路径；`window.__voiceEnhanceTest` 不在生产构建。当前仓库无 `test-build/`（探针仅测试构建）。

### 2.2 与官方语音 bundle 的共存关系（上线必须保持）

1. **官方 bundle 保持启用**（已启用）；**`ui-voice-input` 行保持启用**；不改 `speech-to-text` 的 `defaultProvider/autoOrder`；不安装云 ASR/mock provider。
2. 本插件安装后，bundle 顺序由插件管理器追加到末尾；它只插入自己的 `voice-enhance` 行，不覆盖/禁用官方任何行。
3. 页面上由本插件（`conversation.input.activity`，`priority: -1`）接管麦克风入口；官方设置/准备页仍由官方客户端插件提供。**不要因为看到两个“语音”相关 bundle 就去停用官方 `ui-voice-input`**。
4. `suggest-ghost`（自动补全关闭）与 `ui-conversation.busyEnter` 均不属于本次变更；安装/启用/回滚都不应改动它们。
5. 如果安装后出现“同一 activity 槽竞争”或“找不到 speech Remote”，首先确认官方 `ui-voice-input` 仍启用、页面已刷新；不要把官方行停用当作修复。

### 2.3 备份（上线前由 lead 执行；备份不放仓库）

备份目录建议：`C:\Users\qiuju\.dsh\backups\web-before-voice-enhance-<yyyyMMdd-HHmmss>\`（私有目录；不要放进 `default-workspace` 或 git）。

必须备份：

- `C:\Users\qiuju\.dsh\profiles\web\package.json`
- `C:\Users\qiuju\.dsh\profiles\web\cordis.patch.yml`
- `C:\Users\qiuju\.dsh\profiles\web\pnpm-lock.yaml`
- `C:\Users\qiuju\.dsh\profiles\web\pnpm-workspace.yaml`（若存在）
- `dsh --profile web --dump-config` 的完整输出（**含 suggest-ghost 历史文本，属敏感数据，仅本地私有**）
- 当前进程命令行/PID/启动时间；当前 bundles 列表、`busyEnter` 值、`suggest-ghost` 关键开关值的前后对照记录。

**安装后快照**：再次复制 `package.json`、`cordis.patch.yml`、`pnpm-lock.yaml` 到 `web-after-voice-enhance-<ts>/`，记录新增的 dependency/bundle 行与插件管理器结果（应用状态、是否 restart-required、日志目录 `web/.plugin-manager/logs`）。`cordis.patch.yml` 预期**不变**（只装 bundle + Enable，不改行）；若变了，先停下查原因，不要继续验收。

## 3. 上线前准备（不改 web 的步骤）

1. **确认代码/build 最终状态**（在项目目录执行，只影响项目目录）：
   ```powershell
   cd C:\Users\qiuju\Documents\deepseek-harness\default-workspace\dsh-voice-enhance
   npm test        # 生产构建 + 14 个单测，应全过
   npm run check   # 生产 bundle 检查，应通过且无测试探针
   ```
   确认 `lib/client.js` 是生产构建（无 `__voiceEnhanceTest`、无 `ttlMs`），不要用 `build:test` 版本上线。当前构建已满足；上线前再跑一次留证。
2. **生成发布物**：
   ```powershell
   npm pack       # 生成 dsh-voice-enhance-0.1.0.tgz（当前 dry-run：24 files，约 181.6 kB）
   ```
   记住绝对路径：`C:\Users\qiuju\Documents\deepseek-harness\default-workspace\dsh-voice-enhance\dsh-voice-enhance-0.1.0.tgz`。该 tgz 保留到回滚窗口结束；不要用会过期删除的临时目录。
   - 说明：当前 `files` 含整个 `docs/`，因此 tgz 也会带评审/测试/云方案文档（不影响运行、无密钥）；若 lead 在意，可在打包前把 `package.json.files` 收窄为 `docs/DETAIL.md`、`docs/DETAIL.zh.md`、`docs/WEB-ROLLOUT.md` 后再 `npm test`；**本轮只写方案，未改**。
3. **HMR 预检**（§1.3）：确认 `hmr`/`client-hmr`/`plugin-manager` 在组合中、web 无 `disabled:` 覆盖、`pkg` 无 `dsh-voice-enhance`。
4. **备份**（§2.3）。
5. **协调与时机**：HMR 会重排插件；建议在无关键长任务/无其他插件安装时执行。无需停服；不要重启 3080。用户需在场完成 §7 的真实麦克风验收。执行人（lead 或用户授权的操作者）负责点击 Plugins 页面；不要由不相关会话同时改 profile。
6. **不要做**：不改 `web/cordis.patch.yml`、不改 `busyEnter`、不动 `suggest-ghost`、不停用官方 `ui-voice-input`、不改 `web/node_modules` 下的官方包、不安装 mock/云 provider、不运行 `dsh plugin --profile web add` 期待热生效。

## 4. 推荐路径：热上线（不重启 Host）

> 执行人：lead / 用户；预计无停机。以下“预期”以当前 HMR 组合为前提；出现偏离按 §4.5 处理。

### 4.1 安装并启用

1. 浏览器打开生产 Web（`https://laptop-1h57enet.tail3d140b.ts.net/`），进入侧栏 **Plugins**。
2. 点击 **Add plugin**，在包字段填入 tgz 绝对路径：
   `C:\Users\qiuju\Documents\deepseek-harness\default-workspace\dsh-voice-enhance\dsh-voice-enhance-0.1.0.tgz`
   （如 UI 提示 tarball 路径不被接受，改用绝对本地目录路径 `C:\Users\qiuju\Documents\deepseek-harness\default-workspace\dsh-voice-enhance`，其余步骤相同；不要用 CLI。）
3. 点击 **Install**。它会先 `inspect`（应显示 `dsh-voice-enhance`、`0.1.0`、有 bundle），再跑 pnpm。没有依赖/构建脚本，预期很快。
   - 若 `pnpm` 需要 registry 但只装本地包：本包无依赖；若对话框仍要求 registry，保留默认即可，不应下载其他包。
4. 安装完成后点击 **Enable now**（若关闭了对话框，回到该 bundle 卡片打开开关）。
   - 预期页面显示 **Syncing plugins on this page…** 后恢复；**不应出现 restart-required 提示**。
   - 若出现 `restart-required` / `no-hmr` / `package-moved` / HMR pending：**不要刷新/重启去硬试**，记录并转 §5。
5. 可选只读核对（在终端/另一会话，不重启）：
   ```powershell
   dsh --profile web --dump-config | Select-String -Pattern 'voice-enhance|ui-voice-input'
   # 预期看到 - id: voice-enhance 与 - id: ui-voice-input（均未 disabled）
   Get-Content "$env:USERPROFILE\.dsh\profiles\web\package.json" -Raw | Select-String 'dsh-voice-enhance'
   # 预期 dependencies 与 dsh.profile.bundles 中都出现 dsh-voice-enhance
   ```
   同时确认 `cordis.patch.yml` 与备份逐字节一致（除非插件管理器自身有说明；正常情况下行的启停不写 patch）。
6. **页面同步**：看板/页面应自动看到新插件。若 5–10 秒内还没有，先 **刷新浏览器页面一次**（不是重启 Host）。刷新后仍无 → §4.5。

### 4.2 上线后立即检查页面与插件

- Plugins → **Installed plugins** 出现“**语音输入增强**”/“Voice input enhance”，带自绘图标与详情文档；详情页包含自动发送开关与“打开官方语音输入设置”按钮（本机 `pluginNavigation` 存在时应显示）。
- 官方语音输入详情页仍能打开并显示 Provider/语言/准备信息；不要关闭它。
- 输入框只有一个小麦克风；点开录音后工具条由本插件渲染；官方“开始录音”按钮不出现。
- 控制台无 `[voice-enhance]` 错误、无 `slot entry crashed`、无模块加载错误；Plugins 页面无同步失败卡。
- 如果插件卡片出现但麦克风未出现：先确认官方 `ui-voice-input` 仍启用、当前在会话页（不是 hero/空状态无会话？Hero 状态可能没有输入框；请进入一个会话）；再刷新。

### 4.3 验收

按 §7 执行。**验收期间保持 `busyEnter` 现值（queue）不变**；除非用户明确想测 steer，另行记录并恢复。

### 4.4 完成后

- 记录：安装方式（tgz 还是目录）、profile 里实际依赖字符串、插件管理器结果、是否出现/处理过重启提示、验收结果、是否刷新过页面、`busyEnter`/`suggest-ghost`/官方语音行是否保持原值、备份目录路径。
- 恢复：自动发送开关恢复为默认关（除非用户明确要求保持开启）；清除测试会话（可选）；不要删除 dev 备份/测试环境（由 lead 决定）。
- 保留 tgz 与备份直到观察期结束；后续若要更新，按 §8 处理（不是改工作区文件自动生效）。

### 4.5 偏离热路径时的处理

| 观察 | 处理 |
|---|---|
| 插件管理器出现 `restart-required`（`no-hmr`/`package-moved`/HMR pending） | 停止继续操作；记录 `restartReason`；转 §5 最短窗口 |
| 安装失败（pnpm/包校验/网络/磁盘） | 不要重试后在坏状态上继续；看安装错误与 `web/.plugin-manager/logs`；插件管理器承诺失败按快照恢复 `package.json`/`pnpm-lock.yaml`；必要时用 §6 备份恢复；转 §5 或重新评估 tgz |
| 安装成功但 Enable 后页面无插件，刷新浏览器仍无 | 检查 Plugins 页是否出现同步失败卡/行 failed；检查官方 `ui-voice-input` 是否启用；查看浏览器控制台与 Host 日志；若插件页显示 bundle 已选但未激活，转 §5 |
| `voice-enhance` 已加载但麦克风不是我们/HMR 影子不生效 | 不修改官方行；记录 DOM 状态（`[data-voice-enhance]`、`[data-voice-activity]`）并转 §5/回退，避免带着未知状态继续 |
| 没有 HMR 提示但需要重启才生效（与文档不符） | 以实际为准，记录证据（插件管理器结果/重启原因）；使用 §5 窗口，并回头核实是否有人为配置覆盖导致 HMR 关闭 |

## 5. 备选：最短窗口流程（仅在必须重启 Host 时）

**触发条件**：插件管理器明确返回 `restart-required`（`restartReason` 为 `no-hmr`/`package-moved`/HMR pending），或经过浏览器刷新仍无法加载/恢复，且已确认不是操作方式错误（例如误用 CLI）。由 lead 协调一个最短维护窗口（当前 3080 正在服务用户会话）。

1. **窗口前**：完成 §2.3 备份；生成 tgz；通知用户窗口开始；确认没有关键生成任务。
2. **停止 web**：按 lead 的启动方式停止 PID 18604（记录当前命令行；若由启动器管理，用对应停止方式，不要随意 kill 子进程）。确认 3080 释放。
3. **安装并选 bundle**（二选一）：
   - **仍可用插件管理器（非热）**：启动/使用管理入口完成安装与选择，但 HMR 不可用时启用操作会要求重启；更简单的做法见下。
   - **CLI + 选择**：在 profile 目录执行 `dsh plugin --profile web add <tgz 绝对路径>`（会把 `dsh-voice-enhance` 加入 dependencies，但不改 bundles），然后**由 lead 手工在 `web/package.json` 的 `dsh.profile.bundles` 末尾加入 `"dsh-voice-enhance"`**（这一步是本方案唯一可能手写 profile 的地方，仅应急；保持 `busyEnter`、`suggest-ghost` 等行不变）。可用插件管理器/工具安装时优先用管理器，不手写。
   - 如果 `pnpm` 因 profile 锁或注册表问题失败：不要删除锁/强改；记录并停下，另约窗口。
4. **启动**：用记录的同一启动方式重启 `dsh web`（当前参考命令：`dsh web --host 127.0.0.1 --port 3080 --public-url https://laptop-1h57enet.tail3d140b.ts.net/ --trusted-host laptop-1h57enet.tail3d140b.ts.net`；实际以 lead 启动器为准，勿丢 env/代理）。等待 `/` 可访问，确认 PID/端口。
5. **验证**：按 §7 验收；如果启动后插件仍未加载，检查 profile 组合（`dsh --profile web --dump-config`）与插件状态，不要反复盲重启。
6. **窗口时长**：本地 tgz 无依赖/无构建，pnpm 本地安装通常数秒；实际停机主要是重启与启动，预计 10–30 秒量级（按现场为准）。如果失败，按 §6 回滚到备份并重新启动，恢复原状。
7. **窗口后**：记录实际时间线、命令、结果、遇到的偏差；告诉用户已恢复。

## 6. 回滚

### 6.1 热回滚（首选，无需重启）

1. **临时停用**：Plugins → “语音输入增强”详情/卡片 → 关闭开关（Switch）。HMR 预期即时卸载本插件：`[data-voice-enhance]` 消失，官方麦克风自动恢复（优先级 -1 条目注销后，官方 priority 0 条目重新渲染）。若页面未更新，刷新浏览器一次；仍不恢复 → §6.3。
2. **彻底卸载**：在停用状态执行 **Remove/卸载**（确认对话框）。插件管理器会：停止插件 → 从 bundles 移除 → `pnpm remove` → HMR 发布新组合；完成后 profile dependencies/bundles 应不再含 `dsh-voice-enhance`，`cordis.patch.yml` 应保持与备份一致。若 HMR 报 `restart-required`，按 §5 窗口处理（或保留停用状态，下次维护窗口再卸载）。
3. **停用/卸载后验证**：官方麦克风可用；官方设置页正常；本插件详情/设置卡不可达或已移除；`busyEnter`/`suggest-ghost`/官方语音行未变；浏览器控制台无残留错误。建议上线验收时做一次“关→官方恢复→开→本插件恢复”的往返演练（§7.5），确认回滚热生效；若平台实测停用需刷新才能恢复，记录该限制，不强制即时。
4. **浏览器遗留**：`localStorage['dsh-voice-enhance.settings.v1']` 可能仍在本浏览器 origin；如要清干净可手动删除（非必须；不影响已卸载插件）。不要把清理做进用户浏览器数据自动流程。

### 6.2 备份恢复（热回滚不可用 / 配置损坏时）

1. Lead 协调窗口，停止 web（按原启动方式）。
2. 从 `web-before-voice-enhance-<ts>/` 恢复 `package.json`、`cordis.patch.yml`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`（若备份过）。如包已安装而备份无该包，在 profile 目录运行 `pnpm install`（或按插件管理器恢复方式）使 node_modules 与 lock 对齐；不要直接删 `node_modules` 里的文件作为恢复手段。
3. 用原命令/启动器启动 web；确认组合中无 `voice-enhance`，官方麦克风恢复，`busyEnter` 与 `suggest-ghost` 与备份一致。
4. 记录回滚原因、时间线、恢复后的 `--dump-config` 关键行与验收。

### 6.3 回滚失败处理

- 若停用后官方麦克风仍不可用或页面报 slot 错误：先确认官方 `ui-voice-input` 行仍启用（不要误关）；浏览器刷新；若仍失败，按 §5 窗口重启 web；重启后仍异常按 §6.2 恢复备份。不要在未知状态下安装/卸载其他插件。

## 7. 浏览器验收清单

> 建议用**新会话**且空草稿；真实麦克风验收需用户操作（允许浏览器麦克风权限）。所有会真正发给模型的语音自动发送测试使用短句“语音输入测试，请只回复 ok”，减少生成消耗；完成后关闭测试会话或保留由用户决定。

### 7.0 用户需要做的（约 3 分钟）

1. 打开生产 Web（`https://laptop-1h57enet.tail3d140b.ts.net/`），进入侧栏 **Plugins**，按 lead 指示点击 **Add plugin** → 粘贴 tgz 绝对路径 → **Install** → **Enable now**（如果 lead 已在 agent 侧安装启用，此步跳过；只需确认“语音输入增强”已出现在 Installed 且开关为开）。
2. 进入一个**新的空会话**，点击输入框旁的麦克风；若浏览器询问麦克风权限选“允许”；说“你好，帮我把 dsh agent 的配置改一下”，点击停止；确认文字进入草稿且没有被自动发送。
3. 打开 Plugins → **语音输入增强**，勾选“识别成功后自动发送”；回到**空草稿**的新会话，点击麦克风说“语音输入测试，请只回复 ok”，停止；确认只发送 1 条消息并开始 1 次生成；随后把开关**关回默认**（除非你希望保持开启）。
4. 在 Plugins 里关闭再打开一次“语音输入增强”开关，确认麦克风在“本插件 ↔ 官方”间切换正常（这一步验证热回滚；若关闭后需刷新浏览器，请告知 lead）。
5. 让 lead 记录结果；不要改 `ui-conversation` 的 Enter 设置、`suggest-ghost` 或官方语音输入的任何开关。

### 7.1 上线前基线（可由执行人先看）

- [ ] 官方语音输入可用：输入框有官方麦克风；Plugins → 语音输入详情能打开（Provider/语言/模型状态）；官方 `ui-voice-input` 行启用。
- [ ] 记录 `busyEnter` 当前值（预期 `queue`）、`suggest-ghost` 行配置、bundles 列表（备份中）。
- [ ] 关闭任何已有草稿的会话或新建空会话，避免自动发送误触既有草稿。

### 7.2 安装/启用后（静态与共存）

- [ ] Plugins → Installed 出现“语音输入增强”/“Voice input enhance”；详情页显示图标/详情文档、自动发送开关（默认未勾选）、说明文案（跟随默认 Enter / `ui-conversation.busyEnter` / 手动 Ctrl+Enter 不受影响）、打开官方语音输入设置链接。
- [ ] 官方语音输入详情页仍可打开、Provider/语言设置与准备状态正常；官方 `ui-voice-input` 仍启用（未被本插件禁用/替换）。
- [ ] 只有一个麦克风入口：空闲会话 `document.querySelectorAll('[data-voice-enhance]').length === 1`；点击后展开行仍为 1 个 `[data-voice-enhance]`，`document.querySelectorAll('[data-voice-activity]').length === 0`；官方“开始录音”按钮不出现（以实际 DOM 断言记录）。
- [ ] 无控制台 `[voice-enhance]` 错误、无 `slot entry crashed`、无模块加载失败；Plugins 页无同步失败卡。
- [ ] `dsh --profile web --dump-config` 含 `voice-enhance` 与 `ui-voice-input`；`package.json` 增加依赖与 bundle；`cordis.patch.yml` 与备份一致；`busyEnter` 仍 `queue`；`suggest-ghost` 未变；没有安装 mock/云 provider。
- [ ] 插件管理器中如出现任何 `restart-required` / `no-hmr` 提示，已停止并转 §5（记录）。

### 7.3 真实麦克风路径（官方 ASR，dev 未覆盖的真实冒烟）

- [ ] 用户在新会话空草稿点击本插件麦克风；浏览器权限提示（首次）→ 允许；出现录音行（波形/“正在录音”/停止按钮）。
- [ ] 说：“你好，帮我把 dsh agent 的配置改一下”，约 2–4 秒，点击停止；等待官方识别完成。
- [ ] 结果文本插入草稿且**不会自动发送**（默认 `autoSend=false`）；文本不为空即真实官方 ASR 路径通过（识别质量按用户感受记录；术语不理想属于既有 ASR 质量边界，不是本次插件故障）。
- [ ] 若识别返回空/失败：反馈行出现“重试识别”“重新录音”与 ✕；点击“重试识别”不应重新请求麦克风权限/不应重新开麦（可观察浏览器无新权限提示、不再出现录音状态）；随后可取消。若官方 ASR 返回了非空但明显幻觉文本，记录并丢弃（不发送），不把它当作插件失败。
- [ ] 可选：静音 2–3 秒后停止，观察空结果路径；如无空结果则记录“该 ASR 未返回空”，不阻塞。

### 7.4 自动发送真实路径

- [ ] 在插件详情页开启“识别成功后自动发送”。回到一个**空草稿**的新会话，等待该会话；点击麦克风，说“语音输入测试，请只回复 ok”，停止。
- [ ] 识别成功后只发送 **1 条**用户消息，草稿清空，开始 1 次生成；没有重复消息/重复生成。
- [ ] 随后把开关关回默认（除非用户明确希望保持开启）；刷新页面验证开关持久化与默认状态。
- [ ] 可选（忙时，按现值 queue）：在已有生成进行时重复语音自动发送，预期新消息进入排队（不 steer）；因当前 `busyEnter=queue`，若观察与预期不符，记录实际值再判断；不要为验收改为 steer，除非 lead/用户同意并恢复。
- [ ] 手动 Enter / Ctrl+Enter：关闭 autoSend、在空草稿语音插入普通文本后，手动 Enter 正常发送；Ctrl+Enter 保持既有行为，插件不拦截。可在同一个测试会话里顺带验证；若未执行，标“未验证（非阻塞）”。

### 7.5 热回滚/往返演练（建议）

- [ ] Plugins → 语音输入增强 → 关闭开关：在页面（必要时刷新浏览器一次）确认 `[data-voice-enhance]` 消失、官方麦克风恢复、官方语音输入设置仍可用；记录是否无需刷新即恢复（这是 C 在 dev 中未完全确认的边界，web 热路径可补证据）。
- [ ] 再打开开关：确认本插件麦克风回来，且仍只有一个；无需重启 Host。
- [ ] 若关闭后需要刷新/重启才恢复：记录实际表现；不要继续卸载；若需要 Host 重启，记录并转 §5/回滚评估。
- [ ] 验收结束时保持插件启用（若用户要求上线）；若需要彻底回滚则按 §6 卸载并验证。

### 7.6 可选自动化（不安装 mock 到 web）

- 如 lead 需要脚本化验证 DOM：使用项目外的独立 Playwright Chromium + `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<wav>` 访问 web URL；可验证按钮存在、点击后进入录音行、无控制台错误、关闭/开启后的 DOM 状态。
- **不要**在 web 安装 `dsh-asr-mock` 或任何云 provider 来测确定性文本；真实识别文本非确定，脚本不应断言具体文本。确定性重试/自动发送/斜杠/TTL 已由 C 在 dev mock 覆盖（见 `docs/TEST-REPORT.md`），web 只做真实 ASR 冒烟与热流程验收。
- 自动化脚本勿污染用户会话或改用户设置；若用现有浏览器 profile，用新建测试会话；假麦克风时仍建议关闭 autoSend 或使用短测试句防止误发。

### 7.7 收尾

- [ ] 自动发送恢复默认关（或按用户要求保留）；清理测试会话（可选）；记录任何异常/精度问题。
- [ ] 记录最终 profile 差异（`package.json`/`pnpm-lock.yaml`；`cordis.patch.yml` 应无差异）、插件管理器结果、备份路径、是否做过浏览器刷新、HMR 表现、`busyEnter` 与 `suggest-ghost` 未变。
- [ ] 关闭 dev 测试相关进程/窗口（由 lead/C 决定；web 3080 保持由原进程或窗口重启后的新进程服务）。
- [ ] 已知不阻塞边界（来自 C 的 dev 报告，见 `docs/TEST-REPORT.md` 第 7–8 节）：部分竞态/忙时分支持续未逐一覆盖、真实官方 ASR 此前主要用 mock、停用即时恢复在 dev 未确认等；本次 web 验收补真实 ASR 与热启停，其余残余边界按 lead“不阻塞”记录。

## 8. 后续维护（上线后）

- 本次上线后，**要更新 web 上的插件代码**：
  - 若安装的是 tgz：重新 `npm test`/`npm run check`/`npm pack` 生成新 tgz；在 Plugins 中卸载旧版（或按插件管理器支持的安装覆盖方式）再安装新 tgz → Enable now。HMR 会卸载/重装；若结果要求重启，走 §5 窗口。
  - 若安装的是本地目录 link：重建 `lib/client.js` 后，在插件管理器对该 bundle/行做一次使能切换或重新安装以触发 recomposition（HMR `root: []` 不会因工作区文件变化自动触发）；**不要直接编辑 profile/node_modules 里的文件**。
  - `root: []` 下不要期待“保存工作区文件 = web 立即生效”；需要插件管理器操作或 `root` 另行配置（本方案不建议为上线改 HMR 配置）。
- 每次更新后按 §7.2–7.5 重跑关键验收；保留上一版 tgz 与备份。
- 未来云 ASR provider 属下一期，不在本次上线包内；不要上线后临时往 web 加 provider/mock。

## 9. 证据与未决/未实测项

### 9.1 只读核实记录（2026-12-27）

- `dsh --version` → `0.3.0-rc.4`。
- `dsh --profile web --dump-config`：包含 `plugin-manager`、`hmr`、`client-hmr`、`ui-plugin-manager`、`speech-to-text`、`speech-to-text-sensevoice`、`speech-to-text-deepseek`、`api-speech-to-text`、`ui-voice-input`；**不含** `voice-enhance`；`ui-conversation.config.busyEnter: queue`。
- `web/package.json`：bundles 15 个，无 `dsh-voice-enhance`；dependencies 无 `dsh-voice-enhance`；`node_modules/dsh-voice-enhance` 不存在。
- `web/cordis.patch.yml`：无 `disabled:` 行；`suggest-ghost`（160–172）有 `llmEnabled: false`；`ui-conversation`（335–338）`busyEnter: queue`。
- 运行进程：PID 18604，`dsh web --host 127.0.0.1 --port 3080 --public-url … --trusted-host …`，监听 3080。
- `dsh-base/cordis.patch.yml`：`hmr`/`plugin-manager` 在 profileContext 下启用；HMR `root: []`。
- 插件管理器/UI/A-HMR 文档：见 §1.2 的引用（`dsh-plugin-manager/README.md`、`dsh-client-ui-plugin-manager/README.md`、`dsh-hmr/README.md`）。
- 项目构建：`lib/client.js` 60,404 bytes（生产，无测试探针）；`npm pack --dry-run` 列出 24 文件（含 `lib`、`locale`、`icon.svg`、`docs`）；`npm test` 14/14；`npm run check` 通过；`pnpm --version` = `11.7.0`（插件管理器的包操作所需）。

### 9.2 未实测 / 以执行结果为准

- 文本基于源码/文档/当前组合配置证明 HMR 适用，**尚未在本轮执行真实安装**；插件管理器实际返回的 `application`/`restart-required` 是最终依据。若要求“绝对确认”，可在正式上线前用**同一浏览器**按 §4 执行并观察；本方案不执行。
- 本地 tgz 在 Add plugin 对话框中的路径格式，文档明确支持 tarball/absolute local path，但未实际点击验证；若 UI 拒绝，按 §4.1 退回绝对目录路径/agent 工具目录目标。
- 浏览器是否无需刷新即出现插件：文档说明页面跟随客户端模块图（不 reload），实际以现场为准；不出现时先刷新浏览器（非 Host 重启）。
- 当前 web 是**生产构建**，无 `window.__voiceEnhanceTest`；TTL/确定性斜杠/重试等已在 dev 测试构建/mock 验证，web 不复测这些确定性探针；生产构建 TTL 固定 10 分钟，无法在短时间 E2E 观察过期，属预期。
- 真实官方 ASR / 麦克风在 web 上的冒烟由 §7.3–7.4 补；dev 的 mock 成功不等于真实 ASR 质量/失败路径；若用户 ASR 配额/网络异常，按真实反馈记录，不归因于插件。
- 无 `restart-required` 的最终实测记录；若现场弹出，按 §5。若上线前有人改动 web 的 HMR/包装/`busyEnter`/`suggest-ghost`，以重新只读核对为准。

### 9.3 与本次上线相关的用户要求映射

- “核实安装/加载、tgz 或 link、插件管理器或 CLI、是否需重启”：§1.1、§1.2、§1.3、§4、§5。
- “与官方语音 bundle 共存依赖、当前 profile 现状、安装前后备份”：§2.1–2.3。
- “回滚与浏览器验收（真实麦克风可 mock/假麦克风）、上线步骤与用户操作”：§4、§6、§7、§8。
- “热点：热加载可行给无重启流程，否则最短窗口”：§0、§1.2、§4（热上线）、§5（备用窗口）。
