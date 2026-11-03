import { describe, it, expect } from 'vitest'
import { parseRoleFilters, buildMembersUrl } from './roleFilter'

describe('parseRoleFilters', () => {
  it('빈 값은 빈 배열', () => {
    expect(parseRoleFilters(undefined)).toEqual([])
    expect(parseRoleFilters('')).toEqual([])
  })
  it('잘못된 값·MEMBER·중복 제거 후 정의 순서로 정렬', () => {
    expect(parseRoleFilters('DELEGATE,hack,OWNER,MEMBER,OWNER')).toEqual(['OWNER', 'DELEGATE'])
  })
})

describe('buildMembersUrl', () => {
  it('파라미터 없으면 기본 경로', () => {
    expect(buildMembersUrl({})).toBe('/admin/clubs/members')
  })
  it('q·roles·page 조합 (1페이지는 생략)', () => {
    expect(buildMembersUrl({ q: ' 김 ', roles: ['OWNER', 'DELEGATE'], page: 1 }))
      .toBe('/admin/clubs/members?q=%EA%B9%80&roles=OWNER%2CDELEGATE')
    expect(buildMembersUrl({ roles: ['ADMIN'], page: 3 })).toBe('/admin/clubs/members?roles=ADMIN&page=3')
  })
})
