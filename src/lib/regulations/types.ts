/**
 * 협회 공통 "대회 운영 규정" 타입
 * - regulations: 상설 규정 섹션 (경기 규정, 등급 기준표, 총회 의결 사항 …)
 * - regulation_revisions: 개정 이력 (의결일·의결 기구·내용)
 */

/** 초기 시드에 쓰는 섹션 key — DB는 자유 문자열이지만 코드에서 참조할 때는 이 상수를 쓴다 */
export const REGULATION_KEYS = {
  MATCH_RULES: 'MATCH_RULES',
  RATING_TABLE: 'RATING_TABLE',
  ASSEMBLY_DECISIONS: 'ASSEMBLY_DECISIONS',
} as const

export type RegulationKey = (typeof REGULATION_KEYS)[keyof typeof REGULATION_KEYS]

export interface Regulation {
  id: string
  key: string
  title: string
  /** TipTap 에디터 HTML — 어드민만 작성 */
  body_html: string
  /** 시행일 (YYYY-MM-DD) */
  effective_from: string | null
  display_order: number
  is_active: boolean
  /** 대회 상세 페이지·PDF에 함께 노출할지 */
  show_on_tournament: boolean
  created_at: string
  updated_at: string
}

export interface RegulationInput {
  title: string
  body_html: string
  effective_from: string | null
  display_order?: number
  is_active?: boolean
  show_on_tournament?: boolean
}

export interface RegulationRevision {
  id: string
  /** 특정 섹션에 속한 개정이면 연결, 규정 전반이면 null */
  regulation_id: string | null
  /** 의결일 (YYYY-MM-DD) */
  decided_at: string
  /** 의결 기구 — 예: 2026년도 정기대의원총회, 이사회 */
  decided_by: string
  /** 의결·개정 내용 요약 */
  content: string
  /** 시행일 (YYYY-MM-DD) — 의결일과 다를 때만 */
  effective_from: string | null
  display_order: number
  created_at: string
}

export interface RegulationRevisionInput {
  regulation_id: string | null
  decided_at: string
  decided_by: string
  content: string
  effective_from: string | null
  display_order?: number
}

/** 공개 페이지·PDF에서 쓰는 최소 형태 */
export interface RegulationSectionData {
  key: string
  title: string
  body_html: string
  effective_from: string | null
}
