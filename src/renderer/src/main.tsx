import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles/tokens.css'
import './styles/app.css'
/*
 * 2026-10-05 第五次改（方案 E）新增的两份。
 *
 * ⚠️ **顺序有意义**：它们在 app.css 之后，同权重规则以它们为准 ——
 * 外壳从"左侧栏"换成"顶部三段导航"、工作台与监控页改用行式分区，
 * 都是靠这个顺序覆盖掉 app.css 里的旧规则。
 * 排到 app.css 前面会静默失效（表现为"新样式没生效"）。
 */
import './styles/shell.css'
import './styles/workbench.css'
import './styles/monitor.css'
import './styles/operations.css'
/*
 * 2026-11-25 新增的收尾层：环境光、面板高光、页面切换与全局微动效。
 * 必须保持在最后 —— 它覆盖前五份文件里的基础规则。
 */
import './styles/polish.css'
/*
 * 2.0.14「暗房」视觉层：暖炭 + 琥珀、一号大字、一行导航。必须排最后。
 */
import './styles/redesign.css'
/*
 * 2.0.16 页面精修层：工作台、HDE、母项目、监控、报告的版式与视觉。
 * 它覆盖 redesign.css 里的同名页级规则，必须继续排在最后。
 */
import './styles/studio.css'

const container = document.getElementById('root')
if (container === null) {
  throw new Error('找不到 #root 挂载点')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
