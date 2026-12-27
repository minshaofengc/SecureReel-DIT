import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { HdeCameraModel, HdeCapabilityDecision, HdeToolStatus } from '@shared/types'
import { PageHead, PathPicker } from '../components/ui'
import { PAGE_INDEX } from '../nav'
import { unwrap, useAppState } from '../state/AppState'
import { useI18n } from '../i18n'

/**
 * HDE 工作流页。
 *
 * 只做编排与说明：
 *   · 左侧路线（VFS）：ALEXA Mini / Mini LF 的 HDE 素材由 CODEX Device Manager 虚拟文件系统读取
 *   · 右侧路线（转码）：ALEXA 35 / 35 Xtreme / 265 的 HDE 编码交给官方 arrirawhde
 * 两条路线都只调用 ARRI / CODEX 的官方工具；本应用不实现、不逆向、不打包任何专有编码器。
 */

const VFS_MODELS: HdeCameraModel[] = ['alexa-mini', 'alexa-mini-lf']
const TRANSCODE_MODELS: HdeCameraModel[] = ['alexa-35', 'alexa-35-xtreme', 'alexa-265']

const MODEL_NAMES: Record<HdeCameraModel, string> = {
  'alexa-mini': 'ALEXA Mini',
  'alexa-mini-lf': 'ALEXA Mini LF',
  'alexa-35': 'ALEXA 35',
  'alexa-35-xtreme': 'ALEXA 35 Xtreme',
  'alexa-265': 'ALEXA 265',
  unknown: '—'
}

