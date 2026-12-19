'use server'

/**
 * 공통 규정 관리 Server Actions — ADMIN 이상 전용
 * 읽기(공개)는 ./queries.ts, 여기는 어드민 조회 + 변경만 둔다.
 */
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { getCurrentUser } from '@/lib/auth/actions'
import { isAdmin } from '@/lib/auth/roles'
import { sanitizeInput } from '@/lib/utils/validation'
import { isIsoDate } from './format'
import type {
  Regulation,
  RegulationInput,
  RegulationRevision,
  RegulationRevisionInput,
} from './types'

// ============================================================================
// 상수 · 검증
// ============================================================================

const TITLE_MAX = 100
const BODY_HTML_MAX = 50_000
const DECIDED_BY_MAX = 100
const CONTENT_MAX = 1000
const KEY_RE = /^[A-Z][A-Z0-9_]*$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type ActionResult<T = undefined> = T extends undefined
  ? { error?: string }
  : { data: T | null; error?: string }

async function checkAdminAuth(): Promise<{ error?: string }> {
  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }
  if (!isAdmin(user.role)) return { error: '관리자 권한이 필요합니다.' }
  return {}
}

function validateId(id: string, label: string): string | null {
  return UUID_RE.test(id) ? null : `유효하지 않은 ${label}입니다.`
}

/** 날짜는 null 또는 YYYY-MM-DD 만 허용 */
function normalizeDate(value: string | null | undefined, label: string): { value: string | null; error?: string } {
  if (value === null || value === undefined || value === '') return { value: null }
  if (!isIsoDate(value)) return { value: null, error: `${label}은 YYYY-MM-DD 형식이어야 합니다.` }
  return { value: value.slice(0, 10) }
}

/**
 * 본문 HTML 은 TipTap 출력이라 태그를 벗기면 안 되지만,
 * 스크립트·이벤트 핸들러·javascript: 는 어디서 왔든 허용하지 않는다.
 */
function sanitizeBodyHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["']?)\s*javascript:[^"'>\s]*/gi, '$1=$2#')
}

function validateRegulationInput(input: RegulationInput): { error?: string; title: string; body_html: string } {
  const title = sanitizeInput(input.title ?? '').trim()
  if (!title) return { error: '제목을 입력해주세요.', title, body_html: '' }
  if (title.length > TITLE_MAX) return { error: `제목은 ${TITLE_MAX}자 이내로 입력해주세요.`, title, body_html: '' }

  const body_html = sanitizeBodyHtml(input.body_html ?? '')
  if (body_html.length > BODY_HTML_MAX) {
    return { error: `본문이 너무 깁니다. (${BODY_HTML_MAX.toLocaleString()}자 이내)`, title, body_html }
  }
  return { title, body_html }
}

function validateRevisionInput(input: RegulationRevisionInput): {
  error?: string
  decided_by: string
  content: string
} {
  const decided_by = sanitizeInput(input.decided_by ?? '').trim()
  const content = sanitizeInput(input.content ?? '').trim()
  if (!isIsoDate(input.decided_at)) return { error: '의결일을 입력해주세요.', decided_by, content }
  if (!decided_by) return { error: '의결 기구를 입력해주세요.', decided_by, content }
  if (decided_by.length > DECIDED_BY_MAX) {
    return { error: `의결 기구는 ${DECIDED_BY_MAX}자 이내로 입력해주세요.`, decided_by, content }
  }
  if (!content) return { error: '내용을 입력해주세요.', decided_by, content }
  if (content.length > CONTENT_MAX) return { error: `내용은 ${CONTENT_MAX}자 이내로 입력해주세요.`, decided_by, content }
  return { decided_by, content }
}

function revalidateRegulationPaths() {
  revalidatePath('/regulations')
  revalidatePath('/admin/regulations')
}

// ============================================================================
// 규정 섹션 — 어드민
// ============================================================================

/** 전체 섹션 (비활성 포함) */
export async function getRegulationsAdmin(): Promise<ActionResult<Regulation[]>> {
  const auth = await checkAdminAuth()
  if (auth.error) return { data: null, error: auth.error }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('regulations')
    .select('*')
    .order('display_order')
    .order('created_at')

  if (error) return { data: null, error: error.message }
  return { data: data as Regulation[] }
}

/** 섹션 추가 — key 는 대문자·숫자·밑줄 */
export async function createRegulation(
  key: string,
  input: RegulationInput,
): Promise<ActionResult<Regulation>> {
  const auth = await checkAdminAuth()
  if (auth.error) return { data: null, error: auth.error }

  const normalizedKey = (key ?? '').trim().toUpperCase()
  if (!KEY_RE.test(normalizedKey)) return { data: null, error: 'key 는 영문 대문자로 시작하고 대문자·숫자·밑줄만 쓸 수 있습니다.' }

  const v = validateRegulationInput(input)
  if (v.error) return { data: null, error: v.error }
  const effective = normalizeDate(input.effective_from, '시행일')
  if (effective.error) return { data: null, error: effective.error }

  const supabase = createAdminClient()

  // display_order 미지정 시 마지막 + 10
  let displayOrder = input.display_order
  if (displayOrder === undefined) {
    const { data: maxRow } = await supabase
      .from('regulations')
      .select('display_order')
      .order('display_order', { ascending: false })
      .limit(1)
      .maybeSingle()
    displayOrder = (maxRow?.display_order ?? 0) + 10
  }

  const { data, error } = await supabase
    .from('regulations')
    .insert({
      key: normalizedKey,
      title: v.title,
      body_html: v.body_html,
      effective_from: effective.value,
      display_order: displayOrder,
      is_active: input.is_active ?? true,
      show_on_tournament: input.show_on_tournament ?? true,
    })
    .select()
    .single()

  if (error) {
    if (error.code === '23505') return { data: null, error: '이미 존재하는 key 입니다.' }
    return { data: null, error: error.message }
  }
  revalidateRegulationPaths()
  return { data: data as Regulation }
}

