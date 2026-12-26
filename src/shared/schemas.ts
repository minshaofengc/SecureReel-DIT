/**
 * 所有来自渲染进程的输入都在这里做 Zod 校验。
 *
 * 主进程的 IPC 处理器一律先 `safeParse` 再使用，绝不信任界面传来的任何字符串。
 * 这既是项目的硬性要求，也是防止路径穿越与命令注入的第一道闸门。
 */
import { z } from 'zod'
import {
  HASH_ALGORITHMS,
  FILE_STATES,
  FRAME_RESTORE_MODES,
  JOB_MODES,
  LANGUAGES,
  LOG_PROFILES,
  MANIFEST_FORMATS,
  MAX_COPY_NOTES_LENGTH,
  MAX_CREW_ROWS,
  MAX_LENS_ROWS,
  MAX_PARENT_NAME_LENGTH,
  MAX_PROJECT_NOTES_LENGTH,
  PERFORMANCE_MODES,
  PROXY_CODECS,
  PROXY_PROFILES,
  PROXY_RESOLUTIONS,
  REPORT_THEMES,
  THEME_MODES,
  THEMES
} from './types'

/**
 * 绝对路径校验。
 *
 * - 必须是绝对路径（POSIX 以 / 开头，或 Windows 盘符）
 * - 禁止包含 NUL 字符
 * - 不接受空串
 */
export const absolutePathSchema = z
  .string()
  .min(1, '路径不能为空')
  .max(4096, '路径过长')
  .refine((v) => !v.includes('\0'), '路径包含非法字符')
  .refine(
    (v) => v.startsWith('/') || /^[A-Za-z]:[\\/]/.test(v) || v.startsWith('\\\\'),
    '必须使用绝对路径'
  )

export const jobIdSchema = z.string().regex(/^job_[A-Za-z0-9_-]{6,40}$/, '非法的任务 ID')

/**
 * 标题栏叠加层的颜色。
 *
 * 这两个值会被交给 Electron 的原生窗口 API，所以只放行**颜色字面量**，
 * 不接受任意字符串 —— 界面传什么都不该让主进程拿到非颜色内容。
 * 允许 `#rgb` / `#rrggbb` / `#rrggbbaa` 与 `rgb()` / `rgba()`。
 */
