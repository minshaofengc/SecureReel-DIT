/**
 * 母项目管理页。
 *
 * 一部戏一个母项目（例如《母亲》），拷贝时选它，机型、镜头、主创自动带入。
 * 这一页只改母项目本身；单个拷贝任务的卡号与本次备注在「任务监控」页改。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ProjectDetails } from '@shared/types'
import { emptyProjectDetails } from '@shared/project'
import { humanBytes } from '@shared/format'
import { JobStateBadge, Note, PageHead } from '../components/ui'
import { ProjectInfoFields } from '../components/ProjectInfoFields'
import { PAGE_INDEX } from '../nav'
import { useNav } from '../state/NavState'
import { unwrap, useAppState } from '../state/AppState'
import { useI18n } from '../i18n'

/** 母项目封面上的两位简写：去掉书名号与空白后取前两个字。 */
function monogram(name: string): string {
  const clean = name.replace(/[《》〈〉「」『』\s]/g, '')
  return Array.from(clean).slice(0, 2).join('') || 'P'
}

/** 空态右侧的场记板 / 项目档案示意图（纯装饰）。 */
function ProjectSlate({ mark }: { mark?: string }): ReactNode {
  return (
    <div className="project-slate" aria-hidden="true">
      <div className="project-slate__sheet project-slate__sheet--back" />
      <div className="project-slate__sheet project-slate__sheet--mid" />
      <div className="project-slate__board">
        <div className="project-slate__clap">
          {Array.from({ length: 8 }, (_, index) => (
            <span key={index} />
          ))}
        </div>
        <div className="project-slate__body">
          <span className="project-slate__code">01</span>
          <strong>{mark ?? 'P'}</strong>
          <div className="project-slate__lines">
            <i />
            <i />
            <i />
          </div>
          <div className="project-slate__fields">
            <span />
            <span />
            <span />
          </div>
        </div>
      </div>
    </div>
  )
}

