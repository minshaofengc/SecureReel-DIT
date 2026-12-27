import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { SourceDrive } from '@shared/types'
import { humanBytes, humanDuration, humanRate } from '@shared/format'
import { unwrap, useAppState } from '../state/AppState'
import { useNav } from '../state/NavState'
import { useI18n } from '../i18n'
import { JobStateBadge, Progress } from '../components/ui'
import { HintIcon } from '../components/HintIcon'
import { destinationOutcome, classifyJobIssue } from '@shared/target-verification'

/**
 * 2.0.14 工作台：一屏一个状态，一句话，一个按钮。
 *
 * 顶部整行是状态英雄区（空闲 / 正在拷贝 / 需处理），正文两栏放最近任务与存储卷，
 * 底行是真实累计读数。没有眉标、没有流程条、没有第二段说明。
 */

/**
 * Only prioritizes plausible workspace mounts. This is NOT a removable-media
 * or hardware-health classifier: path conventions are only presentation hints.
 */
function likelyWorkspaceMount(path: string, label: string): boolean {
  const p = path.replace(/\\/g, '/').toLowerCase()
  const n = label.toLowerCase()
  if (p.startsWith('/volumes/')) {
    return !/(recovery|macintosh hd|preboot|vm|com\.apple|secure.?reel|installer|install)/i.test(
      p + ' ' + n
    )
  }
  if (/^[d-z]:\//.test(p)) return true
  return false
}

export function HomeView(): ReactNode {
  const { t, language } = useI18n()
  const { jobs, progress, recovered, parents } = useAppState()
  const { navigate, focusJob } = useNav()
  const [volumes, setVolumes] = useState<SourceDrive[] | null>(null)
  const [volumeError, setVolumeError] = useState(false)
  const [volumeBusy, setVolumeBusy] = useState(false)

  const refreshVolumes = useCallback(async (): Promise<void> => {
    setVolumeBusy(true)
    try {
      const discovered = await unwrap(window.securereel.volumes.list())
      setVolumes(discovered)
      setVolumeError(false)
    } catch {
      setVolumeError(true)
    } finally {
      setVolumeBusy(false)
    }
  }, [])

  useEffect(() => {
    void refreshVolumes()
  }, [refreshVolumes])

  const active = jobs.filter((j) => j.state === 'running' || j.state === 'queued')
  const lead = active.find((j) => j.state === 'running') ?? active[0] ?? null
  const problems = [
    ...recovered,
    ...jobs.filter(
      (j) =>
        (j.state === 'failed' || j.state === 'completed-with-errors') &&
        !recovered.some((r) => r.id === j.id)
    )
  ]
  const issue = problems[0] ?? null
  const candidateVolumes = (volumes ?? []).filter((volume) =>
    likelyWorkspaceMount(volume.path, volume.label)
  )
  const otherVolumes = (volumes ?? []).filter(
    (volume) => !likelyWorkspaceMount(volume.path, volume.label)
  )
  const issueKind =
    issue === null
      ? null
      : classifyJobIssue(issue.state, issue.filesFailed, progress[issue.id]?.proxy?.failed ?? null)
  const live = lead === null ? undefined : progress[lead.id]
  const recent = jobs.slice(0, 9)
  const stats = {
    jobs: jobs.length,
    done: jobs.filter((j) => j.state === 'completed').length,
    files: jobs.reduce((sum, j) => sum + j.filesDone, 0),
    bytes: jobs.reduce((sum, j) => sum + j.bytesDone, 0)
  }
  const mode: 'issue' | 'active' | 'idle' = lead ? 'active' : issue ? 'issue' : 'idle'
  const parentName = (id: string | null): string =>
    (id !== null && parents.find((project) => project.id === id)?.name) || t('common.ungrouped')

  return (
    <div className="page page--home">
      <div className="home">
        {mode === 'issue' && issue !== null && (
          <section className="hero hero--issue" aria-label={t('ops.issue')}>
            <div className="hero__body">
              <div className="hero__kicker">
                <span className="dot" data-tone="danger" aria-hidden="true" />
                {t('ops.actionRequired')}
              </div>
              <h1 className="hero__title">{issue.name}</h1>
              <p className="hero__lead">
                {issueKind === 'proxy'
                  ? t('p0.proxyIssueDetail', { count: progress[issue.id]?.proxy?.failed ?? 0 })
                  : issueKind === 'media'
                    ? t('p0.mediaIssueDetail', { count: issue.filesFailed })
                    : issue.state === 'failed' || issue.state === 'completed-with-errors'
                      ? t('p0.otherIssueDetail')
                      : t('ops.recoveryWarning')}
              </p>
            </div>
            <div className="hero__cta">
              <button
                type="button"
                className="btn btn-primary btn--hero"
                onClick={() => focusJob(issue.id)}
              >
                {t('ops.inspectJob')}
                <span className="hero__arrow" aria-hidden="true">
                  →
                </span>
              </button>
              {problems.length > 1 && (
                <span className="hero__meta">
                  {t('ops.otherIssues', { count: problems.length - 1 })}
                </span>
              )}
            </div>
          </section>
        )}

        {mode === 'active' && lead !== null && (
          <section className="hero hero--active" aria-label={t('ops.current')}>
            <div className="hero__body">
              <div className="hero__kicker">
                <span className="dot" data-tone="run" aria-hidden="true" />
                {t('ops.activeOperation')}
                <JobStateBadge state={lead.state} />
              </div>
              <h1 className="hero__title">{lead.name}</h1>
              <div className="hero__telemetry">
                <span>
                  {t('common.files')}
                  <b>{lead.filesDone} / {lead.totalFiles}</b>
                </span>
                {live !== undefined && (
                  <span>
                    {t('p0.currentPhase')}
                    <b>{t(`queue.phase.${live.phase}` as never)}</b>
                  </span>
                )}
                {live !== undefined && live.bytesPerSecond > 0 && (
                  <span>
                    {t('queue.speed')}
                    <b>{humanRate(live.bytesPerSecond)}</b>
                  </span>
                )}
                {live?.etaSeconds != null && (
                  <span>
                    {t('queue.eta')}
                    <b>{humanDuration(live.etaSeconds, language)}</b>
                  </span>
                )}
              </div>
              {live !== undefined && live.targets.length > 0 && (
                <div className="hero__targets">
                  {live.targets.map((target) => {
                    const outcome = destinationOutcome(lead.totalFiles, target)
                    return (
                      <div key={target.targetId} className="hero__target" title={target.label}>
                        <span
                          className="dot"
                          data-tone={
                            outcome === 'failed' ? 'danger' : outcome === 'verified' ? 'ok' : 'run'
                          }
                          aria-hidden="true"
                        />
                        <span className="hero__target-name">{target.label}</span>
                        <span className="hero__target-state">
                          {outcome === 'failed'
                            ? target.filesFailed > 0
                              ? t('p0.targetHasFailures', { count: target.filesFailed })
                              : t('p0.targetFailed')
                            : outcome === 'verified'
                              ? t('p0.targetVerified')
                              : outcome === 'unavailable'
                                ? t('p0.resultUnavailable')
                                : outcome === 'pending'
                                  ? t('state.queued')
                                  : outcome === 'disabled'
                                    ? t('filestate.skipped')
                                    : t('state.running')}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="hero__cta">
              <div className="hero__pct">
                {live !== undefined ? String(Math.round(live.overallPercent)) + '%' : '—'}
              </div>
              {live !== undefined && (
                <Progress value={live.overallPercent} active={lead.state === 'running'} />
              )}
              <button
                type="button"
                className="btn btn-primary btn--hero"
                onClick={() => focusJob(lead.id)}
              >
                {t('ops.openMonitor')}
                <span className="hero__arrow" aria-hidden="true">
                  →
                </span>
              </button>
            </div>
          </section>
        )}

        {mode === 'idle' && (
          <section className="hero hero--idle" aria-label={t('ops.standby')}>
            <div className="hero__body">
              <div className="hero__kicker">
                <span className="dot" data-tone="ok" aria-hidden="true" />
                {t('ops.noActiveJob')}
              </div>
              <h1 className="hero__title">{t('ops.readyToStart')}</h1>
            </div>
            <div className="hero__cta">
              <button
                type="button"
                className="btn btn-primary btn--hero"
                onClick={() => navigate('copy')}
              >
                {t('ops.newJob')}
                <span className="hero__arrow" aria-hidden="true">
                  →
                </span>
              </button>
            </div>
          </section>
        )}

        <div className="home__main">
          {issue !== null && lead !== null && (
            <div className="hero__pending">
              <span className="dot" data-tone="warn" aria-hidden="true" />
              {t('p1.openIssues', { count: problems.length })}
              <button type="button" className="ops__link" onClick={() => focusJob(issue.id)}>
                {t('p0.inspectLog')}
              </button>
            </div>
          )}

          <section className="home__recent" aria-label={t('home.recent')}>
            <div className="home__sec-head">
              <h2>{t('home.recent')}</h2>
              {recent.length > 0 && (
                <span className="home__sec-meta">
                  {t('ops.recentCount', { count: recent.length })}
                </span>
              )}
            </div>
            {recent.length === 0 ? (
              <p className="home__empty">{t('ops.noHistory')}</p>
            ) : (
              <div className="home__list">
                {recent.map((job) => (
                  <button
                    type="button"
                    key={job.id}
                    className="home__row"
                    onClick={() => focusJob(job.id)}
                  >
                    <span className="home__row-name">
                      <b>{job.name}</b>
                      <small>{parentName(job.parentProjectId)}</small>
                    </span>
                    <JobStateBadge state={job.state} />
                    <span className="home__num">{humanBytes(job.bytesDone)}</span>
                    <span className="home__num">
                      {job.filesDone} / {job.totalFiles}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="home__side" aria-label={t('ops.media')}>
          <div className="home__sec-head">
            <h2>
              {t('ops.media')}
              <HintIcon text={t('ops.mediaDisclaimer')} label={t('ops.media')} />
            </h2>
            <button
              className="ops__link"
              type="button"
              disabled={volumeBusy}
              onClick={() => void refreshVolumes()}
            >
              {volumeBusy ? t('ops.loading') : t('ops.refresh')}
            </button>
          </div>
          {volumeError ? (
            <p className="home__empty">{t('ops.volumeError')}</p>
          ) : volumes === null ? (
            <p className="home__empty">{t('ops.loading')}</p>
          ) : (
            <>
              {candidateVolumes.length > 0 ? (
                <div className="vol-list">
                  {candidateVolumes.map((volume) => (
                    <div className="vol" key={volume.path} title={volume.path}>
                      <div className="vol__text">
                        <strong>{volume.label}</strong>
                        <span>{volume.path}</span>
                      </div>
                      <span className="vol__size">
                        {volume.freeBytes === null ? '—' : humanBytes(volume.freeBytes)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="home__empty">{t('ops.noMediaHint')}</p>
              )}
              {otherVolumes.length > 0 && (
                <details className="home__other">
                  <summary>{t('p1.otherVolumes', { count: otherVolumes.length })}</summary>
                  <div className="vol-list vol-list--small">
                    {otherVolumes.map((volume) => (
                      <div className="vol" key={volume.path} title={volume.path}>
                        <div className="vol__text">
                          <strong>{volume.label}</strong>
                          <span>{volume.path}</span>
                        </div>
                        <span className="vol__size">
                          {volume.freeBytes === null ? '—' : humanBytes(volume.freeBytes)}
                        </span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
          <details className="home__safety">
            <summary>{t('ops.safetyTitle')}</summary>
            <div className="home__safety-row">
              <span>01</span>
              {t('ops.safetyRead')}
            </div>
            <div className="home__safety-row">
              <span>02</span>
              {t('ops.safetyVerify')}
            </div>
            <div className="home__safety-row">
              <span>03</span>
              {t('ops.safetyNeverOverwrite')}
            </div>
          </details>
        </aside>

        <section className="home__stats" aria-label={t('ops.title')}>
          <div className="stat">
            <strong>{stats.jobs}</strong>
            <span>{t('home.statJobs')}</span>
          </div>
          <div className="stat">
            <strong>{stats.done}</strong>
            <span>{t('home.statDone')}</span>
          </div>
          <div className="stat">
            <strong>{stats.files}</strong>
            <span>{t('home.statFiles')}</span>
          </div>
          <div className="stat">
            <strong>{humanBytes(stats.bytes)}</strong>
            <span>{t('home.statBytes')}</span>
          </div>
        </section>
      </div>
    </div>
  )
}
