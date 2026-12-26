/**
 * 媒体元数据探测与首帧提取。
 *
 * 用 FFmpeg / ffprobe 读取素材的拍摄时间、时长、时码、编码与分辨率，
 * 并提取首帧（R3D / BRAW 这类私有格式取文件内嵌的预览图）。
 *
 * 四条硬性设计：
 *   1. **探测失败绝不影响哈希报告**。读不动的素材只是少几行元数据，
 *      拷贝与校验的结论不变。
 *   2. ffprobe / ffmpeg 的查找顺序：用户在设置里指定的目录 >
 *      **随包分发的二进制**（vendor/ffmpeg 打进应用资源，按 CPU 架构选对应文件）
 *      > 系统 PATH。全都找不到就明确说明原因，不做任何猜测。
 *   3. 调用一律走 `exec.ts`，参数数组 + shell:false，且带超时。
 *   4. **首帧来源如实标注**。"解码出来的"和"读的文件内嵌预览"是两回事，
 *      报告里必须让人分得清 —— 预览图分辨率通常低于实际记录分辨率。
 */
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { copyFile, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type {
  FrameRestoreInfo,
  FrameRestoreMode,
  FrameSource,
  LogProfileId,
  MediaProbe
} from '@shared/types'
import { resolveExecutable, runCommand } from '@main/exec'
import { ensureDir, whichInPath } from '@main/fs-utils'
import { executableName, IS_WINDOWS } from '@main/platform'
import type { Logger } from '@main/logger'
import { extractEmbeddedPreview, type EmbeddedPreview } from './embedded-preview'
import {
  detectLogProfile,
  ensureAutoLut,
  frameVideoFilter,
  lutFilter
} from './color-restore'
import {
  canDecodeWithFfmpeg,
  extensionOf,
  fallbackByExtension,
  formatFromFfprobe,
  formatFromMagic,
  usuallyHasEmbeddedPreview,
  type FormatDescriptor
} from './formats'

export interface ProbeOptions {
  /** 是否提取首帧（对长片材有解码开销，按设置决定） */
  extractFrames: boolean
  /**
   * 源内相对路径。
   *
   * 只用于颜色还原时的**关键词识别**：容器元数据经常只写 bt709，
   * 而现场目录名往往直接写着 `A001_SLOG3`。不传就只用元数据判断。
   */
  relPath?: string
  signal?: AbortSignal
}

/**
 * 首帧颜色还原的运行参数。
 *
 * 由 JobManager 在任务开始时一次性设进 probe runner（见 `setColorRestore`），
 * 而不是每个文件都从设置里读一遍 —— 一次任务里几百条素材，读一次就够。
 */
export interface FrameRestoreOptions {
  mode: FrameRestoreMode
  /** `mode === 'lut'` 时用户的 `.cube` 绝对路径 */
  lutPath: string | null
  /** `mode === 'auto'` 且识别不出时的兜底曲线 */
  fallback: LogProfileId | null
  /** 自动生成的 LUT 缓存目录 */
  cacheDir: string
}

export interface MediaProbeRunner {
  /** 探测一个素材文件。永不抛错，失败时返回 available=false 并说明原因。 */
  probe(absPath: string, options: ProbeOptions): Promise<MediaProbe>
  /** 工具是否可用 */
  readonly available: boolean
  /** 不可用原因 */
  readonly unavailableReason: string | null
  /** ffmpeg 是否可用（提取首帧需要它，除了内嵌预览那条路） */
  readonly frameToolAvailable: boolean
  /**
   * 已解析到的 ffmpeg 绝对路径（不可用时为 null）。
   *
   * 给代理生成复用：代理与首帧用的是**同一个** ffmpeg，没必要再解析一遍，
   * 也免得两处解析结果不一致（一处随包、一处 PATH）。
   */
  readonly ffmpegExecutable: string | null
  /** 设置首帧输出目录（报告的 frames/ 子目录） */
  setFrameOutputDir(dir: string): void
  /** 设置候选静帧输出目录（与首帧同目录） */
  setStillFrameOutputDir(dir: string): void
  /** 每条素材出几张候选静帧（0 = 不出） */
  setStillFrameCount(count: number): void
  /** 设置首帧颜色还原（null = 不还原） */
  setColorRestore(options: FrameRestoreOptions | null): void
  /** 重新探测工具位置（用户改了设置之后调用） */
  refresh(userDir?: string | null): Promise<void>
}

/**
 * 会尝试探测的扩展名（小写，不含点）。
 *
 * 佳能 Cinema RAW Light 的 `crm` 现在**在**这个清单里，但它的探测结果与别的格式不同：
 * **有参数、没有画面**。容器是 MOV 系，ffprobe 能读出真实的时长/时码/拍摄时间/分辨率
 * （实测一条 1 GB 素材只要 0.01 秒），但没有 CRAW 解码器、文件里也没有内嵌预览图，
 * 所以永远拿不到首帧 —— 要画面只能用 Canon 官方工具。
 * 详见 media/formats.ts 里 CANON_RAW 那一段的实测记录。
 */
const PROBEABLE_EXTENSIONS = new Set([
  // 专业录制格式
  'mov',
  'mxf',
  'crm',
  'r3d',
  'braw',
  'ari',
  'arx',
  'dng',
  'cine',
  // 通用视频
  'mp4',
  'm4v',
  'avi',
  'mkv',
  'webm',
  'mts',
  'm2ts',
  // 音频
  'wav',
  'bwf',
  'aif',
  'aiff',
  'mp3',
  'flac'
])

/** 无法从元数据得到结果、也不值得花时间的扩展名。 */
export function isProbeable(path: string): boolean {
  return PROBEABLE_EXTENSIONS.has(extensionOf(path))
}

/** 视频类扩展名（决定要不要提首帧；音频不提）。 */
const VIDEO_EXTENSIONS = new Set([
  'mov',
  'mxf',
  'r3d',
  'braw',
  'ari',
  'arx',
  'dng',
  'cine',
  'mp4',
  'm4v',
  'avi',
  'mkv',
  'webm',
  'mts',
  'm2ts'
])

export function isVideoLike(path: string): boolean {
  return VIDEO_EXTENSIONS.has(extensionOf(path))
}

interface FfprobeStream {
  codec_type?: string
  codec_name?: string
  /**
   * 容器里的 fourcc。ffmpeg 认不出编码时**连 codec_name 都不会输出**，
   * 但 fourcc 仍然可靠 —— 佳能 CRM 就是靠这个 `CRAW` 认出来的。
   */
  codec_tag_string?: string
  profile?: string
  width?: number
  height?: number
  r_frame_rate?: string
  avg_frame_rate?: string
  duration?: string
  /**
   * 色彩标记。
   *
   * 现实很骨感：Log 素材装在 709 容器里是行业惯例，所以这三项**经常全是
   * `bt709`**，靠它们认不出 Log。留着是因为偶尔能碰到标对的（例如
   * 某些机型的 `color_transfer=linear`），也是判断"HDR 不要乱还原"的依据。
   */
  color_space?: string
  color_transfer?: string
  color_primaries?: string
  tags?: Record<string, string>
}

interface FfprobeFormat {
  duration?: string
  format_name?: string
  tags?: Record<string, string>
}

interface FfprobeOutput {
  streams?: FfprobeStream[]
  format?: FfprobeFormat
}

export function unavailableMediaProbe(path: string, reason: string): MediaProbe {
  return baseProbe(fallbackByExtension(path), 'none', reason)
}

function baseProbe(
  format: FormatDescriptor,
  frameSource: FrameSource,
  reason: string | null
): MediaProbe {
  return {
    available: false,
    reason,
    capturedAt: null,
    durationSeconds: null,
    timecode: null,
    codec: null,
    width: null,
    height: null,
    frameRate: null,
    firstFrame: null,
    lastFrame: null,
    frameRestore: null,
    stillFrames: [],
    format: format.label,
    formatFamily: format.family,
    frameSource,
    vendorTool: format.vendorTool,
    note: null,
    proxy: null
  }
}

/**
 * 把 "24000/1001" 这种分数帧率转成可读文本。
 *
 * 带合理性检查：R3D 这类"只能看到预览流"的素材，ffprobe 可能报出
 * `1200000/1` 这种荒谬值。报告上出现「1200000 fps」比留空更糟。
 */
function formatFrameRate(raw: string | undefined): string | null {
  if (raw === undefined || raw === '') return null
  const [numeratorRaw, denominatorRaw] = raw.split('/')
  const numerator = Number(numeratorRaw)
  const denominator = denominatorRaw === undefined ? 1 : Number(denominatorRaw)
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null
  const value = numerator / denominator
  if (value < 1 || value > 1000) return null
  return `${value.toFixed(3).replace(/\.?0+$/, '')} fps`
}

/** 在 r_frame_rate / avg_frame_rate 里挑一个合理的。 */
function pickFrameRate(stream: FfprobeStream | undefined): string | null {
  return formatFrameRate(stream?.avg_frame_rate) ?? formatFrameRate(stream?.r_frame_rate)
}

/** 把 "01:23:45:12" 或帧号转成显示用文本。 */
function normalizeTimecode(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === '') return null
  const value = raw.trim()
  if (/^\d{2}:\d{2}:\d{2}[:;]\d{2}$/.test(value)) return value
  if (/^\d+$/.test(value)) return `${value} 帧`
  return value
}

