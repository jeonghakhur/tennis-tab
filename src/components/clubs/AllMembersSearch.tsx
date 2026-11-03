'use client'

import { useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Search, ChevronRight, ChevronLeft, ChevronRight as ChevronRightIcon } from 'lucide-react'
import { Badge } from '@/components/common/Badge'
import type { MemberWithClub, ClubMemberRole, GenderType, MemberRoleFilter } from '@/lib/clubs/types'
import { ROLE_FILTER_OPTIONS, OFFICER_PRESET, buildMembersUrl } from '@/lib/clubs/roleFilter'
import type { BadgeVariant } from '@/components/common/Badge'

const ROLE_BADGE: Record<ClubMemberRole, { label: string; variant: BadgeVariant }> = {
  OWNER:          { label: '회장',    variant: 'warning' },
  ADMIN:          { label: '총무',    variant: 'info' },
  VICE_PRESIDENT: { label: '부회장',  variant: 'purple' },
  ADVISOR:        { label: '고문',    variant: 'orange' },
  MATCH_DIRECTOR: { label: '경기이사', variant: 'success' },
  MEMBER:         { label: '회원',    variant: 'secondary' },
}

const GENDER_LABEL: Record<GenderType, string> = { MALE: '남성', FEMALE: '여성' }

interface Props {
  members: MemberWithClub[]
  total: number
  page: number
  pageSize: number
  initialQuery?: string
  initialRoles?: MemberRoleFilter[]
}

const CHIP_BASE = 'px-3 py-1.5 rounded-full text-sm font-medium border transition-colors'
const CHIP_ON = 'bg-(--accent-color) text-white border-(--accent-color)'
const CHIP_OFF = 'border-(--border-color) text-(--text-secondary) hover:bg-(--bg-card)'