/** 섹션 수정 (제목·본문·시행일·순서·노출 설정) */
export async function updateRegulation(
  id: string,
  input: Partial<RegulationInput>,
): Promise<ActionResult> {
  const auth = await checkAdminAuth()
  if (auth.error) return { error: auth.error }

  const idError = validateId(id, '규정 ID')
  if (idError) return { error: idError }

  const updateData: Record<string, unknown> = {}

  if (input.title !== undefined || input.body_html !== undefined) {
    // 둘 중 하나만 와도 현재 값과 합쳐 검증
    const supabase = createAdminClient()
    const { data: current } = await supabase
      .from('regulations')
      .select('title, body_html')
      .eq('id', id)
      .maybeSingle()
    if (!current) return { error: '규정을 찾을 수 없습니다.' }

    const v = validateRegulationInput({
      title: input.title ?? current.title,
      body_html: input.body_html ?? current.body_html,
      effective_from: null,
    })
    if (v.error) return { error: v.error }
    updateData.title = v.title
    updateData.body_html = v.body_html
  }

  if (input.effective_from !== undefined) {
    const effective = normalizeDate(input.effective_from, '시행일')
    if (effective.error) return { error: effective.error }
    updateData.effective_from = effective.value
  }
  if (input.display_order !== undefined) {
    if (!Number.isInteger(input.display_order)) return { error: '표시 순서는 정수여야 합니다.' }
    updateData.display_order = input.display_order
  }
  if (input.is_active !== undefined) updateData.is_active = input.is_active
  if (input.show_on_tournament !== undefined) updateData.show_on_tournament = input.show_on_tournament

  if (Object.keys(updateData).length === 0) return {}

  const supabase = createAdminClient()
  const { error } = await supabase.from('regulations').update(updateData).eq('id', id)
  if (error) return { error: error.message }

  revalidateRegulationPaths()
  return {}
}

/** 섹션 삭제 — 연결된 개정 이력은 regulation_id 가 NULL 로 남는다 (ON DELETE SET NULL) */
export async function deleteRegulation(id: string): Promise<ActionResult> {
  const auth = await checkAdminAuth()
  if (auth.error) return { error: auth.error }

  const idError = validateId(id, '규정 ID')
  if (idError) return { error: idError }

  const supabase = createAdminClient()
  const { error } = await supabase.from('regulations').delete().eq('id', id)
  if (error) return { error: error.message }

  revalidateRegulationPaths()
  return {}
}

// ============================================================================
// 개정 이력 — 어드민
// ============================================================================

export async function getRegulationRevisionsAdmin(): Promise<ActionResult<RegulationRevision[]>> {
  const auth = await checkAdminAuth()
  if (auth.error) return { data: null, error: auth.error }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('regulation_revisions')
    .select('*')
    .order('decided_at')
    .order('display_order')

  if (error) return { data: null, error: error.message }
  return { data: data as RegulationRevision[] }
}

export async function createRegulationRevision(
  input: RegulationRevisionInput,
): Promise<ActionResult<RegulationRevision>> {
  const auth = await checkAdminAuth()
  if (auth.error) return { data: null, error: auth.error }

  const v = validateRevisionInput(input)
  if (v.error) return { data: null, error: v.error }
  const effective = normalizeDate(input.effective_from, '시행일')
  if (effective.error) return { data: null, error: effective.error }
  if (input.regulation_id) {
    const idError = validateId(input.regulation_id, '규정 ID')
    if (idError) return { data: null, error: idError }
  }

  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('regulation_revisions')
    .insert({
      regulation_id: input.regulation_id || null,
      decided_at: input.decided_at.slice(0, 10),
      decided_by: v.decided_by,
      content: v.content,
      effective_from: effective.value,
      display_order: input.display_order ?? 0,
    })
    .select()
    .single()

  if (error) return { data: null, error: error.message }
  revalidateRegulationPaths()
  return { data: data as RegulationRevision }
}

export async function updateRegulationRevision(
  id: string,
  input: RegulationRevisionInput,
): Promise<ActionResult> {
  const auth = await checkAdminAuth()
  if (auth.error) return { error: auth.error }

  const idError = validateId(id, '이력 ID')
  if (idError) return { error: idError }

  const v = validateRevisionInput(input)
  if (v.error) return { error: v.error }
  const effective = normalizeDate(input.effective_from, '시행일')
  if (effective.error) return { error: effective.error }
  if (input.regulation_id) {
    const regError = validateId(input.regulation_id, '규정 ID')
    if (regError) return { error: regError }
  }

  const supabase = createAdminClient()
  const { error } = await supabase
    .from('regulation_revisions')
    .update({
      regulation_id: input.regulation_id || null,
      decided_at: input.decided_at.slice(0, 10),
      decided_by: v.decided_by,
      content: v.content,
      effective_from: effective.value,
      ...(input.display_order !== undefined ? { display_order: input.display_order } : {}),
    })
    .eq('id', id)

  if (error) return { error: error.message }
  revalidateRegulationPaths()
  return {}
}

export async function deleteRegulationRevision(id: string): Promise<ActionResult> {
  const auth = await checkAdminAuth()
  if (auth.error) return { error: auth.error }

  const idError = validateId(id, '이력 ID')
  if (idError) return { error: idError }

  const supabase = createAdminClient()
  const { error } = await supabase.from('regulation_revisions').delete().eq('id', id)
  if (error) return { error: error.message }

  revalidateRegulationPaths()
  return {}
}