function safeStem(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_')
}

/**
 * 首帧/静帧文件名主干。
 *
 * 只用 basename + safeStem 会撞名：不同目录下同名文件、或全中文文件名
 * 都会被归并成同一个名字，并发探测互相覆盖，报告里张冠李戴。
 * 因此拼上源相对路径的短哈希，保证每个素材稳定且唯一。
 */
function frameStem(absPath: string, key?: string): string {
  const base = safeStem(basename(absPath))
  const digest = createHash('sha256')
    .update(key ?? absPath)
    .digest('hex')
    .slice(0, 10)
  return `${base}-${digest}`
}

/** 列出目录里的 `.jpg` 文件（排序后），读不到就返回空数组。 */
async function listJpegs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.jpg'))
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** 尽力删除一个临时目录；失败不抛错。 */
async function removeDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true })
  } catch {
    /* 清不掉就留给系统，不影响结果 */
  }
}

/**
 * 随包二进制在资源目录里的候选文件名，**按平台不同**。
 *
 * - macOS：一份 universal 安装包里 x64 与 arm64 两套二进制都在，
 *   所以运行时必须带架构后缀去挑（`ffprobe-darwin-arm64`）。
 * - Windows：只出 x64，就是一个普通的 `ffprobe.exe`。
 *
 * 两边都额外保留「无后缀名」的兜底，方便用户自己往资源目录里放一份文件。
 */
