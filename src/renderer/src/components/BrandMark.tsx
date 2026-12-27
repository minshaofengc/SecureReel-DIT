import type { ReactNode } from 'react'
import logoUrl from '../assets/logo-128.png'

/**
 * 顶栏品牌标 —— 官方 logo（四盘位 DIT 拷卡箱：深色机身、青/粉指示灯、米白圆角底板）。
 *
 * 原始 1024×1024 文件就是安装包图标 `build/icon.png`，也是工作区
 * `04-AI 协作/品牌/logo-1024.png` 里记下的那枚；顶栏用它的 128px 版本，
 * 透明底，深浅两套主题都直接放。
 */
export function BrandMark(): ReactNode {
  return (
    <img
      className="brandmark"
      src={logoUrl}
      width={28}
      height={28}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  )
}
