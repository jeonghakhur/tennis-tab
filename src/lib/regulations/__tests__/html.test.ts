import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import path from 'path'
import {
  splitTopLevelBlocks,
  extractText,
  decodeEntities,
  htmlToPdfBlocks,
  stripCommonRegulations,
  hasCommonRegulations,
  innerHtml,
} from '../html'

const fixture = (name: string) =>
  readFileSync(path.join(__dirname, 'fixtures', name), 'utf-8')

// 실제 운영 데이터: 2026 협회장기(description 에 부서별 참가조건 포함) / 구청장기(부서별 조건은 division notes)
const ASSOCIATION = fixture('association-2026.html')
const DISTRICT = fixture('district-2026.html')

describe('decodeEntities / extractText', () => {
  it('named·numeric 엔티티를 푼다', () => {
    expect(decodeEntities('A &amp; B &lt;c&gt; &#39;q&#39; &#x2192; &nbsp;x')).toBe("A & B <c> 'q' → \u00a0x")
  })

  it('br 은 줄바꿈, 나머지 태그는 제거하고 공백을 정규화한다', () => {
    expect(extractText('<p><strong>개인전</strong>:  점수 <em>4점</em><br>(※ 불가)</p>')).toBe(
      '개인전: 점수 4점\n(※ 불가)',
    )
  })
})

describe('splitTopLevelBlocks', () => {
  it('중첩 리스트를 하나의 최상위 블록으로 묶는다', () => {
    const html = '<h2>제목</h2><ul><li><p>a</p><ol><li><p>b</p></li></ol></li></ul><hr><p></p>'
    const blocks = splitTopLevelBlocks(html)
    expect(blocks.map((b) => b.tag)).toEqual(['h2', 'ul', 'hr', 'p'])
    expect(blocks[1].text).toBe('a\nb')
  })

  it('분리 후 다시 합치면 원본과 같다 (무손실)', () => {
    for (const html of [ASSOCIATION, DISTRICT]) {
      const joined = splitTopLevelBlocks(html).map((b) => b.html).join('')
      expect(joined).toBe(html)
    }
  })

  it('innerHtml 은 바깥 태그 한 겹만 벗긴다', () => {
    const [ul] = splitTopLevelBlocks('<ul><li><p>x</p></li></ul>')
    expect(innerHtml(ul)).toBe('<li><p>x</p></li>')
  })
})

describe('htmlToPdfBlocks', () => {
  it('헤딩·문단·중첩 목록을 평면 블록으로 변환한다', () => {
    const html =
      '<h2><strong>5. 부정 선수</strong></h2><ul><li><p>판명될 경우:</p><ul><li><p>몰수패</p></li></ul></li><li><p>기타</p></li></ul><hr><p></p><p>끝</p>'
    expect(htmlToPdfBlocks(html)).toEqual([
      { type: 'heading', level: 2, text: '5. 부정 선수' },
      { type: 'list-item', depth: 0, ordered: false, index: 1, text: '판명될 경우:' },
      { type: 'list-item', depth: 1, ordered: false, index: 1, text: '몰수패' },
      { type: 'list-item', depth: 0, ordered: false, index: 2, text: '기타' },
      { type: 'paragraph', text: '끝' },
    ])
  })

  it('ol 은 ordered 와 index 를 가진다', () => {
    const html = '<ol><li><p>득실률</p></li><li><p>승자승</p></li></ol>'
    const items = htmlToPdfBlocks(html)
    expect(items.map((b) => (b.type === 'list-item' ? [b.ordered, b.index] : null))).toEqual([
      [true, 1],
      [true, 2],
    ])
  })
})