function bundledBinaryNames(base: string): string[] {
  if (IS_WINDOWS) return [`${base}.exe`, base]
  return [`${base}-darwin-${process.arch}`, base]
}

/** 让用户自己装 FFmpeg 时的提示按平台给对命令。 */
function installHint(): string {
  return IS_WINDOWS
    ? '可自行安装 FFmpeg（例如在终端执行 winget install Gyan.FFmpeg），或在设置里指定其所在目录。'
    : '可自行安装 FFmpeg（例如 brew install ffmpeg），或在设置里指定其所在目录。'
}

export class FfprobeRunner implements MediaProbeRunner {
  private ffprobePath: string | null = null
  private ffmpegPath: string | null = null
  private frameOutputDir: string | null = null
  /**
   * 候选静帧的输出目录。
   *
   * 默认与首尾帧同目录（报告 frames/），但留独立字段 —— 将来若想让静帧
   * 落到别处（例如单独一个"精选帧"目录）不必再改一轮接口。
   */
  private stillFrameOutputDir: string | null = null
  /** 每条素材出几张候选静帧；0 = 不出（只保留原有首尾帧）。 */
  private stillFrameCount = 0
  /** 首帧颜色还原参数；null = 不还原。 */
  private colorRestore: FrameRestoreOptions | null = null

  constructor(
    private readonly deps: {
      logger: Logger
      /** 用户指定目录；优先级高于随包资源 */
      userDir: string | null
      /** 随应用资源目录（vendor/ffmpeg 打包后在 Contents/Resources/bin 下） */
      bundledDir: string | null
    }
  ) {}

  fork(): FfprobeRunner {
    const runner = new FfprobeRunner(this.deps)
    runner.ffprobePath = this.ffprobePath
    runner.ffmpegPath = this.ffmpegPath
    return runner
  }

  get available(): boolean {
    return this.ffprobePath !== null
  }

  get frameToolAvailable(): boolean {
    return this.ffmpegPath !== null
  }

  get ffmpegExecutable(): string | null {
    return this.ffmpegPath
  }

  get unavailableReason(): string | null {
    if (this.ffprobePath !== null) return null
    return (
      '未找到 ffprobe（随包分发的副本缺失或已损坏，系统与设置目录中也没有），' +
      '因此无法读取拍摄时间、时长、时码与编码信息。' +
      '这部分属于报告的附加内容，缺失不会影响拷贝与哈希校验结果。' +
      'R3D / BRAW 这类私有格式即使没有 ffprobe，也能从文件内嵌预览图取到首帧。' +
      '如需完整元数据，' +
      installHint()
    )
  }

  setFrameOutputDir(dir: string): void {
    this.frameOutputDir = dir
  }

  setStillFrameOutputDir(dir: string): void {
    this.stillFrameOutputDir = dir
  }

  setStillFrameCount(count: number): void {
    this.stillFrameCount = Math.max(0, Math.floor(count))
  }

  /**
   * 设置首帧颜色还原。传 null = 不还原。
   *
   * 与 `setStillFrameCount` 同一套模式：任务开始时设一次，整批素材复用。
   */
  setColorRestore(options: FrameRestoreOptions | null): void {
    this.colorRestore = options
  }

