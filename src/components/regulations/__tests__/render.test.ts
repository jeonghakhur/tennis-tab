/**
 * 서버 컴포넌트 정적 렌더 검증 — 시맨틱 태그·헤딩 구조·앵커 id
 * (DB 없이 컴포넌트만 렌더하므로 vitest node 환경에서 실행 가능)
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RegulationSections, regulationAnchorId } from '../RegulationSections'
import { RegulationRevisionTable } from '../RegulationRevisionTable'
import type { RegulationRevision, RegulationSectionData } from '@/lib/regulations/types'

const SECTIONS: RegulationSectionData[] = [
  {
    key: 'MATCH_RULES',
    title: '경기 규정',
    body_html: '<h3>1. 선수 출전</h3><ul><li><p>신분증 지참</p></li></ul>',
    effective_from: null,
  },
  {
    key: 'ASSEMBLY_DECISIONS',
    title: '협회비·참가비',
    body_html: '<h3>제3조 (협회비)</h3><p>① 클럽당 연 100,000원</p>',
    effective_from: '2026-01-21',
  },
]

const REVISIONS: RegulationRevision[] = [
  {
    id: 'rev-1',
    regulation_id: 'reg-2',
    decided_at: '2026-01-21',
    decided_by: '2026년도 정기대의원총회',
    content: '협회비 클럽당 연 100,000원',
    effective_from: null,
    display_order: 1,
    created_at: '2026-12-19T00:00:00Z',
  },
]

describe('regulationAnchorId', () => {
  it('key 를 소문자 kebab 앵커로 바꾼다', () => {
    expect(regulationAnchorId('MATCH_RULES')).toBe('reg-match-rules')
  })
})

describe('RegulationSections — page', () => {
  const html = renderToStaticMarkup(createElement(RegulationSections, { sections: SECTIONS, variant: 'page' }))

  it('섹션마다 <section aria-labelledby> + h2 를 만든다', () => {
    expect(html.match(/<section /g)?.length).toBe(2)
    expect(html).toContain('id="reg-match-rules"')
    expect(html).toContain('aria-labelledby="reg-match-rules-heading"')
    expect(html).toContain('<h2 id="reg-match-rules-heading"')
    expect(html).toContain('<h2 id="reg-assembly-decisions-heading"')
  })

  it('본문 HTML 을 그대로 렌더하고 시행일을 표시한다', () => {
    expect(html).toContain('<h3>1. 선수 출전</h3>')
    expect(html).toContain('시행 2026년 1월 21일')
  })

  it('섹션이 없으면 아무것도 렌더하지 않는다', () => {
    expect(renderToStaticMarkup(createElement(RegulationSections, { sections: [] }))).toBe('')
  })
})

describe('RegulationSections — tournament', () => {
  const html = renderToStaticMarkup(createElement(RegulationSections, { sections: SECTIONS, variant: 'tournament' }))

  it('섹션마다 <details><summary> 에 h3 제목을 넣는다 (대회 페이지 h2 아래 계층)', () => {
    expect(html.match(/<details /g)?.length).toBe(2)
    expect(html.match(/<summary /g)?.length).toBe(2)
    expect(html).not.toContain('<h2')
    expect(html).toContain('<h3 class="text-base md:text-lg font-bold">경기 규정</h3>')
  })

  it('장식 아이콘은 aria-hidden', () => {
    expect(html.match(/aria-hidden="true"/g)?.length).toBe(2)
  })
})

describe('RegulationRevisionTable', () => {
  it('caption 과 th scope 를 갖춘 표를 렌더한다', () => {
    const html = renderToStaticMarkup(
      createElement(RegulationRevisionTable, {
        revisions: REVISIONS,
        sectionTitleById: { 'reg-2': '협회비·참가비' },
      }),
    )
    expect(html).toContain('<caption class="sr-only">')
    expect(html.match(/<th scope="col"/g)?.length).toBe(4)
    expect(html).toContain('2026.01.21')
    expect(html).toContain('관련 섹션: 협회비·참가비')
  })

  it('시행일이 없으면 의결일을 시행일로 표시한다', () => {
    const html = renderToStaticMarkup(createElement(RegulationRevisionTable, { revisions: REVISIONS }))
    expect(html.match(/2026\.01\.21/g)?.length).toBe(2)
  })

  it('이력이 없으면 안내 문구', () => {
    const html = renderToStaticMarkup(createElement(RegulationRevisionTable, { revisions: [] }))
    expect(html).toContain('등록된 개정 이력이 없습니다.')
  })
})
