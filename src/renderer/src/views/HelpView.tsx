import type { ReactNode } from 'react'
import { Card, PageHead, RichText } from '../components/ui'
import { PAGE_INDEX } from '../nav'
import { useAppState } from '../state/AppState'
import { useI18n } from '../i18n'
import { isWindows } from '../platform'

/**
 * 帮助页（2.0.16）：统一成「一块三步上手 + 两列同规格卡片」。
 * 不再有左侧粗竖条的特殊主区块，也不再是三列高矮不一的瀑布。
 */
export function HelpView(): ReactNode {
  const { t } = useI18n()
  const { appInfo } = useAppState()
  // 快捷键里的修饰键：macOS 用 ⌘，Windows / Linux 用 Ctrl+
  const mod = isWindows(appInfo?.platform) ? 'Ctrl+' : '⌘'
  const enter = isWindows(appInfo?.platform) ? 'Enter' : '↵'

  return (
    <div className="page help">
      <PageHead index={PAGE_INDEX.help} kicker={t('nav.help')} title={t('help.title')} />

      <section className="help-quick" aria-label={t('help.quickstart')}>
        <h3>{t('help.quickstart')}</h3>
        <ol>
          <li>
            <span>01</span>
            <p>{t('help.step1')}</p>
          </li>
          <li>
            <span>02</span>
            <p>{t('help.step2')}</p>
          </li>
          <li>
            <span>03</span>
            <p>{t('help.step3')}</p>
          </li>
        </ol>
      </section>

      <div className="help-grid">
        <Card title={t('help.verify')}>
          <p>
            <RichText text={t('help.verifyBody')} />
          </p>
        </Card>

        <Card title={t('help.overwrite')}>
          <p>{t('help.overwriteBody')}</p>
        </Card>

        <Card title={t('help.files')}>
          <p>{t('help.filesBody')}</p>
        </Card>

        <Card title={t('help.manifest')}>
          <p>{t('help.manifestBody')}</p>
        </Card>

        <Card title={t('help.keys')}>
          <dl className="keys-list">
            <div>
              <dt>
                <kbd>{mod}1</kbd>
                <kbd>{mod}2</kbd>
                <kbd>{mod}3</kbd>
              </dt>
              <dd>{t('help.keysNav')}</dd>
            </div>
            <div>
              <dt>
                <kbd>{mod},</kbd>
              </dt>
              <dd>{t('help.keysSettings')}</dd>
            </div>
            <div>
              <dt>
                <kbd>{mod}{enter}</kbd>
              </dt>
              <dd>{t('help.keysStart')}</dd>
            </div>
            <div>
              <dt>
                <kbd>Esc</kbd>
              </dt>
              <dd>{t('help.keysEsc')}</dd>
            </div>
          </dl>
        </Card>

        <Card title={t('help.shortcuts')}>
          <div className="help-faq">
            <section>
              <h3>{t('help.faq1')}</h3>
              <p>{t('help.faq1Body')}</p>
            </section>
            <section>
              <h3>{t('help.faq2')}</h3>
              <p>{t('help.faq2Body')}</p>
            </section>
            <section>
              <h3>{t('help.faq3')}</h3>
              <p>{t('help.faq3Body')}</p>
            </section>
          </div>
        </Card>

        <Card title={t('help.privacy')}>
          <p>{t('help.privacyBody')}</p>
          <div className="row-actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void window.securereel.usage.openPrivacyPolicy().catch(() => undefined)}
            >
              {t('usage.policy')}
            </button>
          </div>
        </Card>

        <Card title={t('help.about')}>
          <dl className="kv help-about">
            <dt>{t('app.name')}</dt>
            <dd>v{appInfo?.version ?? '—'}</dd>
            <dt>{t('help.developer')}</dt>
            <dd>Shanfly 鱼鱼子</dd>
            <dt>{t('help.thanks')}</dt>
            <dd>吉林动画学院电影学院影制系</dd>
            <dt>Electron</dt>
            <dd>{appInfo?.electron ?? '—'}</dd>
            <dt>Chrome</dt>
            <dd>{appInfo?.chrome ?? '—'}</dd>
            <dt>Node</dt>
            <dd>{appInfo?.node ?? '—'}</dd>
            <dt>{t('help.platform')}</dt>
            <dd>
              {appInfo?.platform ?? '—'} / {appInfo?.arch ?? '—'}
            </dd>
            <dt>{t('help.license')}</dt>
            <dd>{t('help.licenseValue')}</dd>
            <dt>{t('help.patent')}</dt>
            <dd>{t('help.patentBody')}</dd>
          </dl>
        </Card>
      </div>
    </div>
  )
}
