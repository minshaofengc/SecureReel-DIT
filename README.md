# SecureReel DIT

[English](#english) · [简体中文](#简体中文) · [Official website / 官网](https://securereel.pages.dev/) · [Download 2.0.14 / 下载](https://github.com/minshaofengc/SecureReel-DIT/releases/tag/v2.0.14)

---

## English

SecureReel DIT is a free, open-source camera media offload and verification tool for
**macOS 13+, Windows 10/11 (x64) and Android 12+ (companion app)**. It brings multi-target copying, xxHash64
verification, ASC MHL, PDF/JSON reports and the official HDE workflow together in one
clear desktop interface.

### Features

- Copy a single source volume to 1–8 targets in parallel; one failing drive does not
  stop the healthy ones.
- Verification values are computed while reading the source; the target copy is then
  **read back independently** and renamed atomically only once it matches. Standard
  jobs support xxHash64 (default), xxHash3, xxHash128, MD5, SHA-1, SHA-256 and ASC C4.
  SHA-256 is not an element in the official ASC MHL 2.0 schema, so it can only be paired
  with the CSV / JSON manifests — the settings page greys out the impossible
  combinations and says why, rather than letting you write a list nobody can read.
- **Verify-only mode**: reads the source and an existing copy and compares them —
  writes and deletes nothing. Useful for a next-day re-check, or for auditing a drive
  someone else offloaded.
- File-level SQLite checkpoints, a job queue, pause/resume/cancel, and recovery after
  an app restart.
- ASC MHL 2.0 (default), legacy MHL v1, plus CSV (opens straight in Excel) and JSON
  hash lists for handoff and for scripts.
- Immutable PDF/JSON/offline-HTML report revisions: R001, R002, … Older reports are
  never overwritten. First-frame thumbnails are inlined into the HTML so the report
  stays self-contained when emailed.
- Reads capture time, duration and timecode from supported media, and extracts
  first/last frames, using the bundled open-source FFmpeg/ffprobe. A failed probe
  never affects the hash report.
- Custom "role + name" crew list (up to 50 rows) and a 4000-character project note;
  edits made during a run are saved and land in the next report revision.
- Three palettes — neutral, graphite blue and warm sand — each with system, light
  and dark modes; card, compact and focus view modes.
- Per-job editing proxies: ProRes 422 Proxy/LT/422/HQ, H.264 or H.265, output
  resolution and optional 3D LUT. Encoder availability is detected on the local
  machine; private RAW formats may not decode. Proxies never replace original backups.
- Simplified Chinese and English interface, plus a built-in help centre.

### Installation

Releases are **installers**. Both platforms get the same features and interface.

- **macOS 13+**: a universal `dmg` (Intel + Apple silicon). Open the disk image and
  drag the app into Applications.
- **Windows 10/11 (x64)**: an NSIS installer (`Setup`), plus a single-file portable
  executable (`Portable`) and a portable `zip`. Set machines often forbid
  installations — copy the portable build to a USB stick and run it from there.
  > The Windows build is cross-built from the same source; real-hardware validation
  > is still being expanded. Keep a separate reliable backup of important media.

Neither platform needs a command line or Node.js — the matching FFmpeg/ffprobe is
bundled, so thumbnails and metadata work out of the box.

Unsigned and unnotarised builds are blocked once by the OS on first launch. This is
expected:

- macOS: System Settings → Privacy & Security → "Open Anyway".
- Windows: SmartScreen → "More info" → "Run anyway".
  ⚠️ Some corporate or school machines have administrator policies that forbid
  unsigned binaries. On those you cannot install it and will need another machine.

### HDE compliance

SecureReel DIT **does not implement, reverse-engineer or bundle any HDE encoder or
proprietary CODEX/ARRI binary**.

- ALEXA Mini / Mini LF: reads `.arx` or HDE `.mxf` through the CODEX Device Manager
  virtual file system that the user installs. These files showing as 0 bytes in
  Finder is expected behaviour.
- ALEXA 35 / 35 Xtreme / 265: invokes the user-installed official `arrirawhde` tool
  with parameterised arguments and `shell: false`.
- When the official tooling is missing, the app explains why, and only degrades to
  plain ARRIRAW copy + xxHash64 verification after the user explicitly confirms.

HDE encoding is provided by ARRI/CODEX official free tools. SecureReel DIT does not
redistribute them.

The bundled FFmpeg/ffprobe are used for media reading, thumbnail
extraction and editing proxies; see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for licence and
provenance. They do not provide HDE encoding.

### Development

Requires Node.js 22.13+ (the first release where `node:sqlite` is enabled by default)
and npm 10+.

> `启动 SecureReel DIT.command` is a **developer convenience script** for a local
> Node.js setup. For anyone else, point them at the installers above.

```bash
npm install
npm run dev
npm run test
npm run type-check
npm run lint
npm run build
sh scripts/fetch-ffmpeg.sh   # fetch the bundled ffmpeg/ffprobe (all platforms); run once before packaging
npm run check:win-assets     # hard pre-flight gate before packaging for Windows (see below)
npm run dist:mac             # build the macOS installers
npm run dist:win             # build the Windows installers
```

**Windows packages can be cross-built on macOS** — no Windows machine, no Wine and no
code signing required (NSIS and the executable icon are handled by pure-JS tooling).
`dist:win` sets the mirror variables for you.

Packaging downloads the Electron runtime and builder tools. Behind a slow or proxied
network, pass both mirror variables:

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://registry.npmmirror.com/-/binary/electron-builder-binaries/ \
npm run dist:mac
```

#### Cross-platform constraints

Read these before touching platform code — all of them are pitfalls that were hit for real:

- **Bundled binaries are named by platform-arch**: `vendor/ffmpeg/{darwin-arm64,darwin-x64,win32-x64}`.
  During a cross-build, electron-builder's `${arch}` macro only ever expands to
  `x64`/`arm64`, so putting both architectures in a single `vendor/ffmpeg/x64` would
  ship a macOS Mach-O binary inside the Windows package.
- **ffmpeg's `extraResources` must live in the platform sections** (`mac:` / `win:`).
  The global section and the platform sections are **additive**, not overriding.
- **When an `extraResources` `from` directory is missing, electron-builder only warns
  and carries on**, silently producing a package with no ffmpeg. `npm run check:win-assets`
  is the hard gate for that; it also verifies the file header is a PE (`MZ`) and not a
  Mach-O — the two are close enough in size that the eye cannot tell them apart.
- **Platform differences are centralised in `src/main/platform.ts`** (pure functions,
  platform injectable). Do not scatter `process.platform` checks. Every function takes
  the platform as an optional trailing argument, so the Windows branches can be
  asserted by vitest on macOS.
- **Windows has no `diskutil eject` equivalent**: ejection uses the fallback chain in
  `src/main/volume-win.ts` and **must poll until the drive letter is genuinely gone**
  before reporting success — reporting a false eject loses media.
- The macOS implementation is preserved verbatim; this work changed no macOS behaviour.

Built on Electron 43, React 18 and TypeScript. The renderer runs sandboxed with context
isolation and no Node integration; files, hashing, the database, reports and external
tools all live in the main-process layers.

To point at a specific official transcoder, set its absolute path in the
`ARRIRAW_HDE_PATH` environment variable before launch. The app does not expose that
path or its command arguments to end users.

### Local data

The job database, structured logs, HDE results and the immutable report archive live in
Electron's user-data directory (under `~/Library/Application Support/` on macOS and
`%APPDATA%\` on Windows). SecureReel DIT never uploads media or job data, does not format
drives and never deletes source media. Accounts are optional and only used to sync settings
across machines; every feature works without signing in. Uninstalling the app does not
delete your jobs or reports.

### Contact

Shanfly — [minshaofengc@gmail.com](mailto:minshaofengc@gmail.com)

### Licence

Application code is [GPL-3.0-only](LICENSE). No fonts are redistributed. The bundled
FFmpeg/ffprobe are licensed under LGPL (LGPL-2.1 on macOS, LGPL-3.0 on Windows); see
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

---

## 简体中文

SecureReel DIT 是一款面向 **macOS 13+、Windows 10/11（x64）与 Android 12+（伴侣端）** 的**免费开源**摄影机素材拷贝与校验工具。它将多目标拷贝、xxHash64 复核、ASC MHL、PDF/JSON 报告和 HDE 官方工作流放在一个清晰的桌面界面中。

### 核心能力

- 单个源卷同步拷贝至 1–8 个目标，单盘故障不会中断其他健康目标。
- 源文件读取时计算所选校验值，目标写入后独立重读校验，再原子改名。普通任务支持 xxHash64（默认）、xxHash3、xxHash128、MD5、SHA-1、SHA-256 和 ASC C4（归档）。SHA-256 不在 ASC MHL 2.0 的官方架构里，只能配 CSV / JSON 清单——设置页会把不成立的组合标灰并写明原因，不让你生成一份别人读不进来的清单。
- **仅校验模式**：只读取源与已有拷贝并比对校验值，不写入、不删除任何数据——用于隔天复检或核对别人拷好的盘。
- 文件级 SQLite 检查点、任务队列、暂停/继续/取消与应用重启恢复。
- ASC MHL 2.0（默认）、传统 MHL v1，以及 CSV（Excel 直接打开）与 JSON 哈希清单，便于现场交付和脚本处理。
- 不可变的 PDF/JSON/离线 HTML 报告修订：R001、R002……旧报告不会被覆盖。首帧图内联进 HTML，报告单独发送也能看到画面。
- 通过随应用分发的开源 FFmpeg/ffprobe 读取可支持素材的拍摄时间、时长、时码并提取首尾帧；解析失败不会影响哈希报告。
- 自定义“职务 + 所属人”（最多 50 行）及 4000 字项目备注；执行期间自动保存并进入新报告修订。
- 按任务生成剪辑代理：ProRes 422 Proxy/LT/422/HQ、H.264、H.265，支持输出分辨率与可选 3D LUT。本机编码器探测决定可用性；私有 RAW 可能无法解码。代理不能替代原素材备份。
- 三套配色（中性、石墨蓝、暖砂），均支持跟随系统、明亮和黑暗模式；另有卡片／紧凑／专注三种视图模式。
- 简体中文和英文界面，以及内置帮助中心。

### 安装

发布形态是**安装包**，三个平台各一份：

- **macOS 13+**：`dmg`，Intel 与 Apple 芯片通用。打开磁盘映像，把应用拖进「应用程序」即可。
- **Windows 10/11（x64）**：NSIS 安装程序（`Setup`），另附免安装单文件（`Portable`）与免安装 `zip` 三种形态。
  现场用的机器常常不允许装东西，用免安装那份拷到 U 盘就能跑。
  > Windows 版由同一套源码交叉构建；真机验证仍在持续补充。重要素材请另留一份可靠备份。
- **Android 12+**：`apk`，四架构通用（arm64-v8a / armeabi-v7a / x86 / x86_64）。
  > 安卓版目前仍是 2.0.8 测试构建（调试证书签名、包名 `com.securereelmobile.beta`），
  > 未随桌面版 2.0.9–2.0.12 更新；真机 USB、光学扫码、厂商后台与实时 TLS 尚未验收。
  > 仅用于测试，重要素材请另留可靠备份。

桌面版都**不需要命令行、不需要 Node.js**，应用内置对应平台的 FFmpeg/ffprobe，装完即有完整的首帧图与元数据能力。

未签名/未公证的构建首次打开时系统会拦一下，属正常：

- macOS：在「系统设置 → 隐私与安全性」里点「仍要打开」一次即可。
- Windows：SmartScreen 蓝色提示 →「更多信息」→「仍要运行」。
  ⚠️ 注意：部分公司/学校电脑的管理员策略禁止运行未签名程序，这种情况下装不上，需换机器。

### HDE 合规说明

SecureReel DIT **不实现、不逆向工程、也不打包任何 HDE 编码器或 CODEX/ARRI 专有二进制**。

- ALEXA Mini / Mini LF：通过用户自行安装的 CODEX Device Manager VFS 读取 `.arx` 或 HDE `.mxf`。这些文件在 Finder 中显示为 0 字节是预期行为。
- ALEXA 35 / 35 Xtreme / 265：参数化调用用户自行安装的官方 `arrirawhde` 工具，且始终使用参数数组与 `shell: false`。
- 未检测到官方工具时，应用会解释原因，并仅在用户明确确认后降级为普通 ARRIRAW 拷贝 + xxHash64 校验。

HDE 编码能力由 ARRI/CODEX 官方免费工具提供。SecureReel DIT 不随安装包分发这些工具。

随应用提供的 FFmpeg/ffprobe 用于报告媒体读取、缩略图提取与剪辑代理，许可与来源见
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。它们不提供 HDE 编码。

### 开发

要求 Node.js 22.13+（`node:sqlite` 默认可用的最低版本）与 npm 10+。

> `启动 SecureReel DIT.command` 是**开发者用的本地启动脚本**（依赖本机 Node.js 环境）。
> 给别人用请一律走上面的安装包，不要引导用户跑脚本。

```bash
npm install
npm run dev
npm run test
npm run type-check
npm run lint
npm run build
sh scripts/fetch-ffmpeg.sh   # 下载随包分发的 ffmpeg/ffprobe（三个平台，打包前跑一次）
npm run check:win-assets     # Windows 打包前的硬预检（见下）
npm run dist:mac             # 构建 macOS 安装包
npm run dist:win             # 构建 Windows 安装包
```

**Windows 包可以直接在 macOS 上交叉构建**，不需要 Windows 构建机、不需要 Wine、
不需要代码签名（NSIS 与 exe 图标都是纯 JS 工具处理的）。`dist:win` 会自动带上
国内镜像变量，省得每次手打。

打包时 electron-builder 需要下载 Electron 本体与构建工具，国内网络建议带上两个镜像变量：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://registry.npmmirror.com/-/binary/electron-builder-binaries/ \
npm run dist:mac
```

#### 跨平台移植的几条硬约束

改代码前请先读这几条，都是踩过的坑：

- **随包二进制按「平台-架构」命名**：`vendor/ffmpeg/{darwin-arm64,darwin-x64,win32-x64}`。
  electron-builder 的 `${arch}` 宏在交叉打包时也只展开成 `x64`/`arm64`，
  放进同一个 `vendor/ffmpeg/x64` 就会把 macOS 的 Mach-O 塞进 Windows 包。
- **ffmpeg 的 `extraResources` 必须写在平台段**（`mac:` / `win:` 各自一份）。
  全局段与平台段是**相加**关系，不是覆盖。
- **`extraResources` 的 `from` 目录不存在时 electron-builder 只警告就继续**，
  会静默产出一个不带 ffmpeg 的残包。`npm run check:win-assets` 就是为此存在的硬闸门，
  它还会核对文件头确为 PE（`MZ`）而不是 Mach-O —— 两者体积接近，肉眼分不出。
- **平台差异集中在 `src/main/platform.ts`**（纯函数、平台可注入），
  不要到处散落 `process.platform`。它的每个函数都把平台做成可选尾参，
  这样 Windows 分支能在 macOS 上被 vitest 直接断言。
- **Windows 上没有 `diskutil eject` 的等价物**：弹出走 `src/main/volume-win.ts`
  的降级链，并且**必须轮询确认盘符真的消失**才敢报成功 —— 谎报弹出是会丢素材的。
- macOS 的实现逐字保留，本次改造对 mac 端行为零变化。

构建目标为 Electron 43、React 18 与 TypeScript。渲染进程启用 sandbox 和 context isolation，关闭 Node integration；文件、哈希、数据库、报告与外部工具均位于主进程分层中。

如需指定官方转码器路径，可在启动前设置绝对路径环境变量 `ARRIRAW_HDE_PATH`。应用不会将该路径或命令参数显示给最终用户。

### 本地数据

任务数据库、结构化日志、HDE 结果与不可变报告档案保存在 Electron 的用户数据目录里
（macOS 在 `~/Library/Application Support/` 下，Windows 在 `%APPDATA%\` 下）。
SecureReel DIT 不上传素材与任务数据，不格式化磁盘，不删除源素材。本版（2.0.14）
不提供账号登录与云端设置同步。软件默认发送极少量匿名使用统计（随机安装 ID、版本、
平台、每日活跃与在线秒数、启动次数，不含路径、文件名、任务内容或硬件信息），可用环境变量
`SECUREREEL_DISABLE_USAGE=1` 或启动参数 `--disable-usage-stats` 关闭；详见官网隐私说明。
卸载应用不会删除你的任务与报告。

### 联系

Shanfly — [minshaofengc@gmail.com](mailto:minshaofengc@gmail.com)

### 许可

应用代码采用 [GPL-3.0-only](LICENSE)。本项目不随包分发任何字体；随包分发的 FFmpeg/ffprobe 按 LGPL 授权（macOS 为 LGPL-2.1，Windows 为 LGPL-3.0），详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。


### 2.0.14 HDE、母项目、任务监控、报告重做；界面全面排查

- **HDE 工作流**：工具状态拆成两条路线（VFS 读取 / 官方转码），显示已挂载卷、转码器路径与版本、原始探测说明；来源检查改为机型芯片与内联决策卡；缺少任一官方工具时都显示降级确认。
- **母项目**：左侧项目卡匣 + 右侧封面与概况，新建/重命名就地完成，项目字段自动保存，名下任务直接显示进度并可点进监控。
- **任务监控**：空状态是待机监视台；运行/完成任务用大号百分比、指标格、编号阶段条与目标卡片。已完成且无待重试项的任务显示当时保存的存储证据，不再重复出现「尚未完成本次设备检查」。
- **报告档案**：主题改成三张可点卡片；左侧修订时间线，右侧 R 编号报告单（打开 / 定位按钮、四格指标、逐目标结果）；交付结论与存储证据放在报告单下面。
- **工作台**：「新建拷卡」移到大标题「准备下一张卡。」下方；右侧保留送片示意；没有历史任务时显示四个起步入口，1320×880 仍一屏排下。
- **界面修复**：拷贝页底部「创建并开始 / 仅创建任务」在昼/夜两套主题下的可用与禁用配色重做，`⌘↵` 键帽清晰；去掉卡片外多套的描边、顶线和左侧压条；macOS 红绿灯略微上移；英文与 1040×680 窗口无横向溢出。

### 2.0.13 界面收尾：纯色昼/夜、文案瘦身、法语

- **视觉**：默认皮肤「中性」重做为纯灰阶的昼/夜两套——夜＝近黑石墨底 + 骨白字 + 亮白主按钮；昼＝纯白/浅灰底 + 墨黑字 + 墨黑主按钮；不用彩色底与彩色品牌色。
- **骨架**：顶栏收成一行（品牌 + 工作台 / 拷贝 / HDE 工作流 / 母项目 / 任务监控 / 报告），去掉两段式导航与二级页签；版式菜单、设置、帮助留在右侧。
- **版面**：页标题 34px，卡片标题 16px 正常大小写，字段标签 13px；去掉 10px 大写小标题、眉标和装饰性说明。工作台重做成一块大字状态区（空闲 / 进行中 / 需处理），下面是最近任务和存储卷。
- **文案**：用 qu-ai-wei / humanizer 过了一遍中英文界面文案，约 140 条可见文字被改短或改写；报告、母项目、HDE、帮助去掉副标题，设置项与帮助页只留现场真正要看的话。
- **法语**：设置里的语言新增 Français；导航、工作台、拷贝、设置、监控、报告、母项目、HDE、帮助、状态与常用引擎提示（任务生命周期、弹出、关机、报告）已翻译，少见的引擎错误回退英文；时长用公制法语写法。
- **其它**：空态面板、帮助卡片、设置折叠区、输入框、分段控件、徽标全部按新字号重排；仅源码，未打包。

- **设置页**：目录选择按钮改叫「选择目录… / 选择文件…」（不再叫「选择来源」）；代理素材、素材首帧、本地数据、外部工具、关于与更新、移动设备局域网协作收成可折叠分区；数字输入框收窄；本地数据路径中段省略并可一键复制。
- **全流程一致的空态**：任务监控、报告档案、母项目都改成与工作台一致的空态面板（眉标 + 标题 + 说明 + 一个主按钮 + 淡淡的准星留白）；帮助页不再漏出 `**` 记号；母项目空态不再把同一句话写两遍。
- **交互**：页面切换不再上下跳 34px（单页段与工具页保留同高静态页名）；工作台待机时只留一个主按钮；顶栏三枚无文字视图图标收成一个带说明的「版式」菜单；新增 ⌘/Ctrl+1/2/3、⌘/Ctrl+,、拷贝页 ⌘/Ctrl+Enter 快捷键并在帮助页列出。
- **可读性**：路径中段省略、末两段常驻；存储风险条目用「A · 盘名」代替重复四遍的长路径；监控右栏项目信息改为标签在上、值在下。
- **动效**：切页 200ms、行入场 220ms、错落封顶 80ms；减弱动态效果兜底不变。
- **移动端**：配色对齐桌面中性令牌，工作台环境卡改为中性面板 + 状态点，项目卡改为一个主操作 + 并排的「编辑 / 复制」；官网中英文产品截图更新为当前界面。

### 2.0.12 账号功能下线与安全/可靠性修复

- **下线账号登录与设置同步**：移除顶栏登录入口、账号面板、相关 IPC 与启动时账号服务；
  官网账号接口返回 410 Gone（历史数据保留不删），不再收发任何账号/同步请求。
- 修复一批数据正确性问题：扫描不完整不再生成任务；仅校验模式拒绝符号链接/硬链接冒充独立副本；
  目标盘清单只列该目标校验通过的文件；报告修订目录失败后不再永久卡死；数据目录迁移改用
  SQLite 一致性快照；首帧/静帧文件名带路径哈希防撞名；修正 S-Log3 与 C-Log3 还原公式。
- 修复可靠性与安全问题：崩溃后的任务可恢复；零字节素材与取消语义；并发任务共用分片保护；
  报告/清单/诊断包写流错误不再挂起或崩溃；APFS 磁盘映像不再被当成物理独立盘；
  统计上报跳过超窗脏行并落实 24 个月清理；`kv` 与报告打开路径收紧到白名单；伴侣状态损坏可自愈。

### 2.0.11 可选账号、设置同步与更安静的界面（该版本账号功能已在 2.0.12 下线）

- 曾在顶栏提供邮箱验证码登录并同步与机器无关的设置；2.0.12 起入口与服务全部关闭。
- 匿名使用统计保持默认开启，可通过环境变量或启动参数关闭；新增隐私说明页。

### 2.0.10 更新检查、强制重读校验与首帧颜色还原

启动后自动检查新版本，每 7 天一次，发现新版本时在窗口顶部提示一条横幅；同一版本 7 天内只提醒一次。检查只读取版本号，优先读官网清单、失败再试 GitHub Releases，不上传任何本机信息；设置页可完全关闭联网，也可以「立即检查」跳过 7 天窗口。

写入后独立重读校验改为**无条件开启**：拷贝页不再提供开关，主进程也忽略请求里的 `verifyAfterWrite`。目标盘上出现完整文件名的素材，一定是写完又被独立读回来、与源侧逐字节比对通过的。

报告首帧可选颜色还原：套用自选的 `.cube` 3D LUT，或按元数据与文件名识别 Log 曲线（S-Log3 / V-Log / LogC3 / C-Log3 / Log3G10），用公开标准公式还原到 Rec.709。生成的 LUT 缓存在 `color-luts/`；R3D / BRAW 的内嵌预览出厂已是 709，不会被二次还原。报告里逐张标注画面是怎么来的。还原只影响报告缩略图，目标盘上的原始素材不做任何改动。

### 2.0.9 拷贝流程重做与可改数据目录

扫描结果在本次运行期间保留，切换页面或切走窗口不再需要重新扫描；源扫描与设备检查的证据只在输入真的变化（源路径、目标盘、拷贝/校验模式、代理开关）时作废，换盘仍会在创建与启动任务时按指纹拦截。

「检查当前来源与目标」并入「来源 → 目标 → 预检」流程条第三步；界面已扫过源时不再整盘重扫，逐目标区块只保留刷新容量的图标按钮。常驻的解释性小字收进问号图标，鼠标悬停或键盘聚焦时显示。

设置页「本地数据」可分别更改任务数据库、报告档案、日志、HDE 工作目录与协作身份五类目录：复制现有数据后热切换，不覆盖也不删除旧目录；目录不可用时回退默认并写日志；数据库允许外置盘，拒绝网络盘。

创建任务被拒会写入日志，写明拒绝原因与请求摘要。安卓端未随本版更新，仍为 2.0.8 内测候选。

### 2.0.8 存储安全与桌面 / 安卓协作

写入前识别文件系统、物理设备组与共享容量池；共用同一容量池的目标（包括 APFS 容器）合并计算所需空间，拓扑未知时明确标出。同一物理设备上的备份与已知容量不足需显式确认；缺盘、容量检查失败、来源与目标文件系统重叠仍会阻止拷贝，排队写入、恢复、重试与新增目标前会重新核对设备。

任务的安全证据持久化到磁盘；新报告修订区分「内容校验通过」与「物理上相互独立」。历史报告保持不变，缺失的历史证据显示为未知。

局域网协作支持仅限授权目录的预检、单设备与单目录撤销，以及真实的最近认证联系信息；旧版伴侣端可以监控，但需升级后才能新建任务。

安卓端提供「本机拷卡 / 校验」与「电脑协作」双模式，iOS 继续暂停。安卓真机 USB、光学扫码、厂商后台与实时 TLS 仍待验收。
