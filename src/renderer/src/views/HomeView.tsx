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

/**
 * 空闲工作台右侧的送片示意图：素材卡 → 多目标盘 → 校验。
 * 纯装饰、不携带真实读数；呼吸虚线只表达"路线畅通"，不会冒充任务进度。
 */
function HomeOffloadArt(): ReactNode {
  return (
    <svg className="hero-art" viewBox="0 0 380 236" role="presentation" focusable="false">
      <defs>
        <pattern id="home-art-dots" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1" fill="var(--grid-line)" />
        </pattern>
      </defs>
      <rect x="0" y="0" width="380" height="236" rx="18" fill="url(#home-art-dots)" />

      <g className="hero-art__card">
        <rect x="43" y="76" width="86" height="112" rx="14" fill="var(--surface-2)" stroke="var(--line-soft)" transform="rotate(-7 86 132)" />
        <rect x="52" y="64" width="88" height="116" rx="15" fill="var(--surface)" stroke="var(--hard-line)" />
        <rect x="66" y="79" width="34" height="5" rx="2.5" fill="var(--text-faint)" />
        <rect x="66" y="93" width="58" height="3" rx="1.5" fill="var(--line-soft)" />
        <rect x="66" y="101" width="42" height="3" rx="1.5" fill="var(--line-soft)" />
        <rect x="68" y="138" width="22" height="20" rx="5" fill="var(--surface-3)" stroke="var(--line-soft)" />
        <rect x="75" y="145" width="8" height="6" rx="2" fill="var(--text-muted)" />
        <circle cx="117" cy="93" r="7" fill="var(--accent)" />
      </g>

      <path className="hero-art__flow" d="M142 122 C 190 122, 190 86, 232 86" />
      <path className="hero-art__flow" d="M142 122 C 190 122, 190 158, 232 158" />

      <g className="hero-art__drives">
        <rect x="234" y="62" width="78" height="48" rx="12" fill="var(--surface)" stroke="var(--hard-line)" />
        <circle cx="250" cy="86" r="5" fill="var(--accent)" />
        <rect x="262" y="78" width="36" height="4" rx="2" fill="var(--text-muted)" />
        <rect x="262" y="88" width="24" height="3" rx="1.5" fill="var(--line-soft)" />
        <rect x="234" y="134" width="78" height="48" rx="12" fill="var(--surface)" stroke="var(--hard-line)" />
        <circle cx="250" cy="158" r="5" fill="var(--surface-3)" stroke="var(--text-faint)" />
        <rect x="262" y="150" width="36" height="4" rx="2" fill="var(--text-muted)" />
        <rect x="262" y="160" width="24" height="3" rx="1.5" fill="var(--line-soft)" />
      </g>

      <path className="hero-art__flow" d="M314 86 C 338 86, 332 104, 342 112" />
      <path className="hero-art__flow" d="M314 158 C 338 158, 332 140, 342 132" />

      <g className="hero-art__seal">
        <circle cx="344" cy="122" r="22" fill="var(--surface-2)" stroke="var(--accent)" strokeWidth="1.5" />
        <path d="M334 123.5 L341 130.5 L354.5 114.5" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </g>

      <text className="hero-art__step" x="78" y="200" textAnchor="middle">01</text>
      <text className="hero-art__step" x="273" y="204" textAnchor="middle">02</text>
      <text className="hero-art__step" x="344" y="160" textAnchor="middle">03</text>
    </svg>
  )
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
              <div className="hero__cta hero__cta--idle">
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
                <span className="hero__spec">{t('home.heroSpec')}</span>
              </div>
            </div>
            <div className="hero__art" aria-hidden="true">
              <HomeOffloadArt />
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
              <div className="home__starters">
                <span className="home__starters-label">{t('home.startTitle')}</span>
                <div className="home__starter-grid">
                  {(
                    [
                      ['project', '01', 'home.startProject', 'home.startProjectHint'],
                      ['hde', '02', 'home.startHde', 'home.startHdeHint'],
                      ['queue', '03', 'home.startMonitor', 'home.startMonitorHint'],
                      ['reports', '04', 'home.startReports', 'home.startReportsHint']
                    ] as const
                  ).map(([target, index, titleKey, hintKey]) => (
                    <button
                      type="button"
                      key={target}
                      className="home-start"
                      onClick={() => navigate(target)}
                    >
                      <span className="home-start__idx">{index}</span>
                      <span className="home-start__text">
                        <strong>{t(titleKey)}</strong>
                        <small>{t(hintKey)}</small>
                      </span>
                      <span className="home-start__go" aria-hidden="true">↗</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="home__list">
                  {recent.map((job) => (
                    <button
                      type="button"
                      key={job.id}
                      className="home__row"
                      data-state={job.state}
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
                <button type="button" className="home__more" onClick={() => navigate('queue')}>
                  {t('home.viewAllJobs')}
                  <span aria-hidden="true">→</span>
                </button>
              </>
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
            <span className="stat__idx">01</span>
            <strong>{stats.jobs}</strong>
            <span className="stat__label">{t('home.statJobs')}</span>
          </div>
          <div className="stat">
            <span className="stat__idx">02</span>
            <strong>{stats.done}</strong>
            <span className="stat__label">{t('home.statDone')}</span>
          </div>
          <div className="stat">
            <span className="stat__idx">03</span>
            <strong>{stats.files}</strong>
            <span className="stat__label">{t('home.statFiles')}</span>
          </div>
          <div className="stat">
            <span className="stat__idx">04</span>
            <strong>{humanBytes(stats.bytes)}</strong>
            <span className="stat__label">{t('home.statBytes')}</span>
          </div>
        </section>
      </div>
    </div>
  )
}
