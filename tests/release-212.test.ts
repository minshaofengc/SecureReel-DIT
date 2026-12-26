/**
 * 2.0.12 回归：红线修复对应的最小自动化断言。
 */
import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/main/db/store'
import { Logger } from '../src/main/logger'
import { CopyEngine } from '../src/main/core/copy-engine'
import { PauseGate } from '../src/main/core/concurrency'
import { walkFiles } from '../src/main/fs-utils'
import { kvGetSchema, kvSetSchema } from '../src/shared/schemas'
import { isReportableDay } from '../src/shared/usage'
import { humanDuration } from '../src/shared/format'
import { LOG_CURVES } from '../src/main/media/color-restore'
import { MobileCompanion } from '../src/main/mobile-companion/server'
import type { CopyJob } from '../src/shared/types'
import { DEFAULT_SETTINGS } from '../src/shared/types'

describe('2.0.12 回归', () => {
  it('崩溃后把 running/queued 归一为 paused，恢复按钮可用', async () => {
    const store = await Store.openInMemory()
    try {
      const base = {
        name: 'x',
        mode: 'copy' as const,
        sourcePath: '/tmp/a',
        sourceRootName: '',
        sourceKind: 'generic' as const,
        isCodExVfs: false,
        parentProjectId: null,
        targets: [],
        hashAlgorithm: 'xxhash64' as const,
        manifestFormat: 'asc-mhl-2.0' as const,
        verifyAfterWrite: true,
        proxyEnabled: false,
        proxyResolution: '1080p' as const,
        proxyCodec: 'prores' as const,
        proxyProfile: '422-proxy' as const,
        proxyLutPath: null,
        totalFiles: 0,
        totalBytes: 0,
        filesDone: 0,
        filesFailed: 0,
        bytesDone: 0,
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
        degradationNotice: null
      }
      store.insertJob({ ...base, id: 'job_normrun01', state: 'running' } as CopyJob)
      store.insertJob({ ...base, id: 'job_normque01', state: 'queued' } as CopyJob)
      expect(store.normalizeInterruptedJobs()).toBe(2)
      expect(store.getJob('job_normrun01')?.state).toBe('paused')
      expect(store.getJob('job_normque01')?.state).toBe('paused')
      expect(store.normalizeInterruptedJobs()).toBe(0)
    } finally {
      store.close()
    }
  })

  it('kv IPC 拒绝内部键，只允许 ui.*', () => {
    expect(kvGetSchema.safeParse({ key: 'ui.viewMode' }).success).toBe(true)
    expect(kvSetSchema.safeParse({ key: 'ui.viewMode', value: 'compact' }).success).toBe(true)
    for (const key of ['app', 'sync.at.language', 'usage.installId', 'update.lastResult', 'lastJobDraft']) {
      expect(kvGetSchema.safeParse({ key }).success).toBe(false)
      expect(kvSetSchema.safeParse({ key, value: 'x' }).success).toBe(false)
    }
  })

  it('统计窗口与英文时长格式化', () => {
    const now = Date.parse('2026-11-24T12:00:00Z')
    expect(isReportableDay('2026-11-24', now)).toBe(true)
    expect(isReportableDay('2026-08-26', now)).toBe(true)
    expect(isReportableDay('2026-08-25', now)).toBe(false)
    expect(isReportableDay('2026-11-25', now)).toBe(true)
    expect(isReportableDay('2026-11-26', now)).toBe(false)
    expect(humanDuration(90, 'en')).toBe('1m 30s')
    expect(humanDuration(90)).toBe('1 分 30 秒')
  })

  it('C-Log3 用正确的上段常数与 90% 白归一（18% 灰 ≈ 0.3434）', () => {
    expect(LOG_CURVES.clog3.encode(0.18)).toBeCloseTo(0.3434, 3)
    expect(LOG_CURVES.clog3.decode(0.3434)).toBeCloseTo(0.18, 3)
    // 分段连续：阈值两侧不跳变
    const low = LOG_CURVES.clog3.encode(0.0126 - 1e-5)
    const high = LOG_CURVES.clog3.encode(0.0126 + 1e-5)
    expect(Math.abs(high - low)).toBeLessThan(1e-3)
    for (const value of [0.001, 0.01, 0.0126, 0.18, 0.9]) {
      expect(LOG_CURVES.clog3.decode(LOG_CURVES.clog3.encode(value))).toBeCloseTo(value, 4)
    }
  })

  it('S-Log3 分段连续且 41 IRE 解码回 18%', () => {
    const low = LOG_CURVES.slog3.encode(0.01125 - 1e-5)
    const high = LOG_CURVES.slog3.encode(0.01125 + 1e-5)
    expect(Math.abs(high - low)).toBeLessThan(1e-3)
    expect(LOG_CURVES.slog3.decode(0.4106)).toBeCloseTo(0.18, 3)
    for (const value of [0.001, 0.01125, 0.18, 0.9]) {
      expect(LOG_CURVES.slog3.decode(LOG_CURVES.slog3.encode(value))).toBeCloseTo(value, 4)
    }
  })

  it('walkFiles 跳过 ._* 伴随文件并告警符号链接', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sr-walk-'))
    try {
      await writeFile(join(dir, 'a.mov'), 'x')
      await writeFile(join(dir, '._a.mov'), 'junk')
      await symlink(join(dir, 'a.mov'), join(dir, 'link.mov'))
      const walk = await walkFiles(dir)
      expect(walk.files.map((f) => f.relPath)).toEqual(['a.mov'])
      expect(walk.warnings.some((w) => w.includes('link.mov'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('仅校验模式拒绝指向源文件的符号链接目标', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sr-verify-'))
    const store = await Store.openInMemory()
    try {
      const source = join(dir, 'source')
      const target = join(dir, 'target')
      await mkdir(source)
      await mkdir(target)
      await writeFile(join(source, 'clip.bin'), 'same bytes')
      await symlink(join(source, 'clip.bin'), join(target, 'clip.bin'))
      const job: CopyJob = {
        id: 'job_verifysym1',
        name: 'verify',
        mode: 'verify',
        sourcePath: source,
        sourceRootName: '',
        sourceKind: 'generic',
        isCodExVfs: false,
        parentProjectId: null,
        targets: [
          {
            id: 'tgt_1',
            path: target,
            label: 'target',
            enabled: true,
            freeBytes: null,
            writable: false
          }
        ],
        hashAlgorithm: 'xxhash64',
        manifestFormat: 'asc-mhl-2.0',
        verifyAfterWrite: true,
        proxyEnabled: false,
        proxyResolution: '1080p',
        proxyCodec: 'prores',
        proxyProfile: '422-proxy',
        proxyLutPath: null,
        state: 'draft',
        totalFiles: 1,
        totalBytes: 10,
        filesDone: 0,
        filesFailed: 0,
        bytesDone: 0,
        createdAt: new Date().toISOString(),
        startedAt: null,
        finishedAt: null,
        degradationNotice: null
      }
      store.insertJob(job)
      store.upsertFiles(job.id, [{ relPath: 'clip.bin', sizeBytes: 10 }])
      const engine = new CopyEngine({
        job,
        store,
        logger: new Logger({ dir: '' }),
        settings: { ...DEFAULT_SETTINGS, maxParallelTargets: 4 },
        signal: new AbortController().signal,
        gate: new PauseGate(),
        probeRunner: null
      })
      await engine.run()
      expect(store.listFiles(job.id, 10, 0)[0]?.state).toBe('failed')
    } finally {
      store.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('伴侣 state.json 损坏时留档并继续启动', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sr-companion-'))
    try {
      await writeFile(join(dir, 'state.json'), '{broken')
      const companion = await MobileCompanion.open({
        directory: dir,
        adapter: {} as never
      })
      expect(companion.status().running).toBe(false)
      const names = await readdir(dir)
      expect(names.some((name) => name.startsWith('state.json.corrupt-'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
