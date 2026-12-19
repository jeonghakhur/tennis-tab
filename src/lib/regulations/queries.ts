/**
 * 공통 규정 조회 (서버 전용, 공개 읽기)
 * - 공개 페이지·대회 상세·PDF Route Handler 에서 사용
 * - 실패 시 빈 배열: 규정 조회가 대회 페이지 전체를 깨뜨리지 않도록
 */
import { createAdminClient } from '@/lib/supabase/admin'
import type { Regulation, RegulationRevision, RegulationSectionData } from './types'

const REGULATION_COLUMNS =
  'id, key, title, body_html, effective_from, display_order, is_active, show_on_tournament, created_at, updated_at'

/** 공개 페이지용 — 활성 규정 전체 */
export async function getActiveRegulations(): Promise<Regulation[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('regulations')
    .select(REGULATION_COLUMNS)
    .eq('is_active', true)
    .order('display_order')
    .order('created_at')

  if (error || !data) return []
  return data as Regulation[]
}

/** 대회 상세·PDF 용 — 활성이면서 대회에 노출하도록 설정된 규정 */
export async function getTournamentRegulations(): Promise<RegulationSectionData[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('regulations')
    .select('key, title, body_html, effective_from')
    .eq('is_active', true)
    .eq('show_on_tournament', true)
    .order('display_order')
    .order('created_at')

  if (error || !data) return []
  return data as RegulationSectionData[]
}

/** 개정 이력 — 의결일 오름차순 (표에서 오래된 것부터) */
export async function getRegulationRevisions(): Promise<RegulationRevision[]> {
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('regulation_revisions')
    .select('id, regulation_id, decided_at, decided_by, content, effective_from, display_order, created_at')
    .order('decided_at')
    .order('display_order')

  if (error || !data) return []
  return data as RegulationRevision[]
}