export function AllMembersSearch({ members, total, page, pageSize, initialQuery = '', initialRoles = [] }: Props) {
  const router = useRouter()
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 디바운스 대기 중 칩을 눌러도 입력 중인 검색어를 잃지 않도록 최신 값 보관
  const queryRef = useRef(initialQuery)
  const totalPages = Math.ceil(total / pageSize)
  const roleSet = new Set(initialRoles)
  const isOfficerPreset = OFFICER_PRESET.every((r) => roleSet.has(r))
  const isFiltered = initialQuery.trim() !== '' || initialRoles.length > 0

  // 검색어 변경 → page=1로 리셋하여 URL 업데이트 (서버 re-render)
  const handleQueryChange = useCallback((value: string) => {
    queryRef.current = value
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      router.replace(buildMembersUrl({ q: value, roles: initialRoles }))
    }, 300)
  }, [router, initialRoles])

  // 직책 필터 변경 → 즉시 반영, 첫 페이지로
  const applyRoles = (roles: readonly MemberRoleFilter[]) => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    router.replace(buildMembersUrl({ q: queryRef.current, roles }))
  }

  const toggleRole = (role: MemberRoleFilter) => {
    applyRoles(OFFICER_PRESET.filter((r) => (r === role ? !roleSet.has(r) : roleSet.has(r))))
  }

  const buildPageUrl = (p: number) => buildMembersUrl({ q: initialQuery, roles: initialRoles, page: p })

  return (
    <div className="space-y-4">
      {/* 검색창 */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--text-muted)" />
        <input
          type="text"
          defaultValue={initialQuery}
          onChange={(e) => handleQueryChange(e.target.value)}
          placeholder="이름 또는 연락처로 검색"
          aria-label="회원 검색"
          className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-(--bg-input) text-(--text-primary) border border-(--border-color) focus:border-(--accent-color) outline-none"
        />
      </div>

      {/* 직책 필터 — 다중 선택 */}
      <div role="group" aria-label="직책 필터" className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={initialRoles.length === 0}
          onClick={() => applyRoles([])}
          className={`${CHIP_BASE} ${initialRoles.length === 0 ? CHIP_ON : CHIP_OFF}`}
        >
          전체
        </button>
        <button
          type="button"
          aria-pressed={isOfficerPreset}
          onClick={() => applyRoles(isOfficerPreset ? [] : OFFICER_PRESET)}
          className={`${CHIP_BASE} ${isOfficerPreset ? CHIP_ON : CHIP_OFF}`}
        >
          임원 전체
        </button>
        {ROLE_FILTER_OPTIONS.map((opt) => {
          const on = roleSet.has(opt.value)
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={on}
              onClick={() => toggleRole(opt.value)}
              className={`${CHIP_BASE} ${on ? CHIP_ON : CHIP_OFF}`}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
      {roleSet.has('DELEGATE') && (
        <p className="text-sm text-(--text-muted)">대의원을 지정하지 않은 클럽은 회장이 대의원으로 포함됩니다.</p>
      )}

      {/* 결과 수 + 페이지 위치 */}
      <div className="flex items-center justify-between text-sm text-(--text-muted)">
        <span>
          {isFiltered
            ? `검색 결과 ${total.toLocaleString('ko-KR')}명`
            : `총 ${total.toLocaleString('ko-KR')}명`}
          {totalPages > 1 && ` · ${page} / ${totalPages} 페이지`}
        </span>
        <span>{pageSize}명씩 표시</span>
      </div>

      {/* 결과 목록 */}
      {members.length === 0 ? (
        <div className="glass-card rounded-xl p-8 text-center">
          <p className="text-(--text-muted)">
            {isFiltered ? '검색 결과가 없습니다.' : '회원이 없습니다.'}
          </p>
        </div>
      ) : (
        <div className="glass-card rounded-lg divide-y divide-(--border-color)">
          {members.map((member) => (
            <Link
              key={member.id}
              href={`/admin/clubs/${member.club_id}`}
              className="flex items-start justify-between px-4 py-3 hover:bg-(--bg-card-hover) transition-colors"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-(--text-primary)">{member.name}</span>
                  <Badge variant={ROLE_BADGE[member.role].variant}>
                    {ROLE_BADGE[member.role].label}
                  </Badge>
                  {member.delegate_kind === 'EXPLICIT' && <Badge variant="orange">대의원</Badge>}
                  {member.delegate_kind === 'OWNER_FALLBACK' && (
                    <Badge variant="secondary">대의원(회장 겸직)</Badge>
                  )}
                  <span className={`text-sm ${member.is_registered ? 'text-(--accent-color)' : 'text-(--text-muted)'}`}>
                    {member.is_registered ? '가입회원' : '비가입회원'}
                  </span>
                </div>
                <p className="text-sm font-medium text-(--accent-color)">{member.club_name}</p>
                <div className="flex items-center gap-2 text-sm text-(--text-muted) flex-wrap">
                  {member.phone && <span>{member.phone}</span>}
                  {member.gender && <span>{GENDER_LABEL[member.gender as GenderType]}</span>}
                  {member.birth_year && <span>{member.birth_year}</span>}
                  {member.rating && <span>레이팅 {member.rating}</span>}
                  <span>
                    가입 {(member.joined_at ?? member.created_at).slice(0, 10).replace(/-/g, '.')}
                  </span>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-(--text-muted) shrink-0 mt-0.5 ml-2" />
            </Link>
          ))}
        </div>
      )}

      {/* 페이지네이션 */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2">
          <Link
            href={buildPageUrl(page - 1)}
            aria-label="이전 페이지"
            aria-disabled={page <= 1}
            className={`p-2 rounded-lg border border-(--border-color) transition-colors ${
              page <= 1
                ? 'pointer-events-none opacity-30'
                : 'hover:bg-(--bg-card)'
            }`}
          >
            <ChevronLeft className="w-4 h-4 text-(--text-secondary)" />
          </Link>

          {/* 페이지 번호 — 현재 기준 앞뒤 2페이지씩 표시 */}
          {Array.from({ length: totalPages }, (_, i) => i + 1)
            .filter((p) => p === 1 || p === totalPages || Math.abs(p - page) <= 2)
            .reduce<(number | 'ellipsis')[]>((acc, p, i, arr) => {
              if (i > 0 && p - (arr[i - 1] as number) > 1) acc.push('ellipsis')
              acc.push(p)
              return acc
            }, [])
            .map((item, i) =>
              item === 'ellipsis' ? (
                <span key={`e-${i}`} className="px-2 text-(--text-muted)">…</span>
              ) : (
                <Link
                  key={item}
                  href={buildPageUrl(item)}
                  className={`min-w-9 h-9 flex items-center justify-center rounded-lg text-sm font-medium border transition-colors ${
                    item === page
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'border-(--border-color) text-(--text-secondary) hover:bg-(--bg-card)'
                  }`}
                >
                  {item}
                </Link>
              )
            )}

          <Link
            href={buildPageUrl(page + 1)}
            aria-label="다음 페이지"
            aria-disabled={page >= totalPages}
            className={`p-2 rounded-lg border border-(--border-color) transition-colors ${
              page >= totalPages
                ? 'pointer-events-none opacity-30'
                : 'hover:bg-(--bg-card)'
            }`}
          >
            <ChevronRightIcon className="w-4 h-4 text-(--text-secondary)" />
          </Link>
        </div>
      )}
    </div>
  )
}
