'use client'

/**
 * 어드민 > 규정 관리
 * - 상설 규정 섹션(제목·본문·시행일·순서·노출) 편집
 * - 개정 이력(의결일·의결 기구·내용·시행일) 편집
 * 저장은 Server Action(ADMIN 이상)으로만, 공개 페이지 /regulations 는 저장 시 revalidate
 */

import { useState, useEffect, useCallback, useMemo } from 'react'
import { Plus, Pencil, Trash2, ExternalLink } from 'lucide-react'
import RichTextEditor from '@/components/ui/RichTextEditor'
import { Badge } from '@/components/common/Badge'
import { Modal } from '@/components/common/Modal'
import { Switch } from '@/components/common/Switch'
import { Toast, AlertDialog, ConfirmDialog } from '@/components/common/AlertDialog'
import { LoadingOverlay } from '@/components/common/LoadingOverlay'
import {
  getRegulationsAdmin,
  createRegulation,
  updateRegulation,
  deleteRegulation,
  getRegulationRevisionsAdmin,
  createRegulationRevision,
  updateRegulationRevision,
  deleteRegulationRevision,
} from '@/lib/regulations/actions'
import { formatRegulationDateShort } from '@/lib/regulations/format'
import type { Regulation, RegulationRevision, RegulationRevisionInput } from '@/lib/regulations/types'

const DISPLAY_ORDER_STEP = 10

/** 섹션 편집 폼 — key 는 신규일 때만 입력 */
interface RegulationForm {
  key: string
  title: string
  body_html: string
  effective_from: string
  display_order: number
  is_active: boolean
  show_on_tournament: boolean
}

const EMPTY_REGULATION_FORM: RegulationForm = {
  key: '',
  title: '',
  body_html: '',
  effective_from: '',
  display_order: DISPLAY_ORDER_STEP,
  is_active: true,
  show_on_tournament: true,
}

interface RevisionForm {
  regulation_id: string
  decided_at: string
  decided_by: string
  content: string
  effective_from: string
  display_order: number
}

const EMPTY_REVISION_FORM: RevisionForm = {
  regulation_id: '',
  decided_at: '',
  decided_by: '',
  content: '',
  effective_from: '',
  display_order: 0,
}

type DeleteTarget = { kind: 'regulation' | 'revision'; id: string } | null

