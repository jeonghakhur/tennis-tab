import type { ClubMember } from './types'

/** 대의원 판정에 필요한 최소 필드 */
type DelegateCandidate = Pick<ClubMember, 'id' | 'club_id' | 'role' | 'status' | 'is_delegate'>

/** 대의원 판정 결과 — 명시 지정 / 회장 겸직(지정자 없음) / 아님 */
export type DelegateKind = 'EXPLICIT' | 'OWNER_FALLBACK' | null

/**
 * 단일 회원의 대의원 판정
 * @param clubsWithExplicit 명시 지정된 ACTIVE 대의원이 있는 club_id 집합
 */
export function getDelegateKind(
  member: Omit<DelegateCandidate, 'id'>,
  clubsWithExplicit: ReadonlySet<string>,
): DelegateKind {
  if (member.status !== 'ACTIVE') return null
  if (member.is_delegate) return 'EXPLICIT'
  if (member.role === 'OWNER' && !clubsWithExplicit.has(member.club_id)) return 'OWNER_FALLBACK'
  return null
}

/**
 * 클럽별 실질 대의원 계산
 * - ACTIVE 회원 중 is_delegate=true가 있으면 그들만 대의원
 * - 한 명도 없으면 회장(OWNER)이 대의원 겸직
 * 여러 클럽 회원이 섞여 있어도 club_id 단위로 판정한다.
 */
export function resolveDelegates<T extends DelegateCandidate>(members: T[]): Map<string, DelegateKind> {
  const clubsWithExplicit = new Set(
    members.filter((m) => m.status === 'ACTIVE' && m.is_delegate).map((m) => m.club_id),
  )

  const result = new Map<string, DelegateKind>()
  for (const m of members) {
    const kind = getDelegateKind(m, clubsWithExplicit)
    if (kind) result.set(m.id, kind)
  }
  return result
}