function HdeGlyph({ kind }: { kind: 'vfs' | 'transcoder' }): ReactNode {
  if (kind === 'vfs') {
    return (
      <svg className="hde-glyph" viewBox="0 0 132 88" aria-hidden="true" focusable="false">
        <rect x="8" y="10" width="44" height="66" rx="10" fill="var(--surface-2)" stroke="var(--hard-line)" />
        <rect x="16" y="20" width="28" height="4" rx="2" fill="var(--text-muted)" />
        <rect x="20" y="34" width="20" height="24" rx="5" fill="var(--surface)" stroke="var(--line-soft)" />
        <circle cx="30" cy="46" r="5" fill="var(--accent)" />
        <path d="M62 43 H76 M71 38 L77 43 L71 48" fill="none" stroke="var(--text-faint)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="88" y="14" width="36" height="58" rx="9" fill="var(--surface-2)" stroke="var(--hard-line)" />
        <rect x="95" y="25" width="22" height="4" rx="2" fill="var(--text-muted)" />
        <rect x="95" y="34" width="16" height="4" rx="2" fill="var(--line-soft)" />
        <path d="M99 53 l4.5 4.5 L111 49" fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg className="hde-glyph" viewBox="0 0 132 88" aria-hidden="true" focusable="false">
      <g fill="none" stroke="var(--text-faint)" strokeWidth="1.6" strokeLinecap="round">
        <path d="M22 24 H10 M22 36 H10 M22 48 H10 M22 60 H10" />
        <path d="M42 24 H54 M42 36 H54 M42 48 H54 M42 60 H54" />
      </g>
      <rect x="22" y="16" width="32" height="52" rx="8" fill="var(--surface-2)" stroke="var(--hard-line)" />
      <text x="38" y="47" textAnchor="middle" className="hde-glyph__word">HDE</text>
      <path d="M64 42 H78 M73 37 L79 42 L73 47" fill="none" stroke="var(--text-faint)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="88" y="12" width="36" height="64" rx="9" fill="var(--surface-2)" stroke="var(--hard-line)" />
      <path d="M101 35 l11 9 l-11 9 z" fill="var(--accent)" />
      <path d="M98 64 H115" stroke="var(--line-soft)" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

export function HdeView(): ReactNode {
  const { t } = useI18n()
  const { settings, updateSettings, pushToast } = useAppState()
  const [status, setStatus] = useState<HdeToolStatus | null>(null)
  const [sourcePath, setSourcePath] = useState('')
  const [model, setModel] = useState<HdeCameraModel | 'auto'>('auto')
  const [decision, setDecision] = useState<HdeCapabilityDecision | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setBusy(true)
    try {
      setStatus(await unwrap(window.securereel.hde.status()))
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [pushToast])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const decide = useCallback(async () => {
    if (sourcePath.trim() === '') {
      pushToast('warn', t('copy.sourcePlaceholder'))
      return
    }
    setBusy(true)
    try {
      const result = await unwrap(window.securereel.hde.decide(sourcePath, model))
      setDecision(result)
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }, [model, pushToast, sourcePath, t])

  const readyCount =
    status === null ? 0 : (status.vfsAvailable ? 1 : 0) + (status.transcoderPath !== null ? 1 : 0)
  const toolSummary =
    readyCount === 2
      ? t('hde.toolsReady')
      : readyCount === 1
        ? t('hde.toolsPartial')
        : t('hde.toolsMissing')

  const chooseModel = (next: HdeCameraModel | 'auto'): void => {
    setModel(next)
    setDecision(null)
  }

  return (
    <div className="page page--hde">
      <PageHead index={PAGE_INDEX.hde} kicker={t('nav.hde')} title={t('hde.title')} subtitle={t('hde.subtitle')} />

      <section className="hde-console" aria-label={t('hde.toolStatus')}>
        <header className="hde-console__head">
          <div className="hde-console__title">
            <span className="copy-step">01</span>
            <div>
              <h3>{t('hde.toolStatus')}</h3>
              <span className="hde-summary" data-tone={readyCount === 2 ? 'ok' : 'warn'}>
                <span className="dot" data-tone={readyCount === 2 ? 'ok' : 'warn'} aria-hidden="true" />
                {status === null ? t('common.loading') : toolSummary}
              </span>
            </div>
          </div>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void refresh()}>
            {t('common.refresh')}
          </button>
        </header>

        {status === null ? (
          <div className="hde-loading" role="status">
            <span />
            <span />
            <span />
          </div>
        ) : (
          <>
            <div className="hde-routes">
              <article className="hde-route" data-ready={status.vfsAvailable}>
                <header className="hde-route__head">
                  <span className="hde-route__tag">{t('hde.vfsTag')}</span>
                  <span className={`badge ${status.vfsAvailable ? 'ok' : 'warn'}`}>
                    {status.vfsAvailable ? t('hde.available') : t('hde.missing')}
                  </span>
                </header>
                <div className="hde-route__body">
                  <HdeGlyph kind="vfs" />
                  <div className="hde-route__copy">
                    <span className="hde-route__models">ALEXA Mini · ALEXA Mini LF</span>
                    <h4>{t('hde.routeVfs')}</h4>
                    <p>{t('hde.routeVfsRole')}</p>
                  </div>
                </div>
                <footer className="hde-route__data">
                  <span className="hde-route__label">{t('hde.volumes')}</span>
                  {status.vfsVolumes.length > 0 ? (
                    <div className="hde-vols">
                      {status.vfsVolumes.map((volume) => (
                        <code key={volume} title={volume}>{volume}</code>
                      ))}
                    </div>
                  ) : (
                    <span className="faint">{t('hde.noVolumes')}</span>
                  )}
                </footer>
              </article>

              <article className="hde-route" data-ready={status.transcoderPath !== null}>
                <header className="hde-route__head">
                  <span className="hde-route__tag">{t('hde.transcodeTag')}</span>
                  <span className={`badge ${status.transcoderPath !== null ? 'ok' : 'warn'}`}>
                    {status.transcoderPath !== null ? t('hde.available') : t('hde.missing')}
                  </span>
                </header>
                <div className="hde-route__body">
                  <HdeGlyph kind="transcoder" />
                  <div className="hde-route__copy">
                    <span className="hde-route__models">ALEXA 35 · 35 Xtreme · 265</span>
                    <h4>{t('hde.routeTranscoder')}</h4>
                    <p>{t('hde.routeTranscoderRole')}</p>
                  </div>
                </div>
                <footer className="hde-route__data">
                  <span className="hde-route__label">{t('common.path')}</span>
                  {status.transcoderPath !== null ? (
                    <div className="hde-toolpath">
                      <code title={status.transcoderPath}>{status.transcoderPath}</code>
                      {status.transcoderVersion !== null && (
                        <span className="hde-version">
                          {t('hde.version')} <code>{status.transcoderVersion}</code>
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="faint">{t('hde.missing')}</span>
                  )}
                </footer>
              </article>
            </div>

            <div className="hde-console__foot">
              <p className="hde-next">{t(readyCount === 2 ? 'hde.nextReady' : 'hde.nextMissing')}</p>
              {status.requiresUserConfirmation && (
                <label className="hde-ack">
                  <input
                    type="checkbox"
                    checked={settings.acceptHdeDowngrade}
                    onChange={(event) => void updateSettings({ acceptHdeDowngrade: event.target.checked })}
                  />
                  <span>{t('hde.acceptDowngrade')}</span>
                </label>
              )}
              <details className="hde-raw">
                <summary>{t('hde.toolReport')}</summary>
                <pre>{status.message}</pre>
              </details>
            </div>
          </>
        )}
      </section>

      <section className="hde-check" aria-label={t('hde.decide')}>
        <header className="hde-check__head">
          <div className="hde-check__title">
            <span className="copy-step">02</span>
            <div>
              <h3>{t('hde.decide')}</h3>
              <p>{t('hde.inspectHint')}</p>
            </div>
          </div>
          <div className="hde-check__rail" aria-hidden="true">
            <span>{t('copy.source')}</span>
            <i>→</i>
            <span>{t('hde.model')}</span>
            <i>→</i>
            <span>{t('hde.decision')}</span>
          </div>
        </header>

        <div className="hde-check__form">
          <div className="field hde-source-field">
            <span className="field-label">{t('copy.source')}</span>
            <PathPicker
              value={sourcePath}
              placeholder={t('copy.sourcePlaceholder')}
              buttonLabel={t('copy.pickSource')}
              onPick={() => {
                void (async () => {
                  const picked = await window.securereel.volumes.pickPath('directory', t('copy.pickSource'))
                  if (picked.ok && picked.data !== null) {
                    setSourcePath(picked.data)
                    setDecision(null)
                  }
                })()
              }}
              onChange={(path) => {
                setSourcePath(path)
                setDecision(null)
              }}
            />
          </div>

          <div className="hde-model-field">
            <span className="field-label">{t('hde.model')}</span>
            <div className="hde-models" role="radiogroup" aria-label={t('hde.model')}>
              <button
                type="button"
                role="radio"
                aria-checked={model === 'auto'}
                className="hde-model hde-model--auto"
                onClick={() => chooseModel('auto')}
              >
                <span aria-hidden="true">◎</span>
                {t('hde.modelAuto')}
              </button>
              <div className="hde-model-group">
                <span className="hde-model-group__tag">{t('hde.vfsTag')}</span>
                {VFS_MODELS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={model === value}
                    className="hde-model"
                    onClick={() => chooseModel(value)}
                  >
                    {MODEL_NAMES[value]}
                  </button>
                ))}
              </div>
              <div className="hde-model-group">
                <span className="hde-model-group__tag">{t('hde.transcodeTag')}</span>
                {TRANSCODE_MODELS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={model === value}
                    className="hde-model"
                    onClick={() => chooseModel(value)}
                  >
                    {MODEL_NAMES[value]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-primary hde-check__go"
            disabled={busy}
            onClick={() => void decide()}
          >
            {t('hde.decide')}
            <span aria-hidden="true">→</span>
          </button>
        </div>

        {decision !== null && (
          <div className="hde-decision" data-ok={decision.canProceed} role="status">
            <div className="hde-decision__mark" aria-hidden="true">
              {decision.canProceed ? '✓' : '!'}
            </div>
            <div className="hde-decision__body">
              <div className="hde-decision__top">
                <span className="field-label">{t('hde.decision')}</span>
                <div className="hde-decision__badges">
                  <span className="badge">{MODEL_NAMES[decision.model]}</span>
                  {decision.useVfs && <span className="badge info">VFS</span>}
                  {decision.requiresTranscoder && (
                    <span className="badge warn">{t('hde.needsTranscoder')}</span>
                  )}
                  {decision.degraded && <span className="badge danger">{t('hde.degraded')}</span>}
                </div>
              </div>
              <pre>{decision.message}</pre>
            </div>
          </div>
        )}
      </section>

      <details className="hde-compliance">
        <summary>
          <span className="copy-step">03</span>
          <span className="hde-compliance__title">{t('hde.compliance')}</span>
          <span className="hde-compliance__more" aria-hidden="true">+</span>
        </summary>
        <p>{t('hde.complianceBody')}</p>
      </details>
    </div>
  )
}