export default function AdminRegulationsPage() {
  const [regulations, setRegulations] = useState<Regulation[]>([])
  const [revisions, setRevisions] = useState<RegulationRevision[]>([])
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)

  // 섹션 모달
  const [regModalOpen, setRegModalOpen] = useState(false)
  const [editingReg, setEditingReg] = useState<Regulation | null>(null)
  const [regForm, setRegForm] = useState<RegulationForm>(EMPTY_REGULATION_FORM)

  // 이력 모달
  const [revModalOpen, setRevModalOpen] = useState(false)
  const [editingRev, setEditingRev] = useState<RegulationRevision | null>(null)
  const [revForm, setRevForm] = useState<RevisionForm>(EMPTY_REVISION_FORM)

  // 다이얼로그
  const [toast, setToast] = useState({ isOpen: false, message: '', type: 'success' as const })
  const [alert, setAlert] = useState({ isOpen: false, message: '', type: 'error' as const })
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>(null)

  const regulationTitleById = useMemo(
    () => Object.fromEntries(regulations.map((r) => [r.id, r.title])),
    [regulations],
  )

  const showError = (message: string) => setAlert({ isOpen: true, message, type: 'error' })
  const showSuccess = (message: string) => setToast({ isOpen: true, message, type: 'success' })

  const loadAll = useCallback(async () => {
    const [regResult, revResult] = await Promise.all([getRegulationsAdmin(), getRegulationRevisionsAdmin()])
    if (regResult.error) showError(regResult.error)
    if (revResult.error) showError(revResult.error)
    setRegulations(regResult.data ?? [])
    setRevisions(revResult.data ?? [])
    setLoading(false)
  }, [])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  // ── 섹션 ──────────────────────────────────────────────────

  const openNewRegulation = () => {
    const maxOrder = regulations.reduce((max, r) => Math.max(max, r.display_order), 0)
    setEditingReg(null)
    setRegForm({ ...EMPTY_REGULATION_FORM, display_order: maxOrder + DISPLAY_ORDER_STEP })
    setRegModalOpen(true)
  }

  const openEditRegulation = (reg: Regulation) => {
    setEditingReg(reg)
    setRegForm({
      key: reg.key,
      title: reg.title,
      body_html: reg.body_html,
      effective_from: reg.effective_from ?? '',
      display_order: reg.display_order,
      is_active: reg.is_active,
      show_on_tournament: reg.show_on_tournament,
    })
    setRegModalOpen(true)
  }

  const handleSaveRegulation = async () => {
    if (!regForm.title.trim()) {
      showError('제목을 입력해주세요.')
      return
    }
    setActionLoading(true)
    const input = {
      title: regForm.title,
      body_html: regForm.body_html,
      effective_from: regForm.effective_from || null,
      display_order: regForm.display_order,
      is_active: regForm.is_active,
      show_on_tournament: regForm.show_on_tournament,
    }
    const result = editingReg
      ? await updateRegulation(editingReg.id, input)
      : await createRegulation(regForm.key, input)
    setActionLoading(false)

    if (result.error) {
      showError(result.error)
      return
    }
    setRegModalOpen(false)
    showSuccess(editingReg ? '규정을 수정했습니다.' : '규정을 추가했습니다.')
    await loadAll()
  }

  /** 목록에서 바로 토글 — 낙관적 갱신 후 실패 시 되돌림 */
  const handleToggle = async (reg: Regulation, field: 'is_active' | 'show_on_tournament', value: boolean) => {
    setRegulations((prev) => prev.map((r) => (r.id === reg.id ? { ...r, [field]: value } : r)))
    const result = await updateRegulation(reg.id, { [field]: value })
    if (result.error) {
      setRegulations((prev) => prev.map((r) => (r.id === reg.id ? { ...r, [field]: !value } : r)))
      showError(result.error)
    }
  }

  // ── 이력 ──────────────────────────────────────────────────

  const openNewRevision = () => {
    setEditingRev(null)
    setRevForm({ ...EMPTY_REVISION_FORM, display_order: revisions.length + 1 })
    setRevModalOpen(true)
  }

  const openEditRevision = (rev: RegulationRevision) => {
    setEditingRev(rev)
    setRevForm({
      regulation_id: rev.regulation_id ?? '',
      decided_at: rev.decided_at,
      decided_by: rev.decided_by,
      content: rev.content,
      effective_from: rev.effective_from ?? '',
      display_order: rev.display_order,
    })
    setRevModalOpen(true)
  }

  const handleSaveRevision = async () => {
    if (!revForm.decided_at) {
      showError('의결일을 입력해주세요.')
      return
    }
    if (!revForm.decided_by.trim()) {
      showError('의결 기구를 입력해주세요.')
      return
    }
    if (!revForm.content.trim()) {
      showError('내용을 입력해주세요.')
      return
    }
    setActionLoading(true)
    const input: RegulationRevisionInput = {
      regulation_id: revForm.regulation_id || null,
      decided_at: revForm.decided_at,
      decided_by: revForm.decided_by,
      content: revForm.content,
      effective_from: revForm.effective_from || null,
      display_order: revForm.display_order,
    }
    const result = editingRev
      ? await updateRegulationRevision(editingRev.id, input)
      : await createRegulationRevision(input)
    setActionLoading(false)

    if (result.error) {
      showError(result.error)
      return
    }
    setRevModalOpen(false)
    showSuccess(editingRev ? '개정 이력을 수정했습니다.' : '개정 이력을 추가했습니다.')
    await loadAll()
  }

  // ── 삭제 ──────────────────────────────────────────────────

  const handleDelete = async () => {
    if (!deleteTarget) return
    setActionLoading(true)
    const result =
      deleteTarget.kind === 'regulation'
        ? await deleteRegulation(deleteTarget.id)
        : await deleteRegulationRevision(deleteTarget.id)
    setActionLoading(false)
    setDeleteTarget(null)

    if (result.error) {
      showError(result.error)
      return
    }
    showSuccess('삭제했습니다.')
    await loadAll()
  }

  if (loading) {
    return <LoadingOverlay message="규정을 불러오는 중..." />
  }

  return (
    <>
      {actionLoading && <LoadingOverlay message="저장 중..." />}

      {/* 헤더 */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-(--text-primary)">규정 관리</h1>
          <p className="text-sm text-(--text-muted) mt-1">
            협회 공통 대회 운영 규정입니다. 대회 상세 페이지·요강 PDF·공개 규정 페이지에 같은 내용이 표시됩니다.
          </p>
        </div>
        <div className="flex gap-2">
          <a
            href="/regulations"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg bg-(--bg-secondary) text-(--text-secondary) hover:text-(--text-primary) transition-colors"
          >
            <ExternalLink className="w-4 h-4" aria-hidden="true" />
            공개 페이지
          </a>
          <button
            type="button"
            onClick={openNewRegulation}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg bg-emerald-500 text-white hover:bg-emerald-600 transition-colors"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            섹션 추가
          </button>
        </div>
      </div>

      {/* 섹션 목록 */}
      <section aria-labelledby="sections-heading" className="mb-10">
        <h2 id="sections-heading" className="sr-only">규정 섹션</h2>
        {regulations.length === 0 ? (
          <p className="rounded-xl p-8 text-center text-sm bg-(--bg-card) text-(--text-muted)">
            등록된 규정이 없습니다. 마이그레이션 66_regulations.sql 을 적용하면 초기 데이터가 들어갑니다.
          </p>
        ) : (
          <ul className="space-y-3">
            {regulations.map((reg) => {
              const activeLabelId = `active-${reg.id}`
              const showLabelId = `show-${reg.id}`
              return (
                <li
                  key={reg.id}
                  className="rounded-xl p-4 md:p-5 bg-(--bg-secondary) border border-(--border-color)"
                >
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <h3 className="text-base font-bold text-(--text-primary)">{reg.title}</h3>
                        <Badge variant="secondary">{reg.key}</Badge>
                        {!reg.is_active && <Badge variant="danger">비활성</Badge>}
                      </div>
                      <p className="text-xs text-(--text-muted)">
                        순서 {reg.display_order} · 시행 {formatRegulationDateShort(reg.effective_from)} · 수정{' '}
                        {formatRegulationDateShort(reg.updated_at)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-(--text-secondary)">
                      <div className="flex items-center gap-2">
                        <span id={activeLabelId}>공개</span>
                        <Switch
                          checked={reg.is_active}
                          onChange={(v) => handleToggle(reg, 'is_active', v)}
                          aria-labelledby={activeLabelId}
                          variant="success"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span id={showLabelId}>대회 페이지·PDF 노출</span>
                        <Switch
                          checked={reg.show_on_tournament}
                          onChange={(v) => handleToggle(reg, 'show_on_tournament', v)}
                          aria-labelledby={showLabelId}
                        />
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditRegulation(reg)}
                          aria-label={`${reg.title} 수정`}
                          className="p-2 rounded-lg hover:bg-(--bg-card) transition-colors"
                        >
                          <Pencil className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ kind: 'regulation', id: reg.id })}
                          aria-label={`${reg.title} 삭제`}
                          className="p-2 rounded-lg hover:bg-(--bg-card) text-(--color-danger) transition-colors"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* 개정 이력 */}
      <section aria-labelledby="revisions-heading">
        <div className="flex items-center justify-between gap-4 mb-3">
          <h2 id="revisions-heading" className="text-lg font-bold text-(--text-primary)">개정 이력</h2>
          <button
            type="button"
            onClick={openNewRevision}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm rounded-lg bg-(--bg-secondary) text-(--text-primary) hover:bg-(--bg-card) transition-colors"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            이력 추가
          </button>
        </div>

        {revisions.length === 0 ? (
          <p className="rounded-xl p-6 text-center text-sm bg-(--bg-card) text-(--text-muted)">등록된 개정 이력이 없습니다.</p>
        ) : (
          <div className="rounded-xl overflow-x-auto bg-(--bg-secondary) border border-(--border-color)">
            <table className="w-full text-sm min-w-[640px]">
              <caption className="sr-only">개정 이력 목록</caption>
              <thead>
                <tr className="bg-(--bg-card) text-(--text-muted)">
                  <th scope="col" className="text-left font-medium px-4 py-3 whitespace-nowrap">의결일</th>
                  <th scope="col" className="text-left font-medium px-4 py-3 whitespace-nowrap">의결 기구</th>
                  <th scope="col" className="text-left font-medium px-4 py-3">내용</th>
                  <th scope="col" className="text-left font-medium px-4 py-3 whitespace-nowrap">시행일</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">관리</span></th>
                </tr>
              </thead>
              <tbody className="text-(--text-primary)">
                {revisions.map((rev) => (
                  <tr key={rev.id} className="border-t border-(--border-color)">
                    <td className="px-4 py-3 whitespace-nowrap align-top tabular-nums">{formatRegulationDateShort(rev.decided_at)}</td>
                    <td className="px-4 py-3 whitespace-nowrap align-top">{rev.decided_by}</td>
                    <td className="px-4 py-3 align-top">
                      <p>{rev.content}</p>
                      {rev.regulation_id && regulationTitleById[rev.regulation_id] && (
                        <p className="mt-1 text-xs text-(--text-muted)">관련 섹션: {regulationTitleById[rev.regulation_id]}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap align-top tabular-nums">{formatRegulationDateShort(rev.effective_from)}</td>
                    <td className="px-4 py-3 whitespace-nowrap align-top">
                      <div className="flex items-center gap-1 justify-end">
                        <button
                          type="button"
                          onClick={() => openEditRevision(rev)}
                          aria-label="개정 이력 수정"
                          className="p-2 rounded-lg hover:bg-(--bg-card) transition-colors"
                        >
                          <Pencil className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget({ kind: 'revision', id: rev.id })}
                          aria-label="개정 이력 삭제"
                          className="p-2 rounded-lg hover:bg-(--bg-card) text-(--color-danger) transition-colors"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 섹션 편집 모달 */}
      <Modal
        isOpen={regModalOpen}
        onClose={() => setRegModalOpen(false)}
        title={editingReg ? '규정 수정' : '규정 섹션 추가'}
        description={editingReg ? `${editingReg.title} 섹션을 수정합니다` : '새 규정 섹션을 추가합니다'}
        size="2xl"
        closeOnOverlayClick={false}
      >
        <Modal.Body>
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="reg-key" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  key {editingReg ? '(변경 불가)' : ''}
                </label>
                <input
                  id="reg-key"
                  value={regForm.key}
                  onChange={(e) => setRegForm({ ...regForm, key: e.target.value.toUpperCase() })}
                  disabled={!!editingReg}
                  placeholder="예: DRESS_CODE"
                  className="input-field text-sm w-full disabled:opacity-60"
                />
                {!editingReg && (
                  <p className="text-xs text-(--text-muted) mt-1">영문 대문자·숫자·밑줄. 코드에서 섹션을 참조할 때 씁니다.</p>
                )}
              </div>
              <div>
                <label htmlFor="reg-effective" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  시행일
                </label>
                <input
                  id="reg-effective"
                  type="date"
                  value={regForm.effective_from}
                  onChange={(e) => setRegForm({ ...regForm, effective_from: e.target.value })}
                  className="input-field text-sm w-full"
                />
              </div>
            </div>

            <div>
              <label htmlFor="reg-title" className="block text-sm font-medium mb-1 text-(--text-primary)">
                제목
              </label>
              <input
                id="reg-title"
                value={regForm.title}
                onChange={(e) => setRegForm({ ...regForm, title: e.target.value })}
                maxLength={100}
                className="input-field text-sm w-full"
              />
            </div>

            <div>
              <p id="reg-body-label" className="block text-sm font-medium mb-1 text-(--text-primary)">본문</p>
              <div aria-labelledby="reg-body-label">
                <RichTextEditor
                  value={regForm.body_html}
                  onChange={(html) => setRegForm((prev) => ({ ...prev, body_html: html }))}
                  placeholder="규정 본문을 입력하세요. 소제목은 제목3(H3)을 권장합니다."
                  maxHeight="50vh"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
              <div>
                <label htmlFor="reg-order" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  표시 순서
                </label>
                <input
                  id="reg-order"
                  type="number"
                  step={1}
                  value={regForm.display_order}
                  onChange={(e) => setRegForm({ ...regForm, display_order: Number(e.target.value) })}
                  className="input-field text-sm w-full"
                />
              </div>
              <div className="flex items-center gap-2 pb-2">
                <span id="reg-active-label" className="text-sm text-(--text-primary)">공개</span>
                <Switch
                  checked={regForm.is_active}
                  onChange={(v) => setRegForm({ ...regForm, is_active: v })}
                  aria-labelledby="reg-active-label"
                  variant="success"
                />
              </div>
              <div className="flex items-center gap-2 pb-2">
                <span id="reg-show-label" className="text-sm text-(--text-primary)">대회 페이지·PDF 노출</span>
                <Switch
                  checked={regForm.show_on_tournament}
                  onChange={(v) => setRegForm({ ...regForm, show_on_tournament: v })}
                  aria-labelledby="reg-show-label"
                />
              </div>
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            onClick={() => setRegModalOpen(false)}
            className="flex-1 px-4 py-2 rounded-lg bg-(--bg-secondary) text-(--text-primary)"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleSaveRegulation}
            className="flex-1 px-4 py-2 rounded-lg bg-emerald-500 text-white hover:bg-emerald-600"
          >
            저장
          </button>
        </Modal.Footer>
      </Modal>

      {/* 이력 편집 모달 */}
      <Modal
        isOpen={revModalOpen}
        onClose={() => setRevModalOpen(false)}
        title={editingRev ? '개정 이력 수정' : '개정 이력 추가'}
        size="lg"
      >
        <Modal.Body>
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rev-decided-at" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  의결일
                </label>
                <input
                  id="rev-decided-at"
                  type="date"
                  value={revForm.decided_at}
                  onChange={(e) => setRevForm({ ...revForm, decided_at: e.target.value })}
                  className="input-field text-sm w-full"
                />
              </div>
              <div>
                <label htmlFor="rev-effective" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  시행일 (의결일과 다를 때만)
                </label>
                <input
                  id="rev-effective"
                  type="date"
                  value={revForm.effective_from}
                  onChange={(e) => setRevForm({ ...revForm, effective_from: e.target.value })}
                  className="input-field text-sm w-full"
                />
              </div>
            </div>
            <div>
              <label htmlFor="rev-decided-by" className="block text-sm font-medium mb-1 text-(--text-primary)">
                의결 기구
              </label>
              <input
                id="rev-decided-by"
                value={revForm.decided_by}
                onChange={(e) => setRevForm({ ...revForm, decided_by: e.target.value })}
                placeholder="예: 2027년도 정기대의원총회, 이사회"
                maxLength={100}
                className="input-field text-sm w-full"
              />
            </div>
            <div>
              <label htmlFor="rev-content" className="block text-sm font-medium mb-1 text-(--text-primary)">
                내용
              </label>
              <textarea
                id="rev-content"
                value={revForm.content}
                onChange={(e) => setRevForm({ ...revForm, content: e.target.value })}
                rows={3}
                maxLength={1000}
                className="input-field text-sm w-full"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="rev-regulation" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  관련 섹션 (선택)
                </label>
                <select
                  id="rev-regulation"
                  value={revForm.regulation_id}
                  onChange={(e) => setRevForm({ ...revForm, regulation_id: e.target.value })}
                  className="input-field text-sm w-full"
                >
                  <option value="">규정 전반</option>
                  {regulations.map((r) => (
                    <option key={r.id} value={r.id}>{r.title}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="rev-order" className="block text-sm font-medium mb-1 text-(--text-primary)">
                  같은 날짜 안 순서
                </label>
                <input
                  id="rev-order"
                  type="number"
                  step={1}
                  value={revForm.display_order}
                  onChange={(e) => setRevForm({ ...revForm, display_order: Number(e.target.value) })}
                  className="input-field text-sm w-full"
                />
              </div>
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            onClick={() => setRevModalOpen(false)}
            className="flex-1 px-4 py-2 rounded-lg bg-(--bg-secondary) text-(--text-primary)"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleSaveRevision}
            className="flex-1 px-4 py-2 rounded-lg bg-emerald-500 text-white hover:bg-emerald-600"
          >
            저장
          </button>
        </Modal.Footer>
      </Modal>

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title={deleteTarget?.kind === 'regulation' ? '규정 섹션 삭제' : '개정 이력 삭제'}
        message={
          deleteTarget?.kind === 'regulation'
            ? '이 규정 섹션을 삭제하시겠습니까? 공개 페이지·대회 상세·PDF 에서 즉시 사라지며 복구할 수 없습니다. 임시로 숨기려면 "공개" 스위치를 끄세요.'
            : '이 개정 이력을 삭제하시겠습니까? 복구할 수 없습니다.'
        }
        type="warning"
      />
      <AlertDialog
        isOpen={alert.isOpen}
        onClose={() => setAlert({ ...alert, isOpen: false })}
        message={alert.message}
        type={alert.type}
      />
      <Toast
        isOpen={toast.isOpen}
        onClose={() => setToast({ ...toast, isOpen: false })}
        message={toast.message}
        type={toast.type}
      />
    </>
  )
}