  async refresh(userDir?: string | null): Promise<void> {
    if (userDir !== undefined) this.deps.userDir = userDir
    // 随包二进制的命名按平台不同（见 bundledBinaryNames）：
    // macOS 是 `ffprobe-darwin-<arch>`，Windows 是 `ffprobe.exe`。
    const bundledCandidates =
      this.deps.bundledDir === null
        ? []
        : [
            ...bundledBinaryNames('ffprobe').map((name) =>
              join(this.deps.bundledDir as string, name)
            ),
            ...bundledBinaryNames('ffmpeg').map((name) =>
              join(this.deps.bundledDir as string, name)
            )
          ]

    const candidates: string[] = []
    if (this.deps.userDir !== null) {
      // 用户在设置里指定的目录：按裸名字找（Windows 上会自动补 .exe）
      candidates.push(
        join(this.deps.userDir, executableName('ffprobe')),
        join(this.deps.userDir, executableName('ffmpeg'))
      )
    }
    candidates.push(...bundledCandidates)

    const pathProbe = await whichInPath('ffprobe')
    const pathMux = await whichInPath('ffmpeg')

    // 按声明顺序逐个解析：用户目录 > 随包资源 > 系统 PATH
    let ffprobePath: string | null = null
    let ffmpegPath: string | null = null
    for (const candidate of candidates) {
      const resolved = await resolveExecutable(candidate)
      if (resolved === null) continue
      if (ffprobePath === null && basename(candidate).startsWith('ffprobe')) ffprobePath = resolved
      else if (ffmpegPath === null && basename(candidate).startsWith('ffmpeg'))
        ffmpegPath = resolved
      if (ffprobePath !== null && ffmpegPath !== null) break
    }
    this.ffprobePath = ffprobePath ?? (await resolveExecutable(pathProbe))
    this.ffmpegPath = ffmpegPath ?? (await resolveExecutable(pathMux))

    if (this.ffprobePath !== null) {
      this.deps.logger.info('media', `已找到 ffprobe：${this.ffprobePath}`)
    } else {
      this.deps.logger.warn('media', '未找到 ffprobe，媒体元数据将不可用')
    }
    if (this.ffmpegPath !== null) {
      this.deps.logger.info('media', `已找到 ffmpeg：${this.ffmpegPath}`)
    }
  }

