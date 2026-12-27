import { StorageSafetyPanel } from '../components/StorageSafetyPanel'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CopyJob, ReportRevision, ReportTheme } from '@shared/types'
import { isJobLive, REPORT_THEMES } from '@shared/types'
import { humanBytes, humanDuration } from '@shared/format'
import { Note, PageHead, PathText } from '../components/ui'
import { SelectBox, type ComboGroup, type ComboOption } from '../components/ComboBox'
import { PAGE_INDEX } from '../nav'
import { useNav } from '../state/NavState'
import { unwrap, useAppState } from '../state/AppState'
import { useI18n } from '../i18n'
import { revealLabelKey } from '../platform'

export function ReportsView(): ReactNode {
  const { t, language } = useI18n()
  const { navigate } = useNav()
  const { jobs, parents, reports, refreshReports, pushToast, appInfo, settings, progress } =
    useAppState()
  const [jobId, setJobId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [theme, setTheme] = useState<ReportTheme>(settings.reportTheme)
  const [preview, setPreview] = useState<string | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  const previewRequest = useRef(0)
  const [revisionNumber, setRevisionNumber] = useState<string | null>(null)
  useEffect(() => {
    previewRequest.current += 1
    setPreview(null)
    setPreviewBusy(false)
    setRevisionNumber(null)
  }, [jobId])
  useEffect(() => {
    previewRequest.current += 1
    setPreview(null)
    setPreviewBusy(false)
  }, [theme])

  useEffect(() => {
    if (jobId === null && jobs.length > 0) setJobId(jobs[0]?.id ?? null)
  }, [jobId, jobs])

  useEffect(() => {
    if (jobId !== null) void refreshReports(jobId)
  }, [jobId, refreshReports])

  /**
   * 下拉按母项目分组。
   *
   * 原来用的是原生 `<optgroup>`；换成自研下拉之后，分组标题由组件顶替，
   * 这里只负责把任务按母项目分好桶。
   */
  const reportGroups = useMemo<ComboGroup<string>[]>(() => {
    const known = new Set(parents.map((project) => project.id))
    const buckets = new Map<string, CopyJob[]>()
    for (const job of jobs) {
      const key =
        job.parentProjectId !== null && known.has(job.parentProjectId) ? job.parentProjectId : ''
      const bucket = buckets.get(key)
      if (bucket === undefined) buckets.set(key, [job])
      else bucket.push(job)
    }
    const ordered = parents
      .map((project) => ({
        label: project.name,
        options: (buckets.get(project.id) ?? []).map((job) => ({ value: job.id, label: job.name }))
      }))
      .filter((group) => group.options.length > 0)
    const ungrouped = buckets.get('')
    if (ungrouped !== undefined) {
      ordered.push({
        label: t('parent.ungrouped'),
        options: ungrouped.map((job) => ({ value: job.id, label: job.name }))
      })
    }
    return ordered
  }, [jobs, parents, t])

  /**
   * 「请选择任务」不是分组里的东西，它排在最前面，是列表的头部一项。
   * 空值 `''` 在这里是**真值**（表示"还没选"），组件内部一律用显式比较判断。
   */
  const reportHeadOptions = useMemo<ComboOption<string>[]>(
    () => [{ value: '', label: t('reports.selectJob') }],
    [t]
  )

  const list = useMemo<ReportRevision[]>(
    () => (jobId === null ? [] : (reports[jobId] ?? [])),
    [jobId, reports]
  )

  /**
   * 选中的任务是否还在跑。
   *
   * 运行中不许生成报告 —— 报告要通读全部文件行，而任务结束后 JobManager
   * 自己还会再出一份修订；更重要的是这曾经会让引擎重做已经处理过的文件
   * （见 JobManager.generateReports 里的说明）。这里先把按钮禁掉，
   * 让用户一眼看出"现在不行"，而不是点了才弹错误。
   */
  const selectedJob = useMemo(
    () => (jobId === null ? null : (jobs.find((job) => job.id === jobId) ?? null)),
    [jobId, jobs]
  )
  const blocked =
    selectedJob !== null &&
    (isJobLive(selectedJob.state) || progress[selectedJob.id]?.phase === 'reporting')

  const open = useCallback(
    async (path: string | undefined) => {
      if (path === undefined) return
      try {
        await unwrap(window.securereel.reports.open(path))
      } catch (error) {
        pushToast('error', error instanceof Error ? error.message : String(error))
      }
    },
    [pushToast]
  )

  const reveal = useCallback(
    async (path: string) => {
      try {
        await unwrap(window.securereel.reports.reveal(path))
      } catch (error) {
        pushToast('error', error instanceof Error ? error.message : String(error))
      }
    },
    [pushToast]
  )

  const regenerate = useCallback(async () => {
    if (jobId === null) return
    if (blocked) {
      pushToast('warn', t('reports.runningBlocked'))
      return
    }
    setBusy(true)
    try {
      const summary = await unwrap(window.securereel.reports.regenerate(jobId, theme))
      setRevisionNumber(summary.revision)
      await refreshReports(jobId)
      pushToast('success', t('reports.generated'))
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [blocked, jobId, pushToast, refreshReports, t, theme])

  const showPreview = useCallback(async () => {
    if (jobId === null || blocked) return
    const request = ++previewRequest.current
    setPreviewBusy(true)
    try {
      const html = await unwrap(window.securereel.reports.preview(jobId, theme))
      if (request === previewRequest.current) setPreview(html)
    } catch (error) {
      if (request === previewRequest.current)
        pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      if (request === previewRequest.current) setPreviewBusy(false)
    }
  }, [blocked, jobId, pushToast, theme])
  const selectedRevision = list.find((revision) => revision.revision === revisionNumber) ?? list[0]

  return (
    <div className="page page--delivery page--reports">
      <PageHead
        index={PAGE_INDEX.reports}
        kicker={t('nav.reports')}
        title={t('reports.title')}
      />

      <section className="reports-desk" aria-label={t('reports.builder')}>
        <header className="reports-desk__head">
          <div className="reports-desk__title">
            <span className="copy-step">01</span>
            <div>
              <h3>{t('reports.builder')}</h3>
            </div>
          </div>
          <span className="reports-rule">
            <span className="dot" data-tone="ok" aria-hidden="true" />
            {t('reports.revisionRule')}
          </span>
        </header>

        <div className="reports-builder">
          <div className="field reports-job-field">
            <span className="field-label">{t('reports.selectJob')}</span>
            <SelectBox<string>
              value={jobId ?? ''}
              ariaLabel={t('reports.selectJob')}
              options={reportHeadOptions}
              groups={reportGroups}
              onChange={(next) => setJobId(next === '' ? null : next)}
            />
          </div>

          <div className="field reports-theme-field">
            <span className="field-label">{t('workbench.reportTheme')}</span>
            <div className="theme-picker" role="radiogroup" aria-label={t('workbench.reportTheme')}>
              {REPORT_THEMES.map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={theme === value}
                  className="theme-card"
                  data-theme={value}
                  onClick={() => setTheme(value)}
                >
                  <span className="theme-card__paper" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className="theme-card__name">{t(`workbench.theme.${value}`)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="reports-desk__actions">
            <button
              type="button"
              className="btn"
              disabled={previewBusy || jobId === null || blocked}
              onClick={() => void showPreview()}
            >
              {previewBusy ? t('common.loading') : t('workbench.preview')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || jobId === null || blocked}
              title={blocked ? t('reports.runningBlocked') : undefined}
              onClick={() => void regenerate()}
            >
              {busy ? t('reports.regenerating') : t('reports.regenerate')}
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
        <Note>{t('reports.immutable')}</Note>
      </section>

      {blocked && <Note>{t('reports.runningBlocked')}</Note>}
      {preview !== null && (
        <section className="report-preview" aria-label={t('workbench.preview')}>
          <div className="pane-h">
            <span>
              {t('workbench.preview')} · {t(`workbench.theme.${theme}`)}
            </span>
            <button className="btn btn-sm btn-ghost" type="button" onClick={() => setPreview(null)}>
              {t('workbench.closePreview')}
            </button>
          </div>
          <iframe
            title={t('workbench.preview')}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={preview}
          />
        </section>
      )}

      {jobId === null || list.length === 0 ? (
        <section className="reports-empty" aria-label={t('reports.title')}>
          <div className="reports-empty__copy">
            <span className="reports-empty__eyebrow">
              <span className="copy-step">02</span>
              {t('reports.title')}
            </span>
            <h2>{jobId === null ? t('reports.noJobTitle') : t('reports.noRevisionsTitle')}</h2>
            <p>{jobId === null ? t('reports.noJobHint') : t('reports.empty')}</p>
            <p className="reports-empty__rule">{t('reports.archiveEmptyHint')}</p>
            <div className="reports-empty__actions">
              {jobId === null ? (
                <>
                  <button type="button" className="btn btn-primary btn--xl" onClick={() => navigate('copy')}>
                    {t('ops.newJob')}
                    <span className="hero__arrow" aria-hidden="true">→</span>
                  </button>
                  {jobs.length > 0 && (
                    <button type="button" className="btn btn-ghost" onClick={() => navigate('queue')}>
                      {t('reports.openQueue')}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-primary btn--xl"
                    disabled={busy || blocked}
                    title={blocked ? t('reports.runningBlocked') : undefined}
                    onClick={() => void regenerate()}
                  >
                    {busy ? t('reports.regenerating') : t('reports.regenerate')}
                    <span className="hero__arrow" aria-hidden="true">→</span>
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => navigate('queue')}>
                    {t('reports.openQueue')}
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="reports-empty__art" aria-hidden="true">
            <div className="report-stack">
              <div className="report-stack__sheet report-stack__sheet--r3">
                <span>R003</span>
                <i /><i /><i /><i />
              </div>
              <div className="report-stack__sheet report-stack__sheet--r2">
                <span>R002</span>
                <i /><i /><i /><i />
              </div>
              <div className="report-stack__sheet report-stack__sheet--r1">
                <span>R001</span>
                <i /><i /><i />
                <b>✓</b>
              </div>
            </div>
          </div>
        </section>
      ) : (
      <div className="delivery-workbench reports-archive">
        <aside className="delivery-revisions" aria-label={t('reports.revision')}>
          <div className="pane-h">
            <span>{t('reports.revision')}</span>
            <span className="pane-h__n">{list.length}</span>
          </div>
          <div className="revision-timeline">
            {list.map((revision) => {
              const active = selectedRevision?.revision === revision.revision
              return (
                <button
                  type="button"
                  key={revision.revision}
                  className="revision-card"
                  aria-current={active ? 'true' : undefined}
                  onClick={() => setRevisionNumber(revision.revision)}
                >
                  <span className="revision-card__node" aria-hidden="true"><i /></span>
                  <span className="revision-card__main">
                    <span className="revision-card__line">
                      <strong>{revision.revision}</strong>
                      <span className="badge">
                        {t(`workbench.theme.${revision.theme ?? revision.summary.theme ?? 'delivery'}`)}
                      </span>
                    </span>
                    <span className="revision-card__time">{new Date(revision.createdAt).toLocaleString()}</span>
                    <span className="revision-card__stat">
                      {revision.summary.verifiedFiles} / {revision.summary.totalFiles} · {humanBytes(revision.summary.totalBytes)}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </aside>

        <section className="delivery-detail">
          {selectedRevision !== undefined && (
            <article className="report-sheet" key={`${selectedRevision.jobId}-${selectedRevision.revision}`}>
              <header className="report-sheet__head">
                <div className="report-sheet__title">
                  <span className="report-sheet__label">{t('reports.revision')}</span>
                  <h3>{selectedRevision.revision}</h3>
                  <span className="report-sheet__created">
                    {t('reports.createdAt')} {new Date(selectedRevision.createdAt).toLocaleString()}
                  </span>
                </div>
                <div className="report-sheet__acts">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => void open(selectedRevision.files.html)}
                  >
                    {t('reports.openHtml')}
                  </button>
                  {selectedRevision.files.pdf !== undefined && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void open(selectedRevision.files.pdf)}
                    >
                      {t('reports.openPdf')}
                    </button>
                  )}
                  {selectedRevision.files.json !== undefined && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void open(selectedRevision.files.json)}
                    >
                      {t('reports.openJson')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => void reveal(selectedRevision.files.html ?? selectedRevision.dir)}
                  >
                    {t(revealLabelKey(appInfo?.platform))}
                  </button>
                </div>
              </header>

              {selectedRevision.summary.failedFiles > 0 && (
                <Note tone="danger">
                  {t('reports.failed')} {selectedRevision.summary.failedFiles} / {selectedRevision.summary.totalFiles}
                </Note>
              )}

              <div className="report-figures">
                <div className="report-figure">
                  <span>01 · {t('common.files')}</span>
                  <strong>{selectedRevision.summary.verifiedFiles} / {selectedRevision.summary.totalFiles}</strong>
                </div>
                <div className="report-figure">
                  <span>02 · {t('common.bytes')}</span>
                  <strong>{humanBytes(selectedRevision.summary.totalBytes)}</strong>
                </div>
                <div className="report-figure">
                  <span>03 · {t('reports.duration')}</span>
                  <strong>{humanDuration(selectedRevision.summary.durationSeconds, language)}</strong>
                </div>
                <div className="report-figure">
                  <span>04 · {t('copy.hashAlgorithm')}</span>
                  <strong className="report-figure__algo">{selectedRevision.summary.hashAlgorithm}</strong>
                </div>
              </div>

              <div className="report-sheet__section">
                <div className="report-section-head">
                  <span className="field-label">{t('reports.targetsTable')}</span>
                  <span className="faint">{selectedRevision.summary.targets.length}</span>
                </div>
                <div className="report-targets">
                  {selectedRevision.summary.targets.map((target) => {
                    const passed = target.filesFailed === 0 &&
                      selectedRevision.summary.totalFiles > 0 &&
                      target.filesCopied === selectedRevision.summary.totalFiles
                    return (
                      <div className="report-target" key={target.targetId} data-ok={passed}>
                        <span className="report-target__mark" aria-hidden="true">{passed ? '✓' : '!'}</span>
                        <div className="report-target__id">
                          <strong>{target.label}</strong>
                          <span className="mono faint"><PathText path={target.path} /></span>
                        </div>
                        <div className="report-target__num">
                          <span>{t('reports.verified')}</span>
                          <b>{target.filesCopied}</b>
                        </div>
                        <div className="report-target__num">
                          <span>{t('reports.failed')}</span>
                          <b className={target.filesFailed > 0 ? 'danger' : undefined}>{target.filesFailed}</b>
                        </div>
                        <div className="report-target__num">
                          <span>{t('common.bytes')}</span>
                          <b>{humanBytes(target.bytesCopied)}</b>
                        </div>
                        <span className={`badge ${passed ? 'ok' : 'danger'}`}>
                          {passed
                            ? t('p0.targetVerified')
                            : target.filesFailed > 0
                              ? t('p0.targetHasFailures', { count: target.filesFailed })
                              : t('p0.resultUnavailable')}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>

              {selectedRevision.delivery !== undefined && (
                <div className="delivery-status">
                  <div className="field-label">{t('workbench.deliveryStatus')}</div>
                  {selectedRevision.delivery.map((target) => (
                    <div key={target.targetId} className="delivery-status__row">
                      <span>{target.label}</span>
                      <span className={`badge ${target.state === 'published' ? 'ok' : 'danger'}`}>
                        {t(
                          target.state === 'published'
                            ? 'workbench.published'
                            : 'workbench.deliveryFailed'
                        )}
                      </span>
                      {target.reason !== undefined && (
                        <span className="hint danger">{target.reason}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="report-sheet__path mono faint">
                <PathText path={selectedRevision.dir} />
              </div>
            </article>
          )}
        </section>
      </div>
      )}

      {selectedRevision !== undefined && (() => {
        const summary = selectedRevision.summary
        const targetsComplete = summary.totalFiles > 0 &&
          summary.targets.length > 0 &&
          summary.targets.every((target) =>
            target.filesFailed === 0 && target.filesCopied === summary.totalFiles
          )
        const deliveryComplete = selectedRevision.delivery?.every((target) =>
          target.state === 'published'
        ) ?? true
        const verified = summary.jobState === 'completed' && summary.failedFiles === 0 &&
          summary.verifiedFiles === summary.totalFiles && targetsComplete && deliveryComplete
        return (
          <section
            className={'delivery-conclusion' + (verified ? ' delivery-conclusion--ok' : ' delivery-conclusion--issue')}
            aria-label={t('p1.deliverySummary')}
          >
            <div className="delivery-conclusion__verdict">
              <div className="delivery-conclusion__seal" aria-hidden="true">
                {verified ? '✓' : '!'}
              </div>
              <div className="delivery-conclusion__verdictText">
                <span className="delivery-conclusion__label">{t('p1.deliverySummary')}</span>
                <strong>{verified ? t('p1.deliveryVerified') : t('p1.deliveryCheckRequired')}</strong>
                <span className="delivery-conclusion__revision">{selectedRevision.revision}</span>
              </div>
            </div>
            <div className="delivery-conclusion__targets">
              {summary.targets.map((target) => {
                const passed = target.filesFailed === 0 && summary.totalFiles > 0 &&
                  target.filesCopied === summary.totalFiles
                return (
                  <div key={target.targetId} className="delivery-conclusion__row">
                    <span title={target.path}>
                      <strong className="delivery-conclusion__targetName">{target.label}</strong>
                      <PathText path={target.path} />
                    </span>
                    <strong className={passed ? 'delivery-conclusion__success' : 'delivery-conclusion__failure'}>
                      {passed ? t('p0.targetVerified') :
                        target.filesFailed > 0
                          ? t('p0.targetHasFailures', { count: target.filesFailed })
                          : t('p0.resultUnavailable')}
                    </strong>
                  </div>
                )
              })}
            </div>
            <div className="delivery-conclusion__notes">
              <p>{t('p1.deliveryReadFromRevision')}</p>
              <p>{t('safety.allTargetsCount')}</p>
            </div>
            <StorageSafetyPanel result={summary.backupSafety} historical />
          </section>
        )
      })()}
    </div>
  )
}
