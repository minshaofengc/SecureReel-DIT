import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AppStateProvider, unwrap, useAppState } from './state/AppState'
import { NavProvider, useNav } from './state/NavState'
import { I18nProvider, useI18n } from './i18n'
import { applyPlatform, applySkin, applyTheme, syncNativeTitleBar, useResolvedMode } from './theme'
import { HomeView } from './views/HomeView'
import { CopyView } from './views/CopyView'
import { QueueView } from './views/QueueView'
import { ReportsView } from './views/ReportsView'
import { HdeView } from './views/HdeView'
import { ProjectView } from './views/ProjectView'
import { SettingsView } from './views/SettingsView'
import { HelpView } from './views/HelpView'
import { NavIcon } from './components/NavIcon'
import { UpdateBanner } from './components/UpdateBanner'
import { ViewSwitch, type ViewMode } from './components/ViewSwitch'
import { BrandMark } from './components/BrandMark'
import { PAGE_ICON, TOOL_PAGES, type Page } from './nav'

/** 顶栏里直接可点的页面，顺序 = 一天的活：建任务 → 盯监控 → 交报告。 */
const NAV_PAGES: Page[] = ['home', 'copy', 'hde', 'project', 'queue', 'reports']

/**
 * 视图模式。它是**界面偏好**，走 kv 不走 Settings
 * （加 Settings 字段要同时动 zod schema、默认值、老库迁移三处，
 * 为一条"界面长什么样"的偏好不值得）。
 */
const VIEW_MODE_KEY = 'ui.viewMode'

function parseViewMode(raw: string | null): ViewMode {
  return raw === 'compact' || raw === 'focus' || raw === 'cards' ? raw : 'cards'
}

