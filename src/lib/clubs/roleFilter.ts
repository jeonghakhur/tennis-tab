import type { MemberRoleFilter } from './types'

/** 직책 필터 칩 정의 (표시 순서) */
export const ROLE_FILTER_OPTIONS: readonly { value: MemberRoleFilter; label: string }[] = [
  { value: 'OWNER', label: '회장' },
  { value: 'VICE_PRESIDENT', label: '부회장' },
  { value: 'ADMIN', label: '총무' },
  { value: 'MATCH_DIRECTOR', label: '경기이사' },
  { value: 'ADVISOR', label: '고문' },
  { value: 'DELEGATE', label: '대의원' },
]

/** "임원 전체" 프리셋 — 일반 회원 제외 모든 직책 + 대의원 */
export const OFFICER_PRESET: readonly MemberRoleFilter[] = ROLE_FILTER_OPTIONS.map((o) => o.value)

const VALID = new Set<string>(OFFICER_PRESET)

/** URL `roles=OWNER,DELEGATE` → 화이트리스트 검증된 배열 (중복 제거, 정의 순서 유지) */
export function parseRoleFilters(raw: string | undefined): MemberRoleFilter[] {
  if (!raw) return []
  const picked = new Set(raw.split(',').map((v) => v.trim()).filter((v) => VALID.has(v)))
  return OFFICER_PRESET.filter((v) => picked.has(v))
}

/** 전체 회원 검색 URL 생성 */
export function buildMembersUrl({
  q,
  roles,
  page,
}: {
  q?: string
  roles?: readonly MemberRoleFilter[]
  page?: number
}): string {
  const params = new URLSearchParams()
  if (q?.trim()) params.set('q', q.trim())
  if (roles && roles.length > 0) params.set('roles', roles.join(','))
  if (page && page > 1) params.set('page', String(page))
  const qs = params.toString()
  return `/admin/clubs/members${qs ? `?${qs}` : ''}`
}
