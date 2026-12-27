import { storageEvidenceView } from '../state/storage-evidence'
import { StorageSafetyPanel } from '../components/StorageSafetyPanel'
import { HintIcon } from '../components/HintIcon'
import { useStoragePreflight } from '../hooks/useStoragePreflight'
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type { CopyJob, CopyJobFile, FileState, Language, ProjectInfo, TargetProgress } from '@shared/types'
import { FILE_STATES, HASH_ALGORITHM_LABELS, MAX_COPY_NOTES_LENGTH, isJobLive } from '@shared/types'
import { describeLenses } from '@shared/project'
import { humanBytes, humanDuration, humanRate, percent } from '@shared/format'
import { frameUrl } from '@shared/frames'
import { FileStateBadge, JobStateBadge, Note, PathText, Progress } from '../components/ui'
import { SelectBox, type ComboOption } from '../components/ComboBox'
import { useNav } from '../state/NavState'
import { unwrap, useAppState } from '../state/AppState'
import { useI18n } from '../i18n'
import { destinationOutcome, classifyJobIssue } from '@shared/target-verification'

/**
 * 右栏的两个标签。
 *
 * ⚠️ 2026-10-05 之前还有一个 `files` —— 文件明细是这一页**最常看**的东西，
 * 藏在标签里等于每次都要多点一次。现在它常驻中栏，标签只剩"参数"与"日志"。
 */
type Tab = 'info' | 'log'

/** 任务状态 → 左栏圆点的色调。用显式映射，别写三元链（漏一种就静默走 else）。 */
function dotTone(state: string): string {
  if (state === 'running' || state === 'queued') return 'run'
  if (state === 'completed') return 'ok'
  if (state === 'paused' || state === 'completed-with-errors') return 'warn'
  if (state === 'failed') return 'danger'
  return ''
}

/**
 * 把 ISO 时刻格式化成**本机时区**的 HH:MM。
 *
 * 刻意不用 `toISOString()` 取时分秒 —— 那是 UTC，东八区会差 8 小时。
 * 用 `Intl.DateTimeFormat` 让它按本机时区输出，与用户手表上的时间一致。
 */
function formatClockTime(iso: string, language: Language = 'zh-CN'): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date)
}

/** 日志里的本地时刻（含秒），不使用 UTC 的 ISO 切片。 */
function formatLogTime(iso: string, language: Language): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso.slice(11, 19)
  return new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date)
}

/**
 * 写入速度波形图。
 *
 * 纯手绘 SVG 折线，不引任何图表库 —— 运行时零依赖是这个项目的硬约束。
 * 只画相对趋势：纵轴按序列自身的最大值归一化，所以两端的绝对高度没有含义，
 * "有没有掉速"才是要看的。低于 8% 的峰谷不放大，避免噪声糊满整块。
 */