const cssColorSchema = z
  .string()
  .max(64, '颜色值过长')
  .regex(/^(#[0-9a-fA-F]{3,8}|rgba?\([\d\s.,%/]+\))$/, '颜色格式不合法')

export const titleBarOverlaySchema = z.object({
  color: cssColorSchema,
  symbolColor: cssColorSchema
})

export const parentProjectIdSchema = z
  .string()
  .regex(/^prj_[A-Za-z0-9_-]{6,40}$/, '非法的母项目 ID')

export const crewEntrySchema = z.object({
  role: z.string().max(80, '职务过长'),
  name: z.string().max(80, '姓名过长')
})

export const lensEntrySchema = z.object({
  model: z.string().max(120, '镜头型号过长'),
  detail: z.string().max(120, '镜头信息过长')
})

/**
 * 项目级共享信息。母项目与每次拷贝共用同一份校验。
 *
 * `lenses` / `crew` 上的 `.default([])` 是刻意的：老记录里没有这些字段，
 * 若设成必填，读出来再保存一次就会被拦下 —— 用户什么都没改却存不上。
 */
export const projectDetailsSchema = z.object({
  projectName: z.string().max(160, '项目名过长'),
  shootDay: z.string().max(40, '拍摄日过长'),
  camera: z.string().max(120, '机型过长'),
  lenses: z
    .array(lensEntrySchema)
    .max(MAX_LENS_ROWS, `镜头行数不能超过 ${MAX_LENS_ROWS} 行`)
    .default([]),
  notes: z.string().max(MAX_PROJECT_NOTES_LENGTH, `备注不能超过 ${MAX_PROJECT_NOTES_LENGTH} 字`),
  crew: z
    .array(crewEntrySchema)
    .max(MAX_CREW_ROWS, `职务行数不能超过 ${MAX_CREW_ROWS} 行`)
    .default([])
})

export const projectDraftSchema = projectDetailsSchema.extend({
  cardLabel: z.string().max(120, '卡号过长'),
  copyNotes: z.string().max(MAX_COPY_NOTES_LENGTH, `备注不能超过 ${MAX_COPY_NOTES_LENGTH} 字`)
})

export const projectInfoSchema = projectDraftSchema.extend({
  parentProjectName: z.string().nullable(),
  updatedAt: z.string().nullable()
})

/**
 * 创建任务。
 *
 * 项目信息随创建一次带全（而不是创建成功后再调一次保存）：
 * 少一次 IPC，且不存在"整包覆盖"把主进程按来源盘推出的卡号冲掉的坑。
 */
export const preflightConfirmationSchema = z
  .object({
    fingerprint: z.string().min(1).max(256),
    acceptRisks: z.boolean()
  })
  .strict()
export const jobPreflightSchema = z
  .object({
    sourcePath: absolutePathSchema,
    targets: z
      .array(z.object({ path: absolutePathSchema }))
      .min(1)
      .max(8),
    mode: z.enum(JOB_MODES),
    proxyEnabled: z.boolean().optional(),
    requiredBytes: z.number().int().nonnegative().optional()
  })
  .strict()
export const jobSafetyActionSchema = z
  .object({
    jobId: jobIdSchema,
    preflightConfirmation: preflightConfirmationSchema.optional()
  })
  .strict()

export const createJobSchema = z.object({
  preflightConfirmation: preflightConfirmationSchema.optional(),
  name: z.string().min(1, '请填写任务名称').max(120, '任务名称过长'),
  sourcePath: absolutePathSchema,
  targets: z
    .array(z.object({ path: absolutePathSchema }))
    .min(1, '至少需要一个目标')
    .max(8, '最多 8 个目标'),
  /** 任务模式；缺省 = copy（拷贝 + 校验） */
  mode: z.enum(JOB_MODES).optional(),
  hashAlgorithm: z.enum(HASH_ALGORITHMS).optional(),
  manifestFormat: z.enum(MANIFEST_FORMATS).optional(),
  /**
   * 已废弃：写入后独立重读校验**恒为开启**，主进程忽略这里的值。
   *
   * 字段留着只为兼容尚未升级的旧版移动端 —— 它还在传 true。
   * 新版界面不传，也没有任何开关可以关掉校验。
   */
  verifyAfterWrite: z.boolean().optional(),
  /** 本次任务是否出代理；缺省 = 用全局设置 */
  proxyEnabled: z.boolean().optional(),
  proxyResolution: z.enum(PROXY_RESOLUTIONS).optional(),
  proxyCodec: z.enum(PROXY_CODECS).optional(),
  proxyProfile: z.enum(PROXY_PROFILES).optional(),
  /** 本次任务的代理 LUT；null 或缺省 = 用全局默认 */
  proxyLutPath: z.union([absolutePathSchema, z.null()]).optional(),
  /** 归属的母项目；null 或缺省 = 未分组 */
  parentProjectId: z.union([parentProjectIdSchema, z.null()]).optional(),
  /** 本次拷贝的项目信息；缺省 = 全空 */
  project: projectDraftSchema.optional()
})

export const createParentProjectSchema = z.object({
  name: z.string().min(1, '请填写母项目名称').max(MAX_PARENT_NAME_LENGTH, '母项目名称过长'),
  details: projectDetailsSchema.default({
    projectName: '',
    shootDay: '',
    camera: '',
    lenses: [],
    notes: '',
    crew: []
  })
})

export const parentProjectIdOnlySchema = z.object({
  parentProjectId: parentProjectIdSchema
})

export const renameParentProjectSchema = z.object({
  parentProjectId: parentProjectIdSchema,
  name: z.string().min(1, '请填写母项目名称').max(MAX_PARENT_NAME_LENGTH, '母项目名称过长')
})

export const updateParentProjectSchema = z.object({
  parentProjectId: parentProjectIdSchema,
  name: z.string().min(1).max(MAX_PARENT_NAME_LENGTH, '母项目名称过长').optional(),
  details: projectDetailsSchema.optional()
})

export const setJobParentSchema = z.object({
  jobId: jobIdSchema,
  parentProjectId: z.union([parentProjectIdSchema, z.null()])
})

/** 可配置数据目录：类别 + 绝对路径。 */
export const dataCategorySchema = z.enum(['db', 'reports', 'logs', 'hde', 'companion'])

export const dataRelocateSchema = z
  .strictObject({
    category: dataCategorySchema,
    path: absolutePathSchema
  })

export const settingsPatchSchema = z
  .strictObject({
    language: z.enum(LANGUAGES),
    themeId: z.enum(THEMES),
    themeMode: z.enum(THEME_MODES),
    hashAlgorithm: z.enum(HASH_ALGORITHMS),
    manifestFormat: z.enum(MANIFEST_FORMATS),
    autoCheckUpdates: z.boolean(),
    maxParallelTargets: z.number().int().min(1).max(8),
    performanceMode: z.enum(PERFORMANCE_MODES),
    resumePartialFiles: z.boolean(),
    ejectAfterCopy: z.boolean(),
    ffmpegDir: z.union([absolutePathSchema, z.null()]),
    arrirawHdePath: z.union([absolutePathSchema, z.null()]),
    acceptHdeDowngrade: z.boolean(),
    extractFrames: z.boolean(),
    /** 0 表示不限制；上限 100000 只是防止界面填入荒谬值 */
    maxFrameExtractions: z.number().int().min(0).max(100_000),
    frameConcurrency: z.number().int().min(1).max(8),
    frameRestoreMode: z.enum(FRAME_RESTORE_MODES),
    frameRestoreLutPath: z.union([absolutePathSchema, z.null()]),
    frameRestoreFallback: z.union([z.enum(LOG_PROFILES), z.null()]),
    soundEnabled: z.boolean(),
    soundVolume: z.number().min(0).max(1),
    generateReport: z.boolean(),
    reportTheme: z.enum(REPORT_THEMES),
    reportOutputDir: z.union([absolutePathSchema, z.null()]),
    shutdownAfterCopy: z.boolean(),
    proxyEnabled: z.boolean(),
    proxyProfile: z.enum(PROXY_PROFILES),
    proxyResolution: z.enum(PROXY_RESOLUTIONS),
    proxyCodec: z.enum(PROXY_CODECS),
    proxyLutPath: z.union([absolutePathSchema, z.null()]),
    /** 与设置页的 1–4 档保持一致 */
    proxyConcurrency: z.number().int().min(1).max(4),
    /** 0 = 不出候选静帧；与设置页的 0–4 档保持一致 */
    stillFrameCount: z.number().int().min(0).max(4),
    /** 匿名使用统计开关（隐藏，仅环境变量/启动参数/数据库可改） */
    usageStatsEnabled: z.boolean()
  })
  .partial()

export const accountRequestCodeSchema = z.strictObject({
  email: z.string().min(5).max(254)
})

export const accountVerifySchema = z.strictObject({
  email: z.string().min(5).max(254),
  code: z.string().regex(/^\d{6}$/)
})

export const pathPickSchema = z.object({
  kind: z.enum(['directory', 'file']),
  title: z.string().max(200).optional()
})

export const reportPathSchema = z.object({
  path: absolutePathSchema
})

export const tailSchema = z.object({
  lines: z.number().int().min(1).max(2000).optional()
})

/**
 * 通用键值读写（`settings_kv` 里**不属于 AppSettings** 的那些零散状态）。
 *
 * 存在的理由和主进程里`getKv` / `setKv` 的注释一样：
 * 有些状态既不是用户偏好（不该跟着设置被重置），
 * 也不该为此给 AppSettings 加一个字段。
 *
 * 键名限死成一段安全字符：这条通道直通SQLite 的键，
 * 而渲染层拿得到用户输入，写进不认识的键只会把库里搅脏。
 * 值限 200 字符 —— 已够放一个标记位，不必给它开口子。
 */
export const kvGetSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(64)
    // 只允许界面自己的 ui.* 键：绝不能通过 IPC 读写 app（设置整包）、
    // sync.at.*、usage.installId、update.* 等内部状态。
    .regex(/^ui\.[a-zA-Z0-9_-]{1,60}$/)
})

export const kvSetSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(64)
    .regex(/^ui\.[a-zA-Z0-9_-]{1,60}$/),
  value: z.string().max(200)
})

/**
 * 检查更新。
 *
 * `force=true` 是设置页的「立即检查」，跳过 7 天节流；
 * 启动时的自动检查传 false（或不传）。
 */
export const updateCheckSchema = z.object({
  force: z.boolean().optional()
})

export const reportRequestSchema = z.object({
  jobId: jobIdSchema,
  theme: z.enum(REPORT_THEMES).optional()
})

export const fileQuerySchema = z.object({
  jobId: jobIdSchema,
  limit: z.number().int().min(1).max(5000).default(500),
  offset: z.number().int().min(0).default(0),
  filter: z
    .object({ search: z.string().max(512).optional(), state: z.enum(FILE_STATES).optional() })
    .strict()
    .default({})
})
