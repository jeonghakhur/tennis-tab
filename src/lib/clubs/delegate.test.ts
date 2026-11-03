import { describe, it, expect } from 'vitest'
import { resolveDelegates } from './delegate'
import type { ClubMemberRole, ClubMemberStatus } from './types'

function m(
  id: string,
  club_id: string,
  role: ClubMemberRole,
  is_delegate = false,
  status: ClubMemberStatus = 'ACTIVE',
) {
  return { id, club_id, role, status, is_delegate }
}

describe('resolveDelegates', () => {
  it('지정자가 없으면 회장이 겸직', () => {
    const r = resolveDelegates([m('a', 'c1', 'OWNER'), m('b', 'c1', 'MEMBER')])
    expect(r.get('a')).toBe('OWNER_FALLBACK')
    expect(r.has('b')).toBe(false)
  })

  it('지정자가 있으면 회장 겸직 해제', () => {
    const r = resolveDelegates([m('a', 'c1', 'OWNER'), m('b', 'c1', 'ADMIN', true)])
    expect(r.has('a')).toBe(false)
    expect(r.get('b')).toBe('EXPLICIT')
  })

  it('회장 본인을 명시 지정하면 EXPLICIT', () => {
    const r = resolveDelegates([m('a', 'c1', 'OWNER', true)])
    expect(r.get('a')).toBe('EXPLICIT')
  })

  it('비활성 지정자는 무시하고 회장 겸직', () => {
    const r = resolveDelegates([m('a', 'c1', 'OWNER'), m('b', 'c1', 'MEMBER', true, 'LEFT')])
    expect(r.get('a')).toBe('OWNER_FALLBACK')
    expect(r.has('b')).toBe(false)
  })

  it('클럽 단위로 독립 판정', () => {
    const r = resolveDelegates([
      m('a', 'c1', 'OWNER'),
      m('b', 'c1', 'MEMBER', true),
      m('c', 'c2', 'OWNER'),
    ])
    expect(r.has('a')).toBe(false)
    expect(r.get('b')).toBe('EXPLICIT')
    expect(r.get('c')).toBe('OWNER_FALLBACK')
  })

  it('회장이 없고 지정자도 없으면 대의원 없음', () => {
    expect(resolveDelegates([m('a', 'c1', 'MEMBER')]).size).toBe(0)
  })
})