describe('stripCommonRegulations — 협회장기', () => {
  const result = stripCommonRegulations(ASSOCIATION)

  it('경기 규정과 등급 기준표를 모두 찾아 제거한다', () => {
    expect(result.removedMatchRules).toBe(true)
    expect(result.removedRatingTable).toBe(true)
    expect(result.html).not.toMatch(/경기 규정 \(개인전/)
    expect(result.html).not.toMatch(/7\. 기타 규정/)
    expect(result.html).not.toMatch(/개인 등급 기준표/)
    expect(result.html).not.toMatch(/8점 대상자/)
  })

  it('대회 안내·문의처는 남긴다', () => {
    expect(result.html).toMatch(/대회 안내 사항/)
    expect(result.html).toMatch(/망원유수지 체육공원 주차/)
    expect(result.html).toMatch(/경기위원장: 김용재/)
  })

  it('두 블록 사이의 대회별 내용(부서별 참가조건)은 그대로 남긴다', () => {
    expect(result.html).toMatch(/\[부서별 참가조건 및 자격\]/)
    expect(result.html).toMatch(/1\. 마스터부 참가 기준/)
    expect(result.html).toMatch(/5\. 출전 자격/)
    expect(result.html).toMatch(/2026년 1월 31일 기준/)
  })

  it('떼어낸 조각은 제목으로 시작하고 7절까지 포함한다', () => {
    expect(result.removed.matchRules).toMatch(/^<h2><strong>경기 규정/)
    expect(result.removed.matchRules).toMatch(/7\. 기타 규정 및 운영 방침/)
    expect(result.removed.ratingTable).toMatch(/개인 등급 기준표/)
    expect(result.removed.ratingTable).toMatch(/동호인 지도자/)
  })

  it('끝에 남는 빈 문단·구분선은 정리한다', () => {
    expect(result.html).not.toMatch(/(<p><\/p>|<hr>)$/)
  })
})

describe('stripCommonRegulations — 구청장기', () => {
  const result = stripCommonRegulations(DISTRICT)

  it('두 블록을 제거하고 안내·문의처만 남긴다', () => {
    expect(result.removedMatchRules).toBe(true)
    expect(result.removedRatingTable).toBe(true)
    expect(result.html).toMatch(/대회 안내 사항/)
    expect(result.html).toMatch(/사무장: 허정학/)
    expect(result.html).not.toMatch(/경기 규정/)
    expect(result.html).not.toMatch(/등급 기준표/)
    expect(result.html).not.toMatch(/동호인 지도자/)
  })

  it('h2 로 된 등급표 제목도 인식한다', () => {
    expect(result.removed.ratingTable).toMatch(/^<h2>/)
  })
})

describe('stripCommonRegulations — 경계 케이스', () => {
  it('공통 규정이 없으면 입력을 그대로 돌려준다', () => {
    const html = '<p>대회 안내</p><ul><li><p>문의: 000</p></li></ul>'
    const result = stripCommonRegulations(html)
    expect(result.html).toBe(html)
    expect(result.removedMatchRules).toBe(false)
    expect(result.removedRatingTable).toBe(false)
    expect(hasCommonRegulations(html)).toBe(false)
  })

  it('"규정" 단어만 있는 일반 문단은 건드리지 않는다', () => {
    const html = '<p>대회 규정은 추후 공지합니다.</p>'
    expect(hasCommonRegulations(html)).toBe(false)
  })

  it('hasCommonRegulations 는 null/빈 문자열에 false', () => {
    expect(hasCommonRegulations(null)).toBe(false)
    expect(hasCommonRegulations('')).toBe(false)
    expect(hasCommonRegulations(ASSOCIATION)).toBe(true)
  })

  it('등급표가 경기 규정보다 앞에 있어도 둘 다 제거한다', () => {
    const html =
      '<p>안내</p><h2>마포구 대회 개인 등급 기준표</h2><p><strong>8점 대상자</strong></p><ul><li><p>x</p></li></ul>' +
      '<h2>경기 규정 (공동 적용)</h2><h2>1. 규정</h2><ul><li><p>y</p></li></ul><p>후기</p>'
    const result = stripCommonRegulations(html)
    expect(result.html).toBe('<p>안내</p><p>후기</p>')
  })
})

describe('stripCommonRegulations — 시니어대회 (등급표 제목이 두 번 나오는 경우)', () => {
  const SENIOR = fixture('senior-2026.html')

  it('본문 없는 "개인 등급 기준표" 제목은 남기고, N점 대상자가 이어지는 진짜 등급표만 제거한다', () => {
    const result = stripCommonRegulations(SENIOR)
    expect(result.removedMatchRules).toBe(true)
    expect(result.removedRatingTable).toBe(true)
    const headings = splitTopLevelBlocks(result.html)
      .filter((b) => /^h[1-6]$/.test(b.tag))
      .map((b) => b.text)
    // 부서별 참가 기준 위에 붙어 있던 제목(본문 없음)은 유지
    expect(headings[0]).toMatch(/개인 등급 기준표/)
    expect(headings).toContain('1. 마스터부 참가 기준')
    expect(headings).toContain('5. 출전 자격')
    // 경기 규정 1~7절과 "N점 대상자" 행은 모두 제거
    expect(headings.some((h) => /^\d+\.\s*(선수 출전|예선|경기 방식|출전 지연|부정 선수|이의 제기|기타 규정)/.test(h))).toBe(false)
    expect(result.html).not.toMatch(/점\s*대상자/)
    expect(result.html).not.toMatch(/출전 불가 대상자/)
  })
})

describe('stripCommonRegulations — 체육회장배 (제N조 조문 형식)', () => {
  const SPORTS = fixture('sports-council-2026.html')

  it('"제1조~제8조·①~④·부칙" 형식의 경기 규정 본문을 제목과 함께 제거하고 부서별 참가조건은 남긴다', () => {
    const result = stripCommonRegulations(SPORTS)
    expect(result.removedMatchRules).toBe(true)
    const headings = splitTopLevelBlocks(result.html)
      .filter((b) => /^h[1-6]$/.test(b.tag))
      .map((b) => b.text)
    expect(headings).toEqual([
      '대회 안내 사항',
      '대회문의',
      '[부서별 참가조건 및 자격]',
      '1. 마스터부 참가 기준',
      '2. 챌린저부 참가 기준',
      '참가 자격 조건 (아래 중 하나 이상 해당 시 가능)',
      '3. 퓨처스부 참가 기준',
      '참가 자격 조건',
      '4. 여자부',
      '5. 출전 자격',
    ])
    expect(result.removed.matchRules).toMatch(/제7조/)
    expect(result.removed.matchRules).toMatch(/부칙/)
  })
})

describe('stripCommonRegulations — 제목만 있고 본문이 없는 경우', () => {
  it('"경기 규정" 제목 뒤에 규정 본문이 없으면 아무것도 제거하지 않는다', () => {
    const html = '<h2>경기 규정 (공동 적용)</h2><p>추후 공지</p>'
    const result = stripCommonRegulations(html)
    expect(result.html).toBe(html)
    expect(result.removedMatchRules).toBe(false)
    expect(hasCommonRegulations(html)).toBe(false)
  })
})