  async probe(absPath: string, options: ProbeOptions): Promise<MediaProbe> {
    if (!isProbeable(absPath)) {
      const format = fallbackByExtension(absPath)
      return baseProbe(format, 'none', '该文件类型不做媒体元数据探测，仅记录文件级哈希。')
    }

    // ---- 1. 先定格式：ffprobe 优先（容器优先于流编码），认不出来再看文件头与扩展名 ----
    const parsed = this.ffprobePath === null ? null : await this.runFfprobe(absPath, options.signal)

    let format: FormatDescriptor
    if (parsed !== null) {
      format = formatFromFfprobe(
        parsed.video?.codec_name,
        parsed.video?.profile,
        absPath,
        parsed.format?.format_name,
        parsed.video?.codec_tag_string
      )
    } else {
      format = (await this.readHeaderDescriptor(absPath)) ?? fallbackByExtension(absPath)
    }

    const probe = baseProbe(format, 'none', null)
    const decodable = canDecodeWithFfmpeg(format.family)

    /*
     * 色彩线索先收集起来，等取首帧时再决定要不要还原。
     * 放在这里是因为 ffprobe 只跑一次 —— 到了 acquireFirstFrame 再补一次
     * 探测既慢又容易和这里的结论打架。
     */
    let colorMeta: { transfer: string | null; primaries: string | null } = {
      transfer: null,
      primaries: null
    }
    let streamTags: Record<string, string> = {}

    // ---- 2. 填元数据 ----
    /*
     * 关键判断：**流级参数可不可信**，不能只看"能不能解码"。
     *
     * · R3D / BRAW 这类私有格式：ffprobe 看到的"视频流"其实是文件里内嵌的
     *   预览图（R3D 会被当成一路 MJPEG）。此时分辨率、帧率、时长全是预览图的
     *   性质，当成素材本身的技术参数写进报告就是错的 —— 容器身份可以采信，
     *   流级参数不能。
     * · 佳能 CRM 是个例外：它的画面轨就是 CRAW 原始轨道本身，不是预览图。
     *   没有解码器 ≠ 参数是错的。实测一条 1 GB 的 R5 C 素材，ffprobe 读出
     *   4096×2160、时长 9.009s、时码 08:21:48:23 —— 这些都是真实记录参数
     *   （来自容器的 stsd/mvhd），不采信反而把有用的信息丢了。
     */
    const streamParamsTrustworthy = decodable || format.family === 'canon-raw'
    if (parsed !== null && streamParamsTrustworthy) {
      const video = parsed.video
      const durationRaw = parsed.format?.duration ?? video?.duration
      const duration = durationRaw === undefined ? Number.NaN : Number(durationRaw)
      const tags = { ...(parsed.format?.tags ?? {}), ...(video?.tags ?? {}) }

      // codec_name 缺失时退到 fourcc（CRM 就是这种情况，fourcc 是 CRAW），
      // 再退到容器名。不要在这里用容器名冒充编码名 —— 那是最后的选择。
      probe.codec =
        video?.codec_name ?? video?.codec_tag_string ?? parsed.format?.format_name ?? null
      probe.width = video?.width ?? null
      probe.height = video?.height ?? null
      probe.frameRate = pickFrameRate(video)
      probe.durationSeconds = Number.isFinite(duration) ? duration : null
      probe.timecode = normalizeTimecode(
        tags['timecode'] ?? tags['com.apple.quicktime.timecode'] ?? tags['TIMECODE']
      )
      const captured =
        tags['creation_time'] ?? tags['com.apple.quicktime.creationdate'] ?? tags['date'] ?? null
      probe.capturedAt = captured === null ? null : String(captured)
      probe.available = true
      // 色彩线索留给取首帧时判断要不要做 Log → Rec.709 还原
      streamTags = tags
      colorMeta = {
        transfer: video?.color_transfer ?? null,
        primaries: video?.color_primaries ?? null
      }
    } else if (parsed !== null) {
      // 只保留容器层面的身份，并说明技术参数去了哪里
      probe.codec = null
      probe.available = true
    }

    // ---- 3. 取首帧 ----
    const videoLike = isVideoLike(absPath)
    const wantsFrame = options.extractFrames && videoLike
    const frameKey = options.relPath ?? absPath

    /*
     * 颜色还原只对**真正解码出来的**画面生效。在这里算一次，
     * 首帧 / 尾帧 / 候选静帧共用同一个 LUT —— 一条素材里三种图颜色不一致
     * 会让人以为读错了卡。
     */
    let restoreLut: string | null = null
    let restoreInfo: FrameRestoreInfo | null = null
    if (wantsFrame && decodable && this.ffmpegPath !== null) {
      const resolved = await this.resolveRestoreLut({
        relPath: options.relPath ?? basename(absPath),
        tags: streamTags,
        colorTransfer: colorMeta.transfer,
        colorPrimaries: colorMeta.primaries
      })
      restoreLut = resolved.lutPath
      restoreInfo = resolved.info
    }

    if (wantsFrame) {
      const frame = await this.acquireFirstFrame(
        absPath,
        decodable,
        restoreLut,
        restoreInfo,
        options.signal,
        frameKey
      )
      if (frame !== null) {
        probe.firstFrame = frame.fileName
        probe.frameSource = frame.source
        probe.frameRestore = frame.restore
        // 预览图的分辨率只在没有真实技术参数时用于填充，并在 note 里说明
        if (frame.width !== null && probe.width === null) probe.width = frame.width
        if (frame.height !== null && probe.height === null) probe.height = frame.height
        probe.available = true
        if (frame.source === 'embedded-preview') {
          probe.lastFrame = null
        }
      }
    }

    // ---- 4. 尾帧只在能真解码时才提 ----
    if (wantsFrame && decodable && this.ffmpegPath !== null) {
      probe.lastFrame = await this.extractFrameWithFfmpeg(
        absPath,
        'last',
        restoreLut,
        options.signal,
        frameKey
      )
    }

    /*
     * ---- 5. 候选静帧（按设置）----
     *
     * 只在"能真解码 + 是视频"时做：私有格式解不出画面，硬做只会浪费一次
     * 注定失败的尝试。与首尾帧一样，失败静默降级 —— 静帧是加分项，
     * 不是拷贝与校验的证据，不该影响任务结论。
     */
    if (
      wantsFrame &&
      videoLike &&
      decodable &&
      this.stillFrameCount > 0 &&
      this.stillFrameOutputDir !== null &&
      this.ffmpegPath !== null
    ) {
      probe.stillFrames = await this.extractCandidateStills(
        absPath,
        this.stillFrameOutputDir,
        this.stillFrameCount,
        restoreLut,
        options.signal,
        frameKey
      )
    }

    probe.note = buildNote(probe, format, wantsFrame, videoLike)
    if (!probe.available && probe.reason === null) {
      probe.reason = '该素材没有可读取的元数据，也没有可用于提取首帧的内嵌预览图。'
    }

    return probe
  }

  /* ---------------------------------------------------------------- *
   * ffprobe
   * ---------------------------------------------------------------- */

  private async runFfprobe(
    absPath: string,
    signal?: AbortSignal
  ): Promise<{ video: FfprobeStream | undefined; format: FfprobeFormat | undefined } | null> {
    if (signal?.aborted === true) return null

    const result = await runCommand(
      this.ffprobePath as string,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '--', absPath],
      { timeoutMs: 20_000, ...(signal === undefined ? {} : { signal }) }
    )

    if (result.spawnError !== null || result.timedOut || result.code !== 0) return null

