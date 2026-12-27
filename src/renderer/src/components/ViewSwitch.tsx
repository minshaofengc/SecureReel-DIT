import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react'
import { NavIcon } from './NavIcon'
import { useI18n } from '../i18n'

/**
 * 视图模式（版式）。
 *
 * 同一份内容，三种排法。它们**不改任何业务数据**，只是同一批 DOM
 * 换一套 CSS —— 所以切换是瞬时的，也不需要主进程参与。
 *
 *   cards   卡片式：主区块 + 两列卡片，分区最清楚。默认，给第一次用的人
 *   compact 紧凑式：列更宽、间距与字号收紧，一屏看得最多。给熟练工
 *   focus   专注式：单列窄栏、字号放大，一次只面对一件事。给现场照着做、
 *           或者投影/教学时用
 *
 * 三档都不是"换皮"：卡片式靠色带分区、紧凑式靠密度、专注式靠留白，
 * 排布逻辑是真的不一样（见 app.css 的「视图模式」一节）。
 */
export type ViewMode = 'cards' | 'compact' | 'focus'

export const VIEW_MODES: ViewMode[] = ['cards', 'compact', 'focus']

const ICONS: Record<ViewMode, string> = {
  cards: 'view-cards',
  compact: 'view-compact',
  focus: 'view-focus'
}

/**
 * 版式菜单。
 *
 * 2026-12-27 之前是顶栏里并排的三枚无文字图标。问题有两个：
 *   ① 卡片 / 紧凑 / 专注 不是通用图标，第一次用的人看不出它们是一组、
 *      更猜不到各自会把页面变成什么样；
 *   ② 三枚按钮常驻，等于把「一个低频的全局版式偏好」提到和设置、帮助
 *      同级的显眼位置。
 * 现在收成一个带文字的菜单按钮：「版式：卡片 ▾」，展开后每档都有一句
 * 说明，选中项打勾。信息没少，反而多了；占的地方少了。
 *
 * 键盘：Enter/空格 展开，方向键在菜单项间移动，Esc 收起并把焦点还给按钮。
 * 点击菜单外部收起。
 */
export function ViewSwitch({
  value,
  onChange
}: {
  value: ViewMode
  onChange: (next: ViewMode) => void
}): ReactNode {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const menuId = useId()

  const close = useCallback((focusTrigger = false): void => {
    setOpen(false)
    if (focusTrigger) triggerRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  // 展开时把焦点放到当前选中的那一项，键盘用户可以立刻用方向键换档
  useEffect(() => {
    if (!open) return
    const index = Math.max(0, VIEW_MODES.indexOf(value))
    itemRefs.current[index]?.focus()
  }, [open, value])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      setOpen(false)
      return
    }
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    event.preventDefault()
    const items = itemRefs.current.filter((item): item is HTMLButtonElement => item !== null)
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    let next = current
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp')
      next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else next = items.length - 1
    items[next]?.focus()
  }

  return (
    <div className="viewmenu" ref={rootRef} onKeyDown={open ? onKeyDown : undefined}>
      <button
        type="button"
        ref={triggerRef}
        className="btn btn-sm viewmenu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={t('view.label')}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="viewmenu__icon" aria-hidden="true">
          <NavIcon name={ICONS[value]} />
        </span>
        <span className="viewmenu__kicker">{t('view.menu')}</span>
        <span className="viewmenu__current">{t(`view.${value}` as never)}</span>
        <span className="viewmenu__caret" aria-hidden="true">
          ▾
        </span>
      </button>

      {open && (
        <div className="viewmenu__panel" id={menuId} role="menu" aria-label={t('view.label')}>
          {VIEW_MODES.map((mode, index) => (
            <button
              key={mode}
              type="button"
              role="menuitemradio"
              aria-checked={mode === value}
              ref={(node) => {
                itemRefs.current[index] = node
              }}
              className="viewmenu__item"
              onClick={() => {
                onChange(mode)
                close(true)
              }}
            >
              <span className="viewmenu__item-icon" aria-hidden="true">
                <NavIcon name={ICONS[mode]} />
              </span>
              <span className="viewmenu__item-text">
                <strong>{t(`view.${mode}` as never)}</strong>
                <small>{t(`view.${mode}Desc` as never)}</small>
              </span>
              <span className="viewmenu__check" aria-hidden="true">
                {mode === value ? '✓' : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