function SpeedSparkline({ values, label }: { values: number[]; label: string }): ReactNode {
  const w = 320
  const h = 44
  const max = Math.max(...values, 1)
  const n = values.length
  const step = n > 1 ? w / (n - 1) : w
  const points = values
    .map((v, i) => {
      const x = i * step
      // 保留 4px 上下内边距，速度快时线不贴边
      const y = h - 4 - (v / max) * (h - 8)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg
      className="spark__svg"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <polyline points={points} fill="none" stroke="var(--accent)" strokeWidth="1.5" />
    </svg>
  )
}

/**
 * 空监控页右侧的待机示意图。
 *
 * 只画"任务开始后这里会亮起什么"：进度条、速度曲线、四个观测位。
 * 不写任何假数字，百分比留成破折号 —— 不是任务读数，也就不冒充读数。
 */
function MonitorStandbyArt(): ReactNode {
  const { t } = useI18n()
  return (
    <div className="monitor-preview" aria-hidden="true">
      <div className="monitor-preview__top">
        <span className="monitor-preview__live">
          <span className="dot" data-tone="run" />
          {t('queue.previewTitle')}
        </span>
        <span className="monitor-preview__code">00:00</span>
      </div>
      <div className="monitor-preview__stage">
        <div>
          <span className="monitor-preview__stageLabel">{t('queue.previewStage')}</span>
          <strong className="monitor-preview__dash">
            —<small>%</small>
          </strong>
        </div>
        <div className="monitor-preview__rings" />
      </div>
      <div className="monitor-preview__track">
        <i />
      </div>
      <svg className="monitor-preview__wave" viewBox="0 0 420 76" preserveAspectRatio="none">
        <path className="monitor-preview__grid" d="M0 19 H420 M0 38 H420 M0 57 H420" />
        <path
          className="monitor-preview__area"
          d="M0 58 C 36 58, 40 30, 74 34 S 118 54, 152 46 S 204 18, 240 30 S 292 52, 330 38 S 380 20, 420 26 L 420 76 L 0 76 Z"
        />
        <path
          className="monitor-preview__line"
          d="M0 58 C 36 58, 40 30, 74 34 S 118 54, 152 46 S 204 18, 240 30 S 292 52, 330 38 S 380 20, 420 26"
        />
      </svg>
      <div className="monitor-preview__chips">
        <span><i>01</i>{t('queue.previewProgress')}</span>
        <span><i>02</i>{t('queue.previewTargets')}</span>
        <span><i>03</i>{t('queue.previewTrend')}</span>
        <span><i>04</i>{t('queue.previewAnalysis')}</span>
      </div>
    </div>
  )
}

/**
 * 文件表的单行。
 *
 * 单独抽出来并套 `memo` 不是为了好看：一张五千条素材的卡上，中间态事件
 * 每 200ms 就会弄脏几行，若整表一起重渲染，光 React 的 reconciliation
 * 就够让进度卡住。memo 之后只有真正变化的那几行会重画。
 *
 * ⚠️ 前提是 `AppState` 里的 `patchFiles` 只为变化的行新建对象 ——
 * 两处必须一起改：这里 memo 了、那边每行都换引用的话等于白搭。
 */
const FileRow = memo(function FileRow({
  file,
  jobId,
  dash,
  onSelect,
  targets
}: {
  file: CopyJobFile
  jobId: string
  dash: string
  onSelect: (path: string) => void
  targets: CopyJob['targets']
}): ReactNode {
  const { t } = useI18n()
  return (
    <tr>
      <td className="w-thumb">
        {file.probe?.firstFrame == null ? (
          <span className="thumb thumb--empty" aria-hidden="true" />
        ) : (
          <img
            className="thumb"
            src={frameUrl(jobId, file.probe.firstFrame)}
            alt=""
            loading="lazy"
            title={file.probe.note ?? undefined}
          />
        )}
      </td>
      <td className="mono">
        <button type="button" className="file-path-button" title={file.relPath} onClick={() => onSelect(file.relPath)}>
          {file.relPath}
        </button>
      </td>
      <td className="num">{humanBytes(file.sizeBytes)}</td>
      <td>
        {file.probe?.format == null ? null : <span className="badge">{file.probe.format}</span>}
      </td>
      <td>
        <FileStateBadge state={file.state} />
      </td>
      <td className="mono faint" title={file.sourceHash ?? undefined}>{file.sourceHash ?? dash}</td>
      <td>
        {file.probe?.proxy == null ? (
          dash
        ) : (
          <>
            <span
              className={`badge ${file.probe.proxy.ok ? 'ok' : file.probe.proxy.status === 'skipped' || file.probe.proxy.status === 'pending' ? '' : file.probe.proxy.status === 'running' ? 'accent' : 'danger'}`}
              title={file.probe.proxy.reason ?? undefined}
            >
              {file.probe.proxy.status === 'skipped'
                ? t('filestate.skipped')
                : file.probe.proxy.status === 'pending'
                  ? t('filestate.pending')
                  : file.probe.proxy.status === 'running'
                    ? t('queue.phase.proxying')
                    : t(file.probe.proxy.ok ? 'workbench.proxySuccess' : 'workbench.proxyFailure')}
            </span>
            {file.probe.proxy.targets?.map((target) => (
              <div key={target.targetId} className="hint" title={target.error ?? undefined}>
                {targets.find((item) => item.id === target.targetId)?.label ??
                  target.targetId.slice(0, 8)}{' '}
                · {t(`filestate.${target.state === 'running' ? 'copying' : target.state}`)}
              </div>
            ))}
          </>
        )}
      </td>
    </tr>
  )
})

/**
 * 监控 —— 原「任务队列」。
 *
 * 2026-10-05 第五次改（方案 E）**重排为三栏**。此前是"任务表 → 详情 → 文件表"
 * 三块同权重的卡片往下堆，被 boss 评为"特别丑"。病根有两条：
 *
 *   ① **三种不同的信息被排成了同一种东西。** "有哪些任务"是导航、
 *      "这一个在干什么"是内容、"它的参数是什么"是参考 —— 它们不该长得一样。
 *      三栏之后，左窄中宽右窄，权重自己就分出来了。
 *   ② **一半的格子是空值。** 原来的 Meter 固定摆七个数字，
 *      任务没在跑时"速度 0 B/s""预计剩余 —"照样占位置。现在**有值才渲染**：
 *      速度、预计剩余、失败数都是条件项，没有就整格不出现。
 *
 * 配色沿用近黑底（见 tokens.css 的默认皮肤）：面板比底亮一档、
 * 蓝色是唯一强调色、分区靠细线不靠卡片。
 */
export function QueueView(): ReactNode {
  const { t, language } = useI18n()
  /*
   * 跳转此前是 App 传下来的 `onCreate` / `onReports` 回调，
   * 2026-10-05 改成从导航上下文取（见 state/NavState.tsx）。
   * `focusJobId` 是"从别处跳过来并选中某个任务"的落点。
   */
  const { navigate, focusJobId, clearFocus } = useNav()
  const {
    jobs,
    parents,
    progress,
    files,
    logs,
    recovered,
    refreshJobs,
    refreshParents,
    refreshReports,
    loadFiles,
    seedProgress,
    pushToast
  } = useAppState()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('info')
  const [queueExpanded, setQueueExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [filePage, setFilePage] = useState(0)
  const [fileSearch, setFileSearch] = useState('')
  const [fileState, setFileState] = useState<FileState | ''>('')
  const [fileCount, setFileCount] = useState(0)
  const [focusedPath, setFocusedPath] = useState<string | null>(null)
  const selectFile = useCallback((path: string) => {
    setFocusedPath(path)
    setTab('info')
  }, [])
  const filters = useMemo(
    () => ({ search: fileSearch.trim() || undefined, state: fileState || undefined }),
    [fileSearch, fileState]
  )
  useEffect(() => {
    setFilePage(0)
    setFocusedPath(null)
    setFileCount(0)
  }, [selectedId, fileSearch, fileState])

  /*
   * 别处跳过来并要求"选中这个任务"（工作台点一条最近任务、
   * 或者点一条待处理）。消费掉就清空 —— 否则用户手动切到别的任务后，
   * 这个 id 还在，下一次任何重渲染都会把它抢回来。
   */
  useEffect(() => {
    if (focusJobId === null) return
    setSelectedId(focusJobId)
    clearFocus()
  }, [focusJobId, clearFocus])

  useEffect(() => {
    if (selectedId === null && jobs.length > 0 && focusJobId === null) {
      setSelectedId(jobs[0]?.id ?? null)
    }
  }, [focusJobId, jobs, selectedId])

  const selected = useMemo(
    () => jobs.find((job) => job.id === selectedId) ?? null,
    [jobs, selectedId]
  )
  const storage = useStoragePreflight(selected === null ? null : { sourcePath: selected.sourcePath, targets: selected.targets.map(({ path }) => ({ path })), mode: selected.mode, proxyEnabled: selected.proxyEnabled })
  const [metadataExpanded, setMetadataExpanded] = useState(false)
  useEffect(() => {
    if (metadataExpanded) document.getElementById('monitor-metadata')?.scrollIntoView({ block: 'nearest' })
  }, [metadataExpanded])
  const selectedJobId = selected?.id ?? null
  const selectedState = selected?.state

  const parentOptions = useMemo<ComboOption<string>[]>(
    () => [
      { value: '', label: t('parent.ungrouped') },
      ...parents.map((project) => ({ value: project.id, label: project.name }))
    ],
    [parents, t]
  )

  /**
   * 选中任务后拉一次文件清单与已落库的进度（事件只推送增量）。
   *
   * ⚠️ 依赖里放的是 **id** 而不是 `selected` 对象。
   * 进度事件会把 `jobs` 换成新数组，`selected` 每次都是新对象引用 ——
   * 用对象当依赖，等于拷贝期间每收到一次进度就重新拉一遍上千行文件清单，
   * 一秒好几次。这是实打实的性能问题，不只是理论上的。
   */
  useEffect(() => {
    if (selectedJobId === null) return
    void refreshReports(selectedJobId)
    // 已完成（或重启后重新打开）的任务不会再收到进度事件，
    // 必须主动读一次，否则各目标统计会显示成 0 和「进行中」
    void seedProgress(selectedJobId)
  }, [refreshReports, seedProgress, selectedJobId])

  useEffect(() => {
    if (selectedJobId === null) return
    let cancelled = false
    const refresh = async (): Promise<void> => {
      await loadFiles(selectedJobId, 100, filePage * 100, filters)
      try {
        const count = await unwrap(window.securereel.jobs.fileCount(selectedJobId, filters))
        if (!cancelled) {
          setFileCount(count)
          if (filePage > 0 && filePage * 100 >= count)
            setFilePage(Math.max(0, Math.ceil(count / 100) - 1))
        }
      } catch (error) {
        if (!cancelled) pushToast('error', error instanceof Error ? error.message : String(error))
      }
    }
    const timer = window.setTimeout(() => void refresh(), 200)
    const poll =
      selectedState !== undefined && isJobLive(selectedState)
        ? window.setInterval(() => void refresh(), 2000)
        : undefined
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (poll !== undefined) window.clearInterval(poll)
    }
  }, [filePage, filters, loadFiles, pushToast, selectedJobId, selectedState])

  /* ---------------- 拷贝信息（卡号 / 本次备注 / 归属） ---------------- */

  const [infoState, setInfoState] = useState<{ jobId: string; info: ProjectInfo } | null>(null)
  const info = infoState !== null && infoState.jobId === selectedJobId ? infoState.info : null
  const [infoToken, setInfoToken] = useState(0)
  /** 每个任务各自的防抖定时器：切换任务时不能把上一个任务待保存的编辑清掉。 */
  const infoTimers = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    if (selectedJobId === null) {
      setInfoState(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const loaded = await unwrap(window.securereel.project.get(selectedJobId))
        if (!cancelled) setInfoState({ jobId: selectedJobId, info: loaded })
      } catch {
        if (!cancelled) setInfoState(null)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selectedJobId, infoToken])

  const saveInfo = useCallback(
    (patch: Partial<ProjectInfo>) => {
      if (info === null || selectedJobId === null) return
      const jobId = selectedJobId
      // 先本地生效，700ms 后再落库
      const next = { ...info, ...patch }
      setInfoState({ jobId, info: next })
      const pending = infoTimers.current.get(jobId)
      if (pending !== undefined) window.clearTimeout(pending)
      const timer = window.setTimeout(() => {
        infoTimers.current.delete(jobId)
        void (async () => {
          try {
            await unwrap(window.securereel.project.save(jobId, next))
          } catch (error) {
            pushToast('error', error instanceof Error ? error.message : String(error))
          }
        })()
      }, 700)
      infoTimers.current.set(jobId, timer)
    },
    [info, pushToast, selectedJobId]
  )

  const changeParent = useCallback(
    async (value: string) => {
      if (selectedJobId === null) return
      try {
        await unwrap(window.securereel.jobs.setParent(selectedJobId, value === '' ? null : value))
        await Promise.all([refreshJobs(), refreshParents()])
        // 母项目名快照变了，重新读一次
        setInfoToken((current) => current + 1)
      } catch (error) {
        pushToast('error', error instanceof Error ? error.message : String(error))
      }
    },
    [pushToast, refreshJobs, refreshParents, selectedJobId]
  )

  /**
   * 把任务按母项目分组。
   *
   * 母项目已被删除、但任务还挂着旧 id 的（理论上不该出现）也归到「未分组」，
   * 免得出现一个没有名字的组。
   */
  const groups = useMemo(() => {
    const known = new Set(parents.map((project) => project.id))
    const buckets = new Map<string, CopyJob[]>()
    for (const job of jobs) {
      const key =
        job.parentProjectId !== null && known.has(job.parentProjectId) ? job.parentProjectId : ''
      const list = buckets.get(key)
      if (list === undefined) buckets.set(key, [job])
      else list.push(job)
    }
    const ordered = parents
      .map((project) => ({
        key: project.id,
        label: project.name,
        list: buckets.get(project.id) ?? []
      }))
      .filter((group) => group.list.length > 0)
    const ungrouped = buckets.get('')
    if (ungrouped !== undefined) {
      ordered.push({ key: '', label: t('parent.ungrouped'), list: ungrouped })
    }
    return ordered
  }, [jobs, parents, t])

  // 只有一个「未分组」时不显示组标题 —— 那是纯噪音
  const showGroupHeaders = groups.length > 1 || (groups[0]?.key ?? '') !== ''

  const jobProgress = selected === null ? undefined : progress[selected.id]
  const issueKind = classifyJobIssue(
    selected?.state ?? null,
    selected?.filesFailed ?? 0,
    jobProgress?.proxy?.failed ?? null
  )

  /**
   * 目标状态徽标。
   *
   * 用显式映射而不是三元表达式链：之前正是"没覆盖到 completed 就掉进 else"，
   * 导致已完成的任务里每个目标都显示「进行中」，和任务状态自相矛盾。
   */
  const targetTone: Record<TargetProgress['state'], string> = {
    pending: '',
    running: 'accent',
    completed: 'ok',
    failed: 'danger',
    disabled: ''
  }
  const targetText: Record<TargetProgress['state'], string> = {
    pending: t('state.queued'),
    running: t('state.running'),
    completed: t('state.completed'),
    failed: t('state.failed'),
    disabled: t('filestate.skipped')
  }

  const jobFiles = useMemo<CopyJobFile[]>(
    () => (selected === null ? [] : (files[selected.id] ?? [])),
    [files, selected]
  )
  const jobLogs = useMemo(
    () => (selected === null ? [] : (logs[selected.id] ?? [])),
    [logs, selected]
  )
  /**
   * 当前会话的设备检查入口与任务快照不叠成两块同名面板：
   * 真正需要现场重查的状态（草稿 / 暂停 / 失败 / 有失败项 / 代理需重试）
   * 才显示现场面板；已完成且无待重试项的任务显示创建时保存的历史证据，
   * 不再用一句「尚未完成本次设备检查」吓人。
   */
  const needsLiveStorageReview =
    selected !== null &&
    (selected.state === 'draft' ||
      selected.state === 'paused' ||
      selected.state === 'failed' ||
      selected.state === 'completed-with-errors' ||
      (selected.state === 'completed' && (jobProgress?.proxy?.failed ?? 0) > 0))
  const liveStorageReview =
    needsLiveStorageReview && storageEvidenceView(storage.result, false, selected.state).reviewAvailable

  const act = useCallback(
    async (action: 'start' | 'pause' | 'resume' | 'cancel') => {
      if (selected === null) return
      setBusy(true)
      try {
        if (action === 'start' || action === 'resume') {
          if (!storage.ready) {
            if (storage.result === null) await storage.check()
            pushToast('warn', t('safety.needAck'))
            return
          }
          await unwrap(window.securereel.jobs[action](selected.id, storage.confirmation))
        } else {
          await unwrap(window.securereel.jobs[action](selected.id))
        }
        await refreshJobs()
      } catch (error) {
        if (action === 'start' || action === 'resume') storage.invalidate()
        pushToast('error', error instanceof Error ? error.message : String(error))
      } finally {
        setBusy(false)
      }
    },
    [pushToast, refreshJobs, selected, storage, t]
  )

  const remove = useCallback(async () => {
    if (selected === null) return
    if (!window.confirm(t('queue.confirmDelete'))) return
    setBusy(true)
    try {
      await unwrap(window.securereel.jobs.remove(selected.id))
      setSelectedId(null)
      await refreshJobs()
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [pushToast, refreshJobs, selected, t])

  const generateReport = useCallback(async () => {
    if (selected === null) return
    // 运行中不许生成报告：会让引擎重做已经处理过的文件（详见
    // JobManager.generateReports 的说明）。按钮也会禁用，这里再挡一道。
    if (isJobLive(selected.state)) {
      pushToast('warn', t('reports.runningBlocked'))
      return
    }
    setBusy(true)
    try {
      await unwrap(window.securereel.reports.regenerate(selected.id))
      await refreshReports(selected.id)
      pushToast('success', t('reports.generated'))
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [pushToast, refreshReports, selected, t])

  const resumeAll = useCallback(async () => {
    // Each recovered job needs its own saved paths, evidence and acknowledgement.
    // Open the first one rather than bypassing the device review with a bulk start.
    if (recovered[0]) setSelectedId(recovered[0].id)
    pushToast('info', t('safety.needAck'))
  }, [recovered, pushToast, t])

  /**
   * 重试失败项：只把 failed 的文件放回待处理，已校验通过的目标不重拷。
   *
   * 与「开始」的分工：开始只跑 pending；任务以 completed-with-errors 结束时
   * 失败文件刻意留在失败态，必须走这个入口才能重新处理。
   */
  const retryFailed = useCallback(async () => {
    if (selected === null) return
    setBusy(true)
    try {
      if (!storage.ready) {
        if (storage.result === null) await storage.check()
        pushToast('warn', t('safety.needAck'))
        return
      }
      await unwrap(window.securereel.jobs.retryFailed(selected.id, storage.confirmation))
      await refreshJobs()
      await loadFiles(selected.id)
    } catch (error) {
      storage.invalidate()
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [loadFiles, pushToast, refreshJobs, selected, storage, t])

  const retryProxies = useCallback(async () => {
    if (selected === null || isJobLive(selected.state)) return
    setBusy(true)
    try {
      if (!storage.ready) {
        if (storage.result === null) await storage.check()
        pushToast('warn', t('safety.needAck'))
        return
      }
      await unwrap(window.securereel.jobs.retryProxies(selected.id, storage.confirmation))
      await refreshJobs()
      await loadFiles(selected.id)
    } catch (error) {
      storage.invalidate()
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [loadFiles, pushToast, refreshJobs, selected, storage, t])

  return (
    <div className="page page--monitor">
      <div className={jobs.length === 0 ? "monitor monitor--no-jobs" : "monitor"}>
        {/* ==================== 左：有哪些任务 ==================== */}
        <aside className={queueExpanded ? 'monitor__list monitor__list--expanded' : 'monitor__list'}>
          <div className="pane-h">
            {t('queue.title')}
            <span className="pane-h__n">{jobs.length}</span>
            {jobs.length > 0 && (
              <button type="button" className="monitor__queue-toggle"
                aria-expanded={queueExpanded}
                onClick={() => setQueueExpanded((value) => !value)}>
                {queueExpanded ? t('p1.hideQueue') : t('p1.showQueue')}
              </button>
            )}
          </div>
          <div className="monitor__scroll">
            {recovered.length > 0 && (
              <div className="recov">
                <div className="recov__h">
                  <span>{t('queue.recovered')}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void resumeAll()}
                  >
                    {t('safety.reviewRecovered')}
                  </button>
                </div>
                {recovered.map((job) => (
                  <button
                    key={job.id}
                    type="button"
                    className="qrow"
                    onClick={() => setSelectedId(job.id)}
                  >
                    <span className="dot" data-tone="warn" aria-hidden="true" />
                    <span className="qrow__id">
                      <span className="qrow__name">{job.name}</span>
                      <span className="qrow__sub">
                        {job.filesDone} / {job.totalFiles}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}

            {jobs.length === 0 ? (
              <div className="monitor__list-empty">
                <p className="faint">{t('queue.empty')}</p>
              </div>
            ) : (
              groups.map((group) => (
                <Fragment key={group.key === '' ? '__ungrouped__' : group.key}>
                  {showGroupHeaders && (
                    <div className="qgroup">
                      {group.label}
                      <span className="faint">
                        {' · '}
                        {group.list.length} {t('parent.jobsSuffix')}
                      </span>
                    </div>
                  )}
                  {group.list.map((job) => (
                    <button
                      key={job.id}
                      type="button"
                      className="qrow"
                      aria-current={job.id === selectedId ? 'true' : undefined}
                      onClick={() => { setSelectedId(job.id); setQueueExpanded(false) }}
                    >
                      <span className="dot" data-tone={dotTone(job.state)} aria-hidden="true" />
                      <span className="qrow__id">
                        <span className="qrow__name">
                          {job.name}
                          {job.mode === 'verify' && (
                            <span className="qrow__flag">{t('queue.mode.verify')}</span>
                          )}
                        </span>
                        <span className="qrow__sub">
                          {job.filesDone} / {job.totalFiles} · {humanBytes(job.bytesDone)}
                        </span>
                      </span>
                      <span className="qrow__rt">
                        {job.filesFailed > 0 ? (
                          <span className="badge danger">
                            {t('queue.failedCount')} {job.filesFailed}
                          </span>
                        ) : (
                          <JobStateBadge state={job.state} />
                        )}
                      </span>
                    </button>
                  ))}
                </Fragment>
              ))
            )}
          </div>
        </aside>

        {/* ==================== 中：这一个在干什么 ==================== */}
        <section className="monitor__main" data-state={selected?.state}>
          {selected === null ? (
            jobs.length === 0 ? (
              <div className="monitor__empty monitor__empty--standby">
                <div className="monitor-standby__copy">
                  <span className="monitor-standby__eyebrow">
                    <span className="copy-step">01</span>
                    {t('queue.title')}
                  </span>
                  <h2>{t('queue.emptyTitle')}</h2>
                  <p>{t('queue.emptyHint')}</p>
                  <p className="monitor-standby__hint">{t('queue.previewHint')}</p>
                  <div className="monitor-standby__actions">
                    <button type="button" className="btn btn-primary btn--xl" onClick={() => navigate('copy')}>
                      {t('ops.newJob')}
                      <span className="hero__arrow" aria-hidden="true">→</span>
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={() => navigate('reports')}>
                      {t('nav.reports')}
                    </button>
                  </div>
                </div>
                <div className="monitor-standby__art">
                  <MonitorStandbyArt />
                </div>
              </div>
            ) : (
              <div className="monitor__empty">
                <span className="ops__eyebrow">{t('p0.monitorEmptyEyebrow')}</span>
                <h2>{t('p0.monitorEmptyTitle')}</h2>
                <p>{t('p0.monitorEmptyHint')}</p>
                <button type="button" className="btn btn-primary" onClick={() => navigate('copy')}>{t('ops.newJob')}</button>
              </div>
            )
          ) : (
            <>
              <header className="mhead">
                <div className="mhead__id">
                  <h2>{selected.name}</h2>
                  <div className="mhead__tags">
                    <span className="tag">{HASH_ALGORITHM_LABELS[selected.hashAlgorithm]}</span>
                    <span className="tag">
                      {selected.mode === 'verify'
                        ? t('queue.mode.verify')
                        : selected.manifestFormat}
                    </span>
                    <JobStateBadge state={selected.state} />
                  </div>
                </div>
                <div className="mhead__acts">
                  <button type="button" className="btn btn-sm monitor__metadata-toggle" aria-controls="monitor-metadata" aria-expanded={metadataExpanded} onClick={() => setMetadataExpanded(!metadataExpanded)}>{t('p1.metadataToggle')}</button>
                  {(selected.state === 'draft' ||
                    selected.state === 'failed') &&
                    selected.filesFailed === 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={busy}
                        onClick={() => void act('start')}
                      >
                        {t('queue.start')}
                      </button>
                    )}
                  {!isJobLive(selected.state) &&
                    selected.state !== 'cancelled' &&
                    selected.filesFailed > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      title={t('queue.retryFailedHint')}
                      onClick={() => void retryFailed()}
                    >
                      {t('queue.retryFailed')}
                    </button>
                  )}
                  {(selected.state === 'running' || selected.state === 'queued') && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busy}
                      onClick={() => void act('pause')}
                    >
                      {t('queue.pause')}
                    </button>
                  )}
                  {selected.state === 'paused' && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={busy}
                      onClick={() => void act('resume')}
                    >
                      {t('queue.resume')}
                    </button>
                  )}
                  {isJobLive(selected.state) && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={busy}
                      onClick={() => void act('cancel')}
                    >
                      {t('queue.cancel')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy || isJobLive(selected.state)}
                    title={isJobLive(selected.state) ? t('reports.runningBlocked') : undefined}
                    onClick={() => void generateReport()}
                  >
                    {t('queue.regenReport')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => navigate('reports')}
                  >
                    {t('nav.reports')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost btn-danger"
                    disabled={busy}
                    onClick={() => void remove()}
                  >
                    {t('queue.delete')}
                  </button>
                </div>
              </header>

                    {liveStorageReview &&
                      <StorageSafetyPanel result={storage.result} checking={storage.checking} error={storage.error}
                        onCheck={() => void storage.check()} acknowledged={storage.acknowledged} onAcknowledge={storage.acknowledge} disabled={busy} />}

              {issueKind !== null && (
                <div className="monitor-issue" role="alert" data-issue={issueKind}>
                  <span className="dot" data-tone="danger" aria-hidden="true" />
                  <div>
                    <strong>{issueKind === 'media'
                      ? t('p0.mediaIssueTitle')
                      : issueKind === 'proxy'
                        ? t('p0.proxyIssueTitle')
                        : t('p0.otherIssueTitle')}</strong>
                    <p>{issueKind === 'media'
                      ? t('p0.mediaIssueDetail', { count: selected.filesFailed })
                      : issueKind === 'proxy'
                        ? t('p0.proxyIssueDetail', { count: jobProgress?.proxy?.failed ?? 0 })
                        : t('p0.otherIssueDetail')}</p>
                  </div>
                  <button type="button" className="btn btn-sm"
                    disabled={busy && issueKind === 'proxy'}
                    onClick={() => {
                      if (issueKind === 'media') {
                        setFileState('failed')
                        setFilePage(0)
                      } else if (issueKind === 'proxy') {
                        void retryProxies()
                      } else {
                        setTab('log')
                      }
                    }}>
                    {issueKind === 'media' ? t('p0.filterFailures')
                      : issueKind === 'proxy' ? t('p0.retryProxyFailures')
                        : t('p0.inspectLog')}
                  </button>
                </div>
              )}

              {(() => {
                const done = jobProgress?.filesDone ?? selected.filesDone
                const failed = jobProgress?.filesFailed ?? selected.filesFailed
                const bytesDone = jobProgress?.bytesDone ?? selected.bytesDone
                const total = jobProgress?.totalBytes ?? selected.totalBytes
                /*
                 * 进度条的口径由主进程给（含"每个目标盘重读一遍"的校验工作量），
                 * 界面不再自己按字节拼 —— 自己拼的那一份漏掉校验阶段，
                 * 收尾时会停在接近 100% 一动不动，看起来像卡死。
                 * 没有实时进度时（任务没在跑）退回按字节算，给一个静态值。
                 */
                const pct = jobProgress?.overallPercent ?? percent(bytesDone, total)
                const phase = jobProgress?.phase ?? 'done'
                const active =
                  selected.state === 'running' ||
                  selected.state === 'queued' ||
                  phase === 'reporting'
                // 进度条的扫光只给真正在动的任务：排队中也发光会假装它在写盘
                const moving = selected.state === 'running' || phase === 'reporting'
                // 任务不跑的时候 activeFiles 是陈旧数据，别显示
                const activeFiles = active ? (jobProgress?.activeFiles ?? []) : []
                // 已用时按任务真实的 startedAt 算，而不是从界面挂载算起 ——
                // 切走再切回来，这个数字不能归零
                const elapsedSeconds =
                  selected.startedAt === null
                    ? null
                    : Math.max(
                        0,
                        ((selected.finishedAt === null
                          ? Date.now()
                          : Date.parse(selected.finishedAt)) -
                          Date.parse(selected.startedAt)) /
                          1000
                      )
                const speed = jobProgress?.bytesPerSecond ?? 0
                const avgSpeed = jobProgress?.averageBytesPerSecond ?? 0
                const eta = jobProgress?.etaSeconds ?? null
                const etaFinishAt = jobProgress?.etaFinishAt ?? null
                const speedHistory = jobProgress?.speedHistory ?? []

                return (
                  <>
                    {/*
                     * 进度块。
                     *
                     * ⚠️ 统计列是**条件渲染**的 —— 没在跑就没有速度、没有预计剩余，
                     * 那就整格不出现。旧版固定摆七格，任务跑完后
                     * "0 B/s""—""84 小时 19 分"占了一整行，是这一页看起来
                     * 又空又乱的主要来源。
                     */}
                    <div className="pipeline" aria-label={t('workbench.pipeline')}>
                      {(['copying', 'verifying', 'analyzing', 'proxying', 'reporting', 'finalizing'] as const)
                        .filter((stage) =>
                          (stage !== 'copying' || selected.mode !== 'verify') &&
                          (stage !== 'analyzing' || phase === 'analyzing' || (jobProgress?.analyzeTotal ?? 0) > 0 || selected.proxyEnabled) &&
                          (stage !== 'proxying' || phase === 'proxying' || selected.proxyEnabled || (jobProgress?.proxy?.total ?? 0) > 0))
                        .map((stage) => (
                        <div
                          key={stage}
                          className="pipeline__stage"
                          data-active={phase === stage || undefined}
                        >
                          <span>{t(`p0.stage.${stage}`)}</span>
                          {stage === 'proxying' && jobProgress?.proxy !== undefined && (
                            <strong>
                              {jobProgress.proxy.done} / {jobProgress.proxy.total}
                            </strong>
                          )}
                        </div>
                      ))}
                    </div>
                    {jobProgress?.proxy !== undefined && jobProgress.proxy.total > 0 && (
                      <div className="proxy-progress">
                        <span>
                          {t('workbench.proxyStage')} · {jobProgress.proxy.done} /{' '}
                          {jobProgress.proxy.total}
                        </span>
                        {jobProgress.proxy.failed > 0 && (
                          <span className="danger">
                            {t('workbench.proxyFailure')} {jobProgress.proxy.failed}
                          </span>
                        )}
                        {jobProgress.proxy.active !== null && (
                          <span className="mono faint">{jobProgress.proxy.active}</span>
                        )}
                        {jobProgress.proxy.failed > 0 &&
                          !isJobLive(selected.state) &&
                          selected.state !== 'cancelled' && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void retryProxies()}
                          >
                            {t('workbench.retryProxies')}
                          </button>
                        )}
                      </div>
                    )}
                    <div className={'progwrap' + (!active && issueKind !== null ? ' progwrap--needs-review' : '')}>
                      <div className="progtop">
                        <div>
                          <div className="lb">
                            {active ? t(`queue.phase.${phase}` as never) : t('p0.processingPercent')}
                          </div>
                          <div className="bigrow">
                            <span className="big">{pct.toFixed(1)}</span>
                            <span className="unit">%</span>
                          </div>
                        </div>
                        <div className="statline">
                          <div className="st">
                            <div className="st__k">{t('queue.done')}</div>
                            <div className="st__v">
                              {done} / {selected.totalFiles}
                            </div>
                          </div>
                          {failed > 0 && (
                            <div className="st">
                              <div className="st__k">{t('queue.failedCount')}</div>
                              <div className="st__v danger">{failed}</div>
                            </div>
                          )}
                          <div className="st">
                            <div className="st__k">{t('common.bytes')}</div>
                            <div className="st__v">{humanBytes(bytesDone)}</div>
                          </div>
                          {active && speed > 0 && (
                            <div className="st">
                              <div className="st__k">{t('queue.speed')}</div>
                              <div className="st__v">{humanRate(speed)}</div>
                            </div>
                          )}
                          {active && avgSpeed > 0 && (
                            <div className="st">
                              <div className="st__k">{t('queue.avgSpeed')}</div>
                              <div className="st__v">{humanRate(avgSpeed)}</div>
                            </div>
                          )}
                          {elapsedSeconds !== null && (
                            <div className="st">
                              <div className="st__k" title={t('p0.elapsedWallHint')}>{t('queue.elapsed')}</div>
                              <div className="st__v">{humanDuration(elapsedSeconds, language)}</div>
                            </div>
                          )}
                          {active && eta !== null && (
                            <div className="st">
                              <div className="st__k">{t('queue.eta')}</div>
                              <div className="st__v">{humanDuration(eta, language)}</div>
                            </div>
                          )}
                          {active && etaFinishAt !== null && (
                            <div className="st">
                              <div className="st__k">{t('queue.etaFinishAt')}</div>
                              <div className="st__v">{formatClockTime(etaFinishAt, language)}</div>
                            </div>
                          )}
                        </div>
                      </div>
                      <Progress
                        value={pct}
                        active={moving}
                        tone={failed > 0 || selected.state === 'completed-with-errors' ? 'warn' : undefined}
                      />
                    </div>

                    {/* 各目标：行式 + 细进度条，不用表格。
                        表格在这里是"用四列去装两列的信息" —— 目标数最多 8 个，
                        但每行只有"写了多少 / 多快 / 什么状态"三件事。 */}
                    <p className="hint">{t('safety.allTargetsCount')}</p>
                    {!needsLiveStorageReview && <StorageSafetyPanel result={selected.backupSafety} historical />}
                    <div className="sec-h">
                      {t('queue.targets')} · {selected.targets.length}
                    </div>
                    {selected.targets.map((target) => {
                      const live = jobProgress?.targets.find((item) => item.targetId === target.id)
                      const state = live?.state
                      const outcome = destinationOutcome(selected.totalFiles, live)
                      const hasFailure = outcome === 'failed'
                      const verified = outcome === 'verified'
                      return (
                        <div className="tgt" key={target.id}>
                          <div className="tgt__id">
                            <div className="tgt__name">{target.label}</div>
                            <div className="tgt__path mono"><PathText path={target.path} /></div>
                          </div>
                          <div className="tgt__bar">
{selected.mode === 'verify' ? (
                              <span className="tgt__await">{t('p0.readOnlyVerification')}</span>
                            ) : live !== undefined ? (
                              <Progress
                                value={percent(live.bytesCopied, total)}
                                active={moving}
                                tone={hasFailure ? 'danger' : undefined}
                              />
                            ) : (
                              <span className="tgt__await">{t('p0.resultUnavailable')}</span>
                            )}
                          </div>
                          <div className="tgt__v">
                            {live === undefined ? '—' : live.filesDone + ' / ' + selected.totalFiles}
                          </div>
                          <div className="tgt__v">{selected.mode === 'verify' ? t('p0.noWrites') : live === undefined ? '—' : humanBytes(live.bytesCopied)}</div>
                          <span className={'badge ' + (hasFailure ? 'danger' : verified ? 'ok' : state === undefined ? '' : state === 'completed' ? '' : targetTone[state])}>
                            {hasFailure
                              ? (live?.filesFailed ?? 0) > 0 ? t('p0.targetHasFailures', { count: live?.filesFailed ?? 0 }) : t('p0.targetFailed')
                              : verified
                                ? t('p0.targetVerified')
                                : state === 'completed'
                                  ? t('p0.resultUnavailable')
                                  : state === undefined
                                    ? t('p0.resultUnavailable')
                                    : targetText[state]}
                          </span>
                          {live?.error != null && (
                            <div className="tgt__err danger">{live.error}</div>
                          )}
                        </div>
                      )
                    })}


                    {/* 写入速度波形图。
                        单个速度数字看不出"盘是稳定跑还是越跑越慢"，
                        趋势图能一眼看出 I/O 是否健康 —— 对现场判断盘况很有用。 */}
                    {active && speedHistory.length > 2 && (
                      <div className="spark">
                        <div className="sec-h">{t('queue.speedTrend')}</div>
                        <SpeedSparkline values={speedHistory} label={t('queue.speedTrend')} />
                      </div>
                    )}

                    {/* 正在处理中的文件。
                        整条进度只回答"还剩多久"，回答不了"现在到底在动没有" ——
                        大文件拷贝期间字节数会长时间不动，没有这一块用户会以为卡死了。 */}
                    {activeFiles.length > 0 && (
                      <div className="active-files">
                        <div className="sec-h">{t('queue.activeFiles')}</div>
                        <ul>
                          {activeFiles.map((item) => (
                            <li key={item.relPath}>
                              <span className="mono" title={item.relPath}>
                                {item.relPath}
                              </span>
                              <span className="num faint">
                                {humanBytes(item.bytesRead)} / {humanBytes(item.sizeBytes)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* 素材分析是拷贝之后一段不短的工作，单独给一条进度，
                        否则进度条停在 100% 不动会让人以为程序卡死了 */}
                    {(jobProgress?.analyzeTotal ?? 0) > 0 && (
                      <div className="progwrap progwrap--sub">
                        <div className="progtop">
                          <div className="lb">
                            {t('queue.analyze')} — {jobProgress?.analyzeDone ?? 0} /{' '}
                            {jobProgress?.analyzeTotal ?? 0}
                          </div>
                        </div>
                        <Progress
                          active={moving}
                          value={percent(
                            jobProgress?.analyzeDone ?? 0,
                            jobProgress?.analyzeTotal ?? 1
                          )}
                        />
                      </div>
                    )}

                    {selected.degradationNotice !== null && (
                      <Note tone="warn">{selected.degradationNotice}</Note>
                    )}

                    <div className="sec-h">
                      {t('queue.filesTab')} · {fileCount}
                    </div>
                    <div className="file-toolbar">
                      <input
                        className="input"
                        type="search"
                        value={fileSearch}
                        placeholder={t('workbench.searchFiles')}
                        aria-label={t('workbench.searchFiles')}
                        onChange={(event) => setFileSearch(event.target.value)}
                      />
                      <SelectBox<FileState | ''>
                        value={fileState}
                        ariaLabel={t('common.status')}
                        options={[
                          { value: '', label: t('workbench.allStates') },
                          ...FILE_STATES.map((state) => ({
                            value: state,
                            label: t(`filestate.${state}`)
                          }))
                        ]}
                        onChange={setFileState}
                      />
                      <span className="faint">
                        {fileCount} {t('common.files')}
                      </span>
                    </div>
                    {jobFiles.length === 0 ? (
                      <div className="faint">{t('queue.noFiles')}</div>
                    ) : (
                      <div className="table-wrap">
                        <table className="data">
                          <thead>
                            <tr>
                              <th className="w-thumb" />
                              <th>{t('common.path')}</th>
                              <th className="num">{t('common.bytes')}</th>
                              <th>{t('queue.format')}</th>
                              <th>{t('common.status')}</th>
                              <th>{t('copy.hashAlgorithm')}</th>
                              <th>{t('workbench.proxyStage')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {jobFiles.map((file) => (
                              <FileRow
                                key={file.id}
                                file={file}
                                jobId={selected.id}
                                dash={t('common.dash')}
                                targets={selected.targets}
                                onSelect={selectFile}
                              />
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <div className="file-pagination">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={filePage === 0}
                        onClick={() => setFilePage((page) => page - 1)}
                      >
                        {t('workbench.previous')}
                      </button>
                      <span aria-live="polite">
                        {fileCount === 0 ? 0 : filePage * 100 + 1}–
                        {Math.min((filePage + 1) * 100, fileCount)} / {fileCount}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={(filePage + 1) * 100 >= fileCount}
                        onClick={() => setFilePage((page) => page + 1)}
                      >
                        {t('workbench.next')}
                      </button>
                    </div>
                  </>
                )
              })()}
            </>
          )}
        </section>

        {/* ==================== 右：它的参数是什么 ==================== */}
        <aside tabIndex={-1} id="monitor-metadata" className={metadataExpanded ? "monitor__meta monitor__meta--expanded" : "monitor__meta"}>
          <div className="pane-h">
            <button type="button" className="btn btn-sm monitor__metadata-toggle" onClick={() => setMetadataExpanded(false)}>{t('common.close')}</button>
            <span className="segmented seg-tight">
              <button
                type="button"
                data-action="tab-info"
                aria-pressed={tab === 'info'}
                onClick={() => setTab('info')}
              >
                {t('queue.infoTab')}
              </button>
              <button
                type="button"
                data-action="tab-log"
                aria-pressed={tab === 'log'}
                onClick={() => setTab('log')}
              >
                {t('queue.logTab')}
              </button>
            </span>
          </div>
          <div className="monitor__scroll">
            {selected === null ? (
              <div className="faint">{t('queue.pickOne')}</div>
            ) : tab === 'info' ? (
              <div className="info-pane">
                {jobFiles.find((file) => file.relPath === focusedPath) !== undefined &&
                  (() => {
                    const file = jobFiles.find((item) => item.relPath === focusedPath)!
                    return (
                      <section className="material-detail">
                        <div className="sec-h">{t('workbench.materialDetails')}</div>
                        <div className="mono">{file.relPath}</div>
                        <div>
                          <FileStateBadge state={file.state} /> · {humanBytes(file.sizeBytes)}
                        </div>

                        {file.sourceHash !== null && (
                          <div className="material-detail__hash">
                            <div className="field-label">{t('p0.sourceHash')}</div>
                            <code className="mono" title={file.sourceHash}>{file.sourceHash}</code>
                            <button type="button" className="btn btn-sm" onClick={() => {
                              void navigator.clipboard.writeText(file.sourceHash!).then(
                                () => pushToast('success', t('p0.copied')),
                                () => pushToast('error', t('p0.clipboardFailed'))
                              )
                            }}>{t('p0.copyHash')}</button>
                          </div>
                        )}
                        {file.error !== null && <Note tone="danger">{file.error}</Note>}
                        {file.probe?.proxy?.reason != null && (
                          <Note tone={file.probe.proxy.ok ? undefined : 'warn'}>
                            {file.probe.proxy.reason}
                          </Note>
                        )}
                        {file.results.map((result) => (
                          <div className="hint" key={result.targetId}>
                            {selected.targets.find((item) => item.id === result.targetId)?.label} ·{' '}
                            {t(`filestate.${result.state}`)}
                            {result.error === null ? '' : ` · ${result.error}`}
                            {result.hash !== null && (
                              <div className="material-detail__hash">
                                <code className="material-detail__hash-value" title={result.hash}>{result.hash}</code>
                                <button type="button" className="btn btn-sm"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(result.hash!).then(
                                      () => pushToast('success', t('p0.copied')),
                                      () => pushToast('error', t('p0.clipboardFailed'))
                                    )
                                  }}>
                                  {t('p0.copyHash')}
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </section>
                    )
                  })()}

                {/*
                 * 外层不能用 <label>：自研下拉的触发器是个 <button>，
                 * label 会把点击再转发一次给它，等于一点开一关。
                 */}
                <div className="field">
                  <span className="field-label">{t('queue.assignedParent')}</span>
                  <SelectBox<string>
                    value={selected.parentProjectId ?? ''}
                    ariaLabel={t('queue.assignedParent')}
                    options={parentOptions}
                    onChange={(next) => void changeParent(next)}
                  />
                </div>

                {info === null ? (
                  <div className="faint">{t('queue.noProjectInfo')}</div>
                ) : (
                  <>
                    <div className="grid-2">
                      <label className="field">
                        <span className="field-label">{t('copy.cardLabel')}</span>
                        <input
                          className="input"
                          value={info.cardLabel}
                          onChange={(event) => saveInfo({ cardLabel: event.target.value })}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">{t('project.projectName')}</span>
                        <input
                          className="input"
                          value={info.projectName}
                          onChange={(event) => saveInfo({ projectName: event.target.value })}
                        />
                      </label>
                    </div>

                    <label className="field">
                      <span className="field-label">
                        {t('copy.copyNotes')}
                        <HintIcon
                          text={t('copy.copyNotesHint')}
                          label={t('copy.copyNotes')}
                          inline
                        />
                      </span>
                      <textarea
                        className="textarea"
                        maxLength={MAX_COPY_NOTES_LENGTH}
                        value={info.copyNotes}
                        onChange={(event) => saveInfo({ copyNotes: event.target.value })}
                      />
                      <div className="counter">
                        {info.copyNotes.length} / {MAX_COPY_NOTES_LENGTH}
                      </div>
                    </label>

                    <div className="sec-h">
                      {t('queue.inherited')}
                      <HintIcon text={t('queue.snapshotHint')} label={t('queue.inherited')} />
                    </div>
                    <table className="kv">
                      <tbody>
                        <tr>
                          <th>{t('queue.assignedParent')}</th>
                          <td>{info.parentProjectName ?? '—'}</td>
                        </tr>
                        <tr>
                          <th>{t('project.shootDay')}</th>
                          <td>{info.shootDay === '' ? '—' : info.shootDay}</td>
                        </tr>
                        <tr>
                          <th>{t('project.camera')}</th>
                          <td>{info.camera === '' ? '—' : info.camera}</td>
                        </tr>
                        <tr>
                          <th>{t('project.lenses')}</th>
                          <td>{describeLenses(info) === '' ? '—' : describeLenses(info)}</td>
                        </tr>
                        <tr>
                          <th>{t('project.notes')}</th>
                          <td>{info.notes === '' ? '—' : info.notes}</td>
                        </tr>
                      </tbody>
                    </table>

                    <div className="sec-h">{t('project.crew')}</div>
                    {info.crew.length === 0 ? (
                      <div className="faint">{t('common.none')}</div>
                    ) : (
                      <table className="kv">
                        <tbody>
                          {info.crew.map((member, index) => (
                            <tr key={`${member.role}-${member.name}-${index}`}>
                              <th>{member.role === '' ? '—' : member.role}</th>
                              <td>{member.name === '' ? '—' : member.name}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </>
                )}
              </div>
            ) : jobLogs.length === 0 ? (
              <div className="faint">{t('common.none')}</div>
            ) : (
              <div className="log">
                {jobLogs.slice(-200).map((entry, index) => (
                  <div key={`${entry.at}-${index}`}>
                    {formatLogTime(entry.at, language)} [{entry.level.toUpperCase()}] {entry.message}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}