    try {
      const parsed = JSON.parse(result.stdout) as FfprobeOutput
      const video = parsed.streams?.find((stream) => stream.codec_type === 'video')
      return { video, format: parsed.format }
    } catch {
      return null
    }
  }

  /** 读文件头做特征识别（ffprobe 不可用或认不出来时）。 */
  private async readHeaderDescriptor(absPath: string): Promise<FormatDescriptor | null> {
    try {
      const handle = await open(absPath, 'r')
      try {
        const size = (await handle.stat()).size
        const length = Math.min(4 * 1024 * 1024, size)
        if (length <= 0) return null
        const buffer = Buffer.allocUnsafe(length)
        await handle.read(buffer, 0, length, 0)
        return formatFromMagic(buffer, absPath)
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
  }

  /* ---------------------------------------------------------------- *
   * 首帧获取：先试真解码，不行再读内嵌预览
   * ---------------------------------------------------------------- */

  private async acquireFirstFrame(
    absPath: string,
    decodable: boolean,
    lutPath: string | null,
    restoreInfo: FrameRestoreInfo | null,
    signal: AbortSignal | undefined,
    frameKey: string
  ): Promise<{
    fileName: string
    source: FrameSource
    width: number | null
    height: number | null
    restore: FrameRestoreInfo | null
  } | null> {
    const canDecode = decodable && this.ffmpegPath !== null

    if (canDecode) {
      const decoded = await this.extractFrameWithFfmpeg(absPath, 'first', lutPath, signal, frameKey)
      if (decoded !== null) {
        return {
          fileName: decoded,
          source: 'decoded',
          width: null,
          height: null,
          restore: restoreInfo
        }
      }
      // 解码失败（文件损坏 / 编码不支持）时，仍然值得试试内嵌预览
    }

    if (signal?.aborted === true || this.frameOutputDir === null) return null

    // 读文件失败必须吃掉 —— probe() 的契约是"永不抛错"，
    // 一条读不动的素材不该让整个任务的分析阶段炸掉。
    let preview: EmbeddedPreview | null = null
    try {
      preview = await extractEmbeddedPreview(absPath, signal === undefined ? {} : { signal })
    } catch (error) {
      this.deps.logger.warn('media', `读取内嵌预览失败：${absPath} —— ${String(error)}`)
      return null
    }
    if (preview === null) return null

    try {
      await ensureDir(this.frameOutputDir)
      const fileName = `${frameStem(absPath, frameKey)}-first.jpg`
      await writeFile(join(this.frameOutputDir, fileName), preview.jpeg)
      /*
       * 内嵌预览**不做还原**，`restore` 一律为 null。
       *
       * R3D / BRAW 文件里的预览图是摄影机自己生成的 709 画面，
       * 出厂就已经还原过了。再套一次 LUT 会二次还原：黑位被压死、
       * 高光染色，比灰片更容易误导人。
       */
      return {
        fileName,
        source: 'embedded-preview',
        width: preview.width,
        height: preview.height,
        restore: null
      }
    } catch (error) {
      this.deps.logger.warn('media', `内嵌预览图写入失败：${String(error)}`)
      return null
    }
  }

  /**
   * 决定这一条素材用哪个 LUT。
   *
   * 三条路径：
   *   · 关掉 → 不还原
   *   · 用户 LUT → 直接用（哪怕识别不出 Log 也照用，用户说了算）
   *   · 自动 → 先识别，识别不出退到用户设的兜底曲线，再不行就不还原
   */
  private async resolveRestoreLut(detect: {
    relPath: string
    tags: Record<string, string>
    colorTransfer: string | null
    colorPrimaries: string | null
  }): Promise<{ lutPath: string | null; info: FrameRestoreInfo | null }> {
    const restore = this.colorRestore
    if (restore === null || restore.mode === 'off') return { lutPath: null, info: null }

    if (restore.mode === 'lut') {
      if (restore.lutPath === null || restore.lutPath.trim() === '') {
        return { lutPath: null, info: null }
      }
      return {
        lutPath: restore.lutPath,
        info: { mode: 'lut', profile: null, lutName: basename(restore.lutPath) }
      }
    }

    const detected = detectLogProfile(detect)
    const profile = detected ?? restore.fallback
    if (profile === null) return { lutPath: null, info: null }

    try {
      const lutPath = await ensureAutoLut(profile, restore.cacheDir)
      return { lutPath, info: { mode: 'auto', profile, lutName: null } }
    } catch (error) {
      // LUT 生成失败只影响"画面好不好看"，绝不影响拷贝与校验
      this.deps.logger.warn('media', `自动还原 LUT 生成失败，本次不还原：${String(error)}`)
      return { lutPath: null, info: null }
    }
  }

  /**
   * 用 ffmpeg 解码出一帧。
   *
   * 首帧用 `-ss 0`；尾帧用 `-sseof -1` 从结尾回退取样 ——
   * 比 seek 到 duration 更稳，VFR 与截断文件都能取到。
   */
  private async extractFrameWithFfmpeg(
    absPath: string,
    which: 'first' | 'last',
    lutPath: string | null = null,
    signal?: AbortSignal,
    frameKey?: string
  ): Promise<string | null> {
    if (this.ffmpegPath === null || this.frameOutputDir === null) return null
    if (signal?.aborted === true) return null

    try {
      await ensureDir(this.frameOutputDir)
    } catch {
      return null
    }

    const fileName = `${frameStem(absPath, frameKey)}-${which}.jpg`
    const output = join(this.frameOutputDir, fileName)
    const seek = which === 'first' ? [] : ['-sseof', '-1']

    const result = await runCommand(
      this.ffmpegPath,
      [
        '-nostdin',
        '-y',
        ...seek,
        '-i',
        absPath,
        '-frames:v',
        '1',
        '-vf',
        frameVideoFilter({ width: 640, lutPath }),
        '-q:v',
        '4',
        output
      ],
      { timeoutMs: 60_000, ...(signal === undefined ? {} : { signal }) }
    )

    if (result.spawnError !== null || result.timedOut || result.code !== 0) return null

    // ffmpeg 有可能"退出码为 0 但没写出文件"，必须实际确认
    try {
      const written = await readFile(output)
      if (written.length < 512) return null
    } catch {
      return null
    }

    return fileName
  }

  /* ---------------------------------------------------------------- *
   * 候选静帧：均匀取样 + 本地清晰度打分
   * ---------------------------------------------------------------- */

  /**
   * 抽出 N 张候选静帧。
   *
   * ## 选帧策略（本地启发式，无任何模型）
   *
   *   1. 按固定时间间隔在片子里均匀取 **候选**（比目标张数多一倍），
   *      保证不会全挤在开头；
   *   2. 对每张候选用 ffmpeg 的 `blurdetect` 滤镜算**模糊度**
   *      （`lavfi.blur`，越小越清晰），再按清晰度排序；
   *   3. 取最清晰的前 N 张落盘。
   *
   * ## 为什么不用 AI 判闭眼 / 表情
   *
   * 本项目的素材处理**完全在本机、不联网**，也不随包分发任何模型权重。
   * 闭眼 / 表情 / 构图属于语义判断，本地启发式做不到，也不假装能做 ——
   * 这里只保证"不糊"，剩下的挑选交给使用者，符合"3-4 张供挑选"的初衷。
   *
   * 全程**不抛错**：任何一张取不到都只是少一张，绝不影响哈希报告。
   */
  private async extractCandidateStills(
    absPath: string,
    outputDir: string,
    count: number,
    lutPath: string | null = null,
    signal?: AbortSignal,
    frameKey?: string
  ): Promise<string[]> {
    if (this.ffmpegPath === null || count <= 0) return []
    if (signal?.aborted === true) return []

    // 候选数：比目标多一倍（至少多 2），给打分留出选择余地
    const candidateCount = Math.min(12, Math.max(count + 2, count * 2))

    // 用 fps 均匀采样：先求出时长，再算等效采样率；拿不到时长就退到按帧数抽。
    const duration = await this.probeDurationSeconds(absPath, signal)
    const sampleFps = duration !== null && duration > 0 ? candidateCount / duration : null

    // 每个探测用自己唯一的临时目录：fix 的 .stills-tmp 会被并发探测共用，
    // 互相读到别人的帧、甚至互相删掉正在写的文件。
    let tmpDir = ''
    try {
      await ensureDir(outputDir)
      tmpDir = await mkdtemp(join(outputDir, '.stills-tmp-'))
    } catch {
      return []
    }

    try {
      // 1) 抽出候选帧（小尺寸即可，打分只需相对清晰度）
      const candidatePattern = join(tmpDir, 'cand-%02d.jpg')
      const baseFilter =
        sampleFps !== null
          ? `fps=${sampleFps.toFixed(6)},scale=480:-2`
          : `select='not(mod(n\\,${Math.max(1, Math.round(30 / candidateCount))}))',scale=480:-2`
      // 静帧与首帧用同一个 LUT，否则一条素材里两种图颜色会不一样
      const selectFilter = lutPath === null ? baseFilter : `${baseFilter},${lutFilter(lutPath)}`

      const extract = await runCommand(
        this.ffmpegPath,
        [
          '-nostdin',
          '-y',
          '-i',
          absPath,
          '-frames:v',
          String(candidateCount),
          '-vf',
          selectFilter,
          '-q:v',
          '3',
          candidatePattern
        ],
        { timeoutMs: 120_000, ...(signal === undefined ? {} : { signal }) }
      )
      if (extract.spawnError !== null || extract.timedOut || extract.code !== 0) return []

      const candidates = await listJpegs(tmpDir)
      if (candidates.length === 0) return []

      // 2) 逐个算模糊度（越小越清晰）
      const scored: { file: string; blur: number }[] = []
      for (const file of candidates) {
        const blur = await this.measureBlur(join(tmpDir, file), signal)
        scored.push({ file, blur })
      }

      // 3) 取最清晰的前 N 张，复制到最终的 frames/ 目录并改成稳定的文件名
      scored.sort((a, b) => a.blur - b.blur)
      const picked = scored.slice(0, count)

      const stem = frameStem(absPath, frameKey)
      const result: string[] = []
      for (let i = 0; i < picked.length; i++) {
        const entry = picked[i] as { file: string; blur: number }
        const destName = `${stem}-still${i + 1}.jpg`
        try {
          await copyFile(join(tmpDir, entry.file), join(outputDir, destName))
          result.push(destName)
        } catch {
          /* 单张复制失败就跳过，不影响其余 */
        }
      }

      return result
    } finally {
      // 无论成功还是提前返回，临时目录都必须清掉（旧候选图会被下次探测误读）
      await removeDir(tmpDir)
    }
  }

  /**
   * 用 `blurdetect` + `metadata=print` 读出某一帧的模糊度。
   *
   * 返回 `lavfi.blur` 的值（0 = 最清晰，越大越糊）；取不到时返回 `Infinity`，
   * 这样这一帧会在排序里垫底，等效于"宁可不要也不要一张读不出清晰度的图"。
   */
  private async measureBlur(imageAbsPath: string, signal?: AbortSignal): Promise<number> {
    if (this.ffmpegPath === null) return Number.POSITIVE_INFINITY

    const result = await runCommand(
      this.ffmpegPath,
      [
        '-nostdin',
        '-i',
        imageAbsPath,
        '-vf',
        'blurdetect=block_pct=80,metadata=print:file=-',
        '-f',
        'null',
        '-'
      ],
      { timeoutMs: 30_000, ...(signal === undefined ? {} : { signal }) }
    )
    if (result.spawnError !== null || result.timedOut) return Number.POSITIVE_INFINITY

    // metadata=print 的输出形如： `lavfi.blur=0.123`
    const match = /lavfi\.blur=([0-9.]+)/.exec(result.stdout)
    if (match === null) return Number.POSITIVE_INFINITY
    const value = Number.parseFloat(match[1] as string)
    return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY
  }

  /** 探测时长（秒）；拿不到返回 null。 */
  private async probeDurationSeconds(
    absPath: string,
    signal?: AbortSignal
  ): Promise<number | null> {
    const parsed = await this.runFfprobe(absPath, signal)
    if (parsed === null) return null
    const raw = parsed.format?.duration ?? parsed.video?.duration
    if (raw === undefined) return null
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? value : null
  }
}

/**
 * 生成面向用户的说明。
 *
 * 只在**确实有需要解释的事情**时才写 —— 一切正常时不要塞废话，
 * 报告里满屏的"正常"会把人训练成不看备注。
 */
/**
 * 组装面向读者的说明文字。
 *
 * `wantedFrame` 为 false 有**两种完全不同的原因**，不能混为一谈：
 *   · 设置里关掉了首帧提取 —— 那确实该提示"去设置里打开"；
 *   · 这个扩展名压根不属于视频（例如佳能 .CRM：明知解不出来，就不去读那几个 GB）——
 *     此时提示"去设置里打开"是**误导**，开了也拿不到画面。
 * 所以额外收一个 `videoLike`，只有真的是视频类素材才提设置项。
 */
function buildNote(
  probe: MediaProbe,
  format: FormatDescriptor,
  wantedFrame: boolean,
  videoLike: boolean
): string | null {
  const parts: string[] = []
  const decodable = canDecodeWithFfmpeg(format.family)

  if (!decodable) {
    parts.push(`${format.label} 使用厂商私有编码，FFmpeg 没有对应解码器，无法直接解码画面。`)
    if (usuallyHasEmbeddedPreview(format.family)) {
      parts.push(
        '首帧取自摄影机写在文件内部的预览图；表格中的分辨率同样来自该预览图，' +
          '通常低于实际记录分辨率，请以原件参数为准。'
      )
    } else {
      parts.push('该格式也没有可用的内嵌预览图，因此本报告不含该素材的画面。')
    }
    if (format.vendorTool !== null) {
      parts.push(`如需完整技术参数与逐帧提取，请使用官方工具：${format.vendorTool}。`)
    }
  }

  if (probe.frameSource === 'embedded-preview' && decodable) {
    parts.push('首帧来自文件内嵌的预览图（直接解码失败后的回退路径）。')
  }

  if (wantedFrame && probe.firstFrame === null) {
    parts.push('本次未能取到首帧画面，该文件仅记录哈希与体积。')
  }

  if (!wantedFrame && videoLike && probe.formatFamily !== 'audio') {
    parts.push('本次未提取首帧（可在设置中开启「为视频素材提取首帧」）。')
  }

  return parts.length === 0 ? null : parts.join(' ')
}