export function ProjectView(): ReactNode {
  const { t } = useI18n()
  const { navigate, focusJob } = useNav()
  const { jobs, parents, refreshParents, refreshJobs, pushToast } = useAppState()

  const [selectedId, setSelectedId] = useState<string | null>(null)
  /**
   * 正在编辑的字段值。
   *
   * 不能直接用 `selected.details`：自动保存是防抖的，全局状态里的母项目
   * 要等落库 + 重新拉取之后才会变。若直接读它，用户敲进去的字会立刻消失。
   */
  const [details, setDetails] = useState<ProjectDetails>(emptyProjectDetails())
  const [nameDraft, setNameDraft] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [savedAt, setSavedAt] = useState<string | null>(null)

  const timerRef = useRef<number | null>(null)
  /** 待落库的修改（含所属母项目 id）：切换母项目前必须先把它发出去。 */
  const pendingRef = useRef<{ id: string; details: ProjectDetails } | null>(null)
  // 已加载过的母项目 id，避免自动保存回写之后又被重新加载覆盖掉正在输入的内容
  const loadedFor = useRef<string | null>(null)
  /** 当前这份 details 是否已经被用户动过（动过就不再被回捞结果替换） */
  const touched = useRef(false)

  const selected = useMemo(
    () => parents.find((project) => project.id === selectedId) ?? null,
    [parents, selectedId]
  )

  useEffect(() => {
    if (selectedId === null && parents.length > 0) setSelectedId(parents[0]?.id ?? null)
    if (selectedId !== null && parents.length > 0 && !parents.some((project) => project.id === selectedId)) {
      setSelectedId(parents[0]?.id ?? null)
    }
  }, [parents, selectedId])

  useEffect(() => {
    if (selected === null) return
    if (loadedFor.current === selected.id) return
    const targetId = selected.id
    // 离开上一个母项目时，把还没到 700ms 的修改立即落库（旧实现会被直接清掉）
    const pending = pendingRef.current
    if (pending !== null && pending.id !== targetId) {
      pendingRef.current = null
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      void (async () => {
        try {
          await unwrap(window.securereel.parents.update(pending.id, { details: pending.details }))
          await refreshParents()
        } catch (error) {
          pushToast('error', error instanceof Error ? error.message : String(error))
        }
      })()
    }
    loadedFor.current = targetId
    touched.current = false
    setDetails(selected.details)
    setNameDraft(selected.name)
    setRenaming(false)
    setSavedAt(selected.updatedAt)

    /*
     * 再问一次"这个母项目该带哪些内容"。
     *
     * 档案里空着的职员与镜头，主进程会从该母项目名下历史任务的快照里补回来 ——
     * 旧版本只把内容存进任务快照、从不写回档案，不补的话这一页看起来像空的，
     * 用户会以为数据丢了。补回来的内容一旦被编辑，就会顺理成章地写回档案。
     *
     * 只在用户还没动过这一页时替换：慢一步回来就盖掉人家正在敲的字，
     * 比不显示更糟。失败就保持档案原样，不影响编辑。
     */
    void (async () => {
      try {
        const recalled = await unwrap(window.securereel.parents.recall(targetId))
        if (loadedFor.current !== targetId || touched.current) return
        setDetails(recalled)
      } catch {
        /* 回捞只是补全，取不到不影响这一页的正常编辑 */
      }
    })()
  }, [selected, refreshParents, pushToast])

  const scheduleSave = useCallback(
    (next: ProjectDetails) => {
      if (selected === null) return
      // 先本地立刻生效，700ms 后再落库：边等拷贝边填信息，不该每次按键都写盘
      loadedFor.current = selected.id
      touched.current = true
      setDetails(next)
      const ownerId = selected.id
      pendingRef.current = { id: ownerId, details: next }
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        void (async () => {
          if (pendingRef.current?.id === ownerId) pendingRef.current = null
          try {
            const saved = await unwrap(window.securereel.parents.update(ownerId, { details: next }))
            setSavedAt(saved.updatedAt)
            // 让全局列表跟上，否则切走再切回来会看到旧内容
            await refreshParents()
          } catch (error) {
            pushToast('error', error instanceof Error ? error.message : String(error))
          }
        })()
      }, 700)
    },
    [pushToast, refreshParents, selected]
  )

  const createParent = useCallback(async () => {
    const name = newName.trim()
    if (name === '') return
    try {
      const created = await unwrap(window.securereel.parents.create(name, emptyProjectDetails()))
      await refreshParents()
      setSelectedId(created.id)
      setNewName('')
      setNewOpen(false)
      pushToast('success', t('parent.created'))
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [newName, pushToast, refreshParents, t])

  const rename = useCallback(async () => {
    if (selected === null) return
    const name = nameDraft.trim()
    if (name === '' || name === selected.name) {
      setRenaming(false)
      setNameDraft(selected.name)
      return
    }
    try {
      await unwrap(window.securereel.parents.update(selected.id, { name }))
      await refreshParents()
      // 报告里存的是母项目名的快照，改名后要让它跟上（已生成的旧报告不受影响）
      await refreshJobs()
      setRenaming(false)
      pushToast('success', t('parent.updated'))
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [nameDraft, pushToast, refreshJobs, refreshParents, selected, t])

  const remove = useCallback(async () => {
    if (selected === null) return
    const affected = jobs.filter((job) => job.parentProjectId === selected.id).length
    const warning = t('parent.removeWarning', { count: affected })
    if (!window.confirm(`${t('parent.removeConfirm')}\n\n${warning}`)) return
    try {
      await unwrap(window.securereel.parents.remove(selected.id))
      loadedFor.current = null
      setSelectedId(null)
      await refreshParents()
      await refreshJobs()
      pushToast('success', t('parent.deleted'))
    } catch (error) {
      pushToast('error', error instanceof Error ? error.message : String(error))
    }
  }, [jobs, pushToast, refreshJobs, refreshParents, selected, t])

  const jobCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const job of jobs) {
      if (job.parentProjectId === null) continue
      counts.set(job.parentProjectId, (counts.get(job.parentProjectId) ?? 0) + 1)
    }
    return counts
  }, [jobs])

  const childJobs = useMemo(
    () => (selected === null ? [] : jobs.filter((job) => job.parentProjectId === selected.id)),
    [jobs, selected]
  )

  const newForm = (
    <>
      <input
        className="input"
        autoFocus
        value={newName}
        placeholder={t('copy.parentNamePlaceholder')}
        aria-label={t('parent.create')}
        onChange={(event) => setNewName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void createParent()
          if (event.key === 'Escape') {
            setNewOpen(false)
            setNewName('')
          }
        }}
      />
      <div className="row-actions">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={newName.trim() === ''}
          onClick={() => void createParent()}
        >
          {t('copy.parentCreateConfirm')}
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            setNewOpen(false)
            setNewName('')
          }}
        >
          {t('common.cancel')}
        </button>
      </div>
    </>
  )

  return (
    <div className="page page--project">
      <PageHead
        index={PAGE_INDEX.project}
        kicker={t('nav.project')}
        title={t('parent.title')}
        subtitle={t('parent.subtitle')}
      />

      {parents.length === 0 ? (
        <section className="project-hero" aria-label={t('parent.pick')}>
          <div className="project-hero__copy">
            <div className="project-hero__eyebrow">
              <span className="copy-step">01</span>
              <span>{t('parent.title')}</span>
            </div>
            <h2>{t('parent.empty')}</h2>
            <p>{t('parent.emptyBody')}</p>
            {newOpen ? (
              <div className="project-new-form" aria-label={t('parent.create')}>
                {newForm}
              </div>
            ) : (
              <button type="button" className="btn btn-primary btn--xl" onClick={() => setNewOpen(true)}>
                + {t('parent.create')}
                <span className="hero__arrow" aria-hidden="true">→</span>
              </button>
            )}
          </div>
          <div className="project-hero__art">
            <ProjectSlate />
          </div>
        </section>
      ) : (
        <div className="project-board">
          <aside className="project-rail" aria-label={t('parent.pick')}>
            <header className="project-rail__head">
              <div className="project-rail__title">
                <span className="copy-step">01</span>
                <h3>{t('parent.pick')}</h3>
              </div>
              <span className="project-rail__count">{t('parent.count', { count: parents.length })}</span>
            </header>

            <div className="project-rail__list">
              {parents.map((project) => {
                const active = project.id === selectedId
                const count = jobCounts.get(project.id) ?? 0
                return (
                  <button
                    key={project.id}
                    type="button"
                    className="project-tab"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => setSelectedId(project.id)}
                  >
                    <span className="project-tab__mark" aria-hidden="true">{monogram(project.name)}</span>
                    <span className="project-tab__text">
                      <strong>{project.name}</strong>
                      <small>
                        {project.details.camera || t('parent.noCamera')} · {count} {t('parent.jobsSuffix')}
                      </small>
                    </span>
                    <span className="project-tab__arrow" aria-hidden="true">→</span>
                  </button>
                )
              })}
            </div>

            {newOpen ? (
              <div className="project-rail__new project-rail__new--open">{newForm}</div>
            ) : (
              <button type="button" className="project-rail__new" onClick={() => setNewOpen(true)}>
                <span aria-hidden="true">+</span>
                {t('parent.create')}
              </button>
            )}
          </aside>

          <section className="project-sheet" aria-label={t('parent.details')}>
            {selected === null ? (
              <div className="project-sheet__blank faint">{t('parent.noSelection')}</div>
            ) : (
              <>
                <header className="project-cover">
                  <div className="project-cover__main">
                    <div className="project-cover__eyebrow">
                      <span className="copy-step">02</span>
                      <span>{t('parent.details')}</span>
                    </div>
                    {renaming ? (
                      <div className="project-cover__rename">
                        <input
                          className="input"
                          autoFocus
                          value={nameDraft}
                          aria-label={t('parent.rename')}
                          onChange={(event) => setNameDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') void rename()
                            if (event.key === 'Escape') {
                              setRenaming(false)
                              setNameDraft(selected.name)
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={nameDraft.trim() === ''}
                          onClick={() => void rename()}
                        >
                          {t('common.save')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => {
                            setRenaming(false)
                            setNameDraft(selected.name)
                          }}
                        >
                          {t('common.cancel')}
                        </button>
                      </div>
                    ) : (
                      <h2 className="project-cover__name">{selected.name}</h2>
                    )}
                    <div className="project-cover__facts">
                      <div>
                        <span>{t('project.camera')}</span>
                        <strong>{details.camera === '' ? '—' : details.camera}</strong>
                      </div>
                      <div>
                        <span>{t('project.lenses')}</span>
                        <strong>{details.lenses.length}</strong>
                      </div>
                      <div>
                        <span>{t('project.crew')}</span>
                        <strong>{details.crew.length}</strong>
                      </div>
                      <div>
                        <span>{t('parent.jobs')}</span>
                        <strong>{childJobs.length}</strong>
                      </div>
                    </div>
                  </div>

                  <div className="project-cover__side">
                    <div className="project-cover__stamp" aria-hidden="true">
                      <span className="project-cover__perfs" />
                      <strong>{monogram(selected.name)}</strong>
                    </div>
                    {!renaming && (
                      <div className="project-cover__acts">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setNameDraft(selected.name)
                            setRenaming(true)
                          }}
                        >
                          {t('parent.rename')}
                        </button>
                        <button type="button" className="btn btn-sm btn-ghost btn-danger" onClick={() => void remove()}>
                          {t('parent.remove')}
                        </button>
                      </div>
                    )}
                  </div>
                </header>

                <div className="project-sheet__grid">
                  <div className="project-form">
                    <div className="project-form__head">
                      <div>
                        <h4>{t('parent.details')}</h4>
                        <p>{t('p1.projectScope')}</p>
                      </div>
                      <span className="project-save">{savedAt === null ? t('project.autosave') : t('common.saved')}</span>
                    </div>
                    <ProjectInfoFields
                      value={details}
                      sections={['basic', 'lenses', 'crew', 'notes']}
                      collapsedSections={['lenses', 'crew', 'notes']}
                      // 拍摄日不在这里：它属于"这一次拷贝"，拷贝页每次都重置成当天。
                      // 留一个拷贝页根本不读的字段，比不显示更让人困惑。
                      showShootDay={false}
                      onChange={(next) => scheduleSave(next)}
                    />
                    <Note>{t('parent.snapshotHint')}</Note>
                  </div>

                  <aside className="project-jobs" aria-label={t('parent.jobs')}>
                    <div className="project-jobs__head">
                      <div className="project-jobs__title">
                        <span className="copy-step">03</span>
                        <h4>{t('parent.jobs')}</h4>
                      </div>
                      <span className="project-jobs__count">{childJobs.length}</span>
                    </div>
                    {childJobs.length === 0 ? (
                      <div className="project-jobs__empty">
                        <p>{t('parent.noJobs')}</p>
                        <button type="button" className="btn btn-sm" onClick={() => navigate('copy')}>
                          {t('ops.newJob')}
                          <span aria-hidden="true">→</span>
                        </button>
                      </div>
                    ) : (
                      <div className="project-jobs__list">
                        {childJobs.map((job) => {
                          const ratio =
                            job.totalFiles > 0 ? Math.min(100, Math.round((job.filesDone / job.totalFiles) * 100)) : 0
                          return (
                            <button
                              key={job.id}
                              type="button"
                              className="project-job"
                              onClick={() => focusJob(job.id)}
                            >
                              <span className="project-job__top">
                                <strong>{job.name}</strong>
                                <JobStateBadge state={job.state} />
                              </span>
                              <span className="project-job__meta">
                                <span>{humanBytes(job.bytesDone)}</span>
                                <span>{job.filesDone} / {job.totalFiles}</span>
                              </span>
                              <span className="project-job__track" aria-hidden="true">
                                <i style={{ width: `${ratio}%` }} data-state={job.state} />
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </aside>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