function Shell(): ReactNode {
  const { t } = useI18n()
  const { settings, jobs, toasts, appInfo, dismissToast, recovered, dismissRecovered } = useAppState()
  const { page, navigate } = useNav()

  /**
   * 视图模式。
   *
   * 初始值就用默认的 `cards` —— 它只影响版式，不影响任何测量，
   * 读回来之后再切过去不会看到布局跳动。
   */
  const [viewMode, setViewMode] = useState<ViewMode>('cards')

  /*
   * 切页时把内容区滚回顶部。
   *
   * 以前页面是同一棵 DOM 里换子节点，滚动位置会留在上一页的偏移上：
   * 从长设置页跳到拷贝页，第一眼看到的可能是页面中段 —— 现场会以为
   * "页面没打开"。这里显式归零，同时配合 .view 的入场动画。
   */
  const mainRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [page])

  useEffect(() => {
    let cancelled = false
    void (async (): Promise<void> => {
      try {
        const view = await unwrap(window.securereel.kv.get(VIEW_MODE_KEY))
        if (cancelled) return
        setViewMode(parseViewMode(view))
      } catch {
        // 读不到就按默认渲染：界面偏好没读出来，不该影响干活
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /*
   * 全局快捷键（帮助页「键盘快捷键」一张卡里列出的就是这几条）：
   *   ⌘/Ctrl+1 / 2 / 3 —— 切到 建任务 / 监控 / 交付 三个阶段的首页
   *   ⌘/Ctrl+,         —— 打开设置
   * 拷贝页的 ⌘/Ctrl+↵（创建并开始）由 CopyView 自己监听：它要知道按钮能不能点。
   * 事件挂在 window 上、component 卸载即移除；不依赖主进程菜单。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key === '1' || event.key === '2' || event.key === '3') {
        event.preventDefault()
        navigate(event.key === '1' ? 'home' : event.key === '2' ? 'queue' : 'reports')
        return
      }
      if (event.key === ',') {
        event.preventDefault()
        navigate('settings')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigate])

  const changeView = (next: ViewMode): void => {
    setViewMode(next)
    void window.securereel.kv.set(VIEW_MODE_KEY, next).catch(() => undefined)
  }

  // 平台标记先挂上：CSS 里 `[data-platform='windows']` 的规则（标题栏留白、
  // 拖拽条）依赖它，晚一步就会出现一帧的布局跳变。
  useEffect(() => {
    applyPlatform(appInfo?.platform)
  }, [appInfo?.platform])

  /*
   * 外观：明暗（themeMode）+ 配色皮肤（themeId），两者都在设置页的「外观」卡里选。
   * 明暗先按 themeMode 解析（system 跟随系统，light / dark 直取），再挂皮肤标记。
   */
  const resolvedMode = useResolvedMode(settings.themeMode)
  useEffect(() => {
    applyTheme(settings.themeId, resolvedMode)
    applySkin(settings.themeId)
    // 主题换了要顺手把 Windows 标题栏按钮区的颜色也换掉。
    const frame = requestAnimationFrame(() => syncNativeTitleBar(appInfo?.platform))
    return () => cancelAnimationFrame(frame)
  }, [settings.themeId, resolvedMode, appInfo?.platform])

  const runningCount = jobs.filter((job) => job.state === 'running' || job.state === 'queued').length
  const showRecovery = recovered.length > 0 && page !== 'queue'

  return (
    <div className="shell" data-view={viewMode}>
      {/*
       * 顶栏（2.0.14）：一行放完。品牌 + 六个落地页 + 版式 / 设置 / 帮助。
       * 之前分两行（三段 + 段内子标签），切段时高一行矮一行，还多一层要记；
       * 现在每个页面都直接点得到。
       */}
      <header className="topbar">
        <div className="topbar__brand">
          <BrandMark />
          <span className="topbar__name">
            SecureReel <em>DIT</em>
          </span>
        </div>

        <nav className="navtabs" aria-label={t('seg.label')}>
          {NAV_PAGES.map((item) => (
            <button
              key={item}
              type="button"
              className="navtab"
              data-page={item}
              aria-current={page === item ? 'page' : undefined}
              onClick={() => navigate(item)}
            >
              {t(`nav.${item}` as never)}
            </button>
          ))}
        </nav>

        <div className="topbar__right">
          {runningCount > 0 && (
            <span className="pill pill--run">
              <span className="pill__led" aria-hidden="true" />
              {t('top.running')} · {runningCount}
            </span>
          )}
          <div className="topbar__viewmode">
            <ViewSwitch value={viewMode} onChange={changeView} />
          </div>
          {TOOL_PAGES.map((tool) => (
            <button
              key={tool}
              type="button"
              className="iconbtn"
              data-page={tool}
              title={t(`nav.${tool}` as never)}
              aria-label={t(`nav.${tool}` as never)}
              aria-current={page === tool ? 'page' : undefined}
              onClick={() => navigate(tool)}
            >
              <NavIcon name={PAGE_ICON[tool]} />
            </button>
          ))}
        </div>
      </header>

      {/*
       * 新版本提示。只在主进程判定"该提醒"时出现（7 天一次），
       * 关掉「自动检查更新」后这里完全不发请求。
       */}
      <UpdateBanner />

      {/*
       * data-page 不是给 JS 读的，是给 CSS 读的：拷贝页有吸底操作条，
       * 右下角停靠区（.dock）要为它让位（见 app.css）。
       */}
      <main className="main" data-page={page} ref={mainRef}>
        {/*
         * key={page} 让每次切页都是一次新的入场，而不是同一棵树改内容。
         * CSS 在 polish.css 里：非拷贝页淡入 + 6px 上浮，拷贝页只淡入
         * （固定吸底操作条不能被 transform 的包含块影响）。
         */}
        <div className="view" key={page}>
          {page === 'home' && <HomeView />}
          {page === 'copy' && <CopyView />}
          {page === 'queue' && <QueueView />}
          {page === 'reports' && <ReportsView />}
          {page === 'hde' && <HdeView />}
          {page === 'project' && <ProjectView />}
          {page === 'settings' && <SettingsView />}
          {page === 'help' && <HelpView />}
        </div>
      </main>

      {/*
       * 右下角停靠区：恢复提示与临时 Toast 叠成一列。
       * （视图切换器已于 2026-12-27 收进顶栏的「版式」菜单，不再占这里。）
       */}
      <div className="dock">
        {showRecovery && (
          <div className="toast warn">
            <strong>{t('queue.recovered')}</strong>
            <div className="faint" style={{ marginTop: 4 }}>
              {t('queue.recoveredHint')}
            </div>
            <div className="row-actions" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-sm" onClick={() => navigate('queue')}>
                {t('nav.queue')}
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={dismissRecovered}>
                {t('queue.dismiss')}
              </button>
            </div>
          </div>
        )}

        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast ${toast.level === 'success' ? 'ok' : toast.level}`}
            role="status"
            onClick={() => dismissToast(toast.id)}
          >
            {toast.message}
          </div>
        ))}

      </div>
    </div>
  )
}

/**
 * 语言来自主进程的设置。依赖方向：设置 → 语言 → 界面，
 * 因此 I18nProvider 必须嵌在 AppStateProvider 里面。
 */
function LocalizedShell(): ReactNode {
  const { settings } = useAppState()
  return (
    <I18nProvider language={settings.language}>
      <NavProvider>
        <Shell />
      </NavProvider>
    </I18nProvider>
  )
}

export function App(): ReactNode {
  return (
    <AppStateProvider>
      <LocalizedShell />
    </AppStateProvider>
  )
}
