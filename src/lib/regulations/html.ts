/**
 * TipTap(ProseMirror) 출력 HTML을 다루는 순수 유틸
 *
 * 1. splitTopLevelBlocks — 최상위 블록(p/h1~h6/ul/ol/hr …) 단위로 분리
 * 2. htmlToPdfBlocks    — @react-pdf/renderer 가 그릴 수 있는 평면 블록 모델로 변환
 * 3. stripCommonRegulations — 대회 description 에 복사돼 있던 공통 규정
 *    ("경기 규정 (개인전·단체전 공동 적용)", "마포구 대회 개인 등급 기준표")을 떼어낸다
 *
 * DOM 파서 없이 정규식 스캐너로 처리한다. TipTap 출력은 항상 정규화된(닫는 태그가 있는)
 * HTML 이므로 충분하며, 서버 스크립트·vitest 어디서든 의존성 없이 돌릴 수 있다.
 */

// ────────────────────────────────────────────────────────────
// 블록 분리
// ────────────────────────────────────────────────────────────

export interface HtmlBlock {
  /** 소문자 태그명 — 태그 밖의 텍스트 조각은 '#text' */
  tag: string
  /** 블록 전체 HTML (outerHTML) */
  html: string
  /** 태그를 제거하고 엔티티를 풀어낸 텍스트 (공백 정규화) */
  text: string
}

/** 닫는 태그가 없는 요소 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g
const HEADING_RE = /^h[1-6]$/
const LIST_TAGS = new Set(['ul', 'ol'])

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: '\u00a0',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  middot: '·',
}

/** HTML 엔티티 디코딩 (TipTap 이 내보내는 범위만) */
export function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      return String.fromCodePoint(parseInt(body.slice(2), 16))
    }
    if (body.startsWith('#')) {
      return String.fromCodePoint(parseInt(body.slice(1), 10))
    }
    return NAMED_ENTITIES[body] ?? whole
  })
}

/**
 * 태그 제거 → 텍스트.
 * `<br>` 은 줄바꿈으로 남기고, 그 외 공백은 한 칸으로 정규화한다.
 */
export function extractText(html: string): string {
  // br 과 블록 닫힘(</p>, </li>, </h2> …)은 줄바꿈으로 — 인접 문단이 한 단어로 붙지 않게
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6]|div|tr|blockquote)>/gi, '\n')
  const stripped = withBreaks.replace(/<[^>]+>/g, '')
  return decodeEntities(stripped)
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t\r\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 최상위 블록 단위로 분리 — 깊이 0에서 열린 태그가 다시 깊이 0으로 닫힐 때마다 블록 1개 */
export function splitTopLevelBlocks(html: string): HtmlBlock[] {
  const blocks: HtmlBlock[] = []
  let depth = 0
  let blockStart = -1
  let blockTag = ''
  let cursor = 0

  const pushText = (from: number, to: number) => {
    const raw = html.slice(from, to)
    if (raw.trim().length === 0) return
    blocks.push({ tag: '#text', html: raw, text: extractText(raw) })
  }

  TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TAG_RE.exec(html)) !== null) {
    const [whole, closingSlash, rawName, selfClosing] = match
    const name = rawName.toLowerCase()
    const start = match.index
    const end = start + whole.length
    const isVoid = VOID_TAGS.has(name) || selfClosing === '/'

    if (depth === 0) {
      pushText(cursor, start)
    }

    if (closingSlash === '/') {
      if (depth > 0) depth -= 1
      if (depth === 0 && blockStart >= 0) {
        const outer = html.slice(blockStart, end)
        blocks.push({ tag: blockTag, html: outer, text: extractText(outer) })
        blockStart = -1
        cursor = end
      }
      continue
    }

    if (isVoid) {
      if (depth === 0) {
        blocks.push({ tag: name, html: whole, text: '' })
        cursor = end
      }
      continue
    }

    if (depth === 0) {
      blockStart = start
      blockTag = name
    }
    depth += 1
  }

  if (depth === 0) pushText(cursor, html.length)
  // 닫히지 않은 블록이 남으면 그대로 1개 블록으로 보존 (데이터 손실 방지)
  if (blockStart >= 0) {
    const outer = html.slice(blockStart)
    blocks.push({ tag: blockTag, html: outer, text: extractText(outer) })
  }
  return blocks
}

/** outerHTML 에서 바깥 태그 한 겹을 벗긴 innerHTML */
export function innerHtml(block: HtmlBlock): string {
  if (block.tag === '#text') return block.html
  const open = block.html.match(/^<[a-zA-Z][a-zA-Z0-9-]*\b[^>]*>/)
  if (!open) return block.html
  const closeIdx = block.html.lastIndexOf('</')
  if (closeIdx < open[0].length) return ''
  return block.html.slice(open[0].length, closeIdx)
}

// ────────────────────────────────────────────────────────────
// PDF 블록 변환
// ────────────────────────────────────────────────────────────

export type PdfBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list-item'; depth: number; ordered: boolean; index: number; text: string }

function listToPdfBlocks(list: HtmlBlock, depth: number, out: PdfBlock[]): void {
  const ordered = list.tag === 'ol'
  const items = splitTopLevelBlocks(innerHtml(list)).filter((b) => b.tag === 'li')
  items.forEach((li, idx) => {
    const children = splitTopLevelBlocks(innerHtml(li))
    // li 직속 텍스트(p 등)와 중첩 리스트를 구분
    const ownText = children
      .filter((c) => !LIST_TAGS.has(c.tag))
      .map((c) => c.text)
      .filter(Boolean)
      .join('\n')
    if (ownText) {
      out.push({ type: 'list-item', depth, ordered, index: idx + 1, text: ownText })
    }
    children
      .filter((c) => LIST_TAGS.has(c.tag))
      .forEach((nested) => listToPdfBlocks(nested, depth + 1, out))
  })
}

/** TipTap HTML → PDF 평면 블록. hr 과 빈 문단은 버린다 */
export function htmlToPdfBlocks(html: string): PdfBlock[] {
  const out: PdfBlock[] = []
  for (const block of splitTopLevelBlocks(html)) {
    if (LIST_TAGS.has(block.tag)) {
      listToPdfBlocks(block, 0, out)
      continue
    }
    if (block.tag === 'hr' || block.tag === 'br') continue
    if (!block.text) continue
    if (HEADING_RE.test(block.tag)) {
      out.push({ type: 'heading', level: Number(block.tag[1]), text: block.text })
      continue
    }
    out.push({ type: 'paragraph', text: block.text })
  }
  return out
}

// ────────────────────────────────────────────────────────────
// description 에서 공통 규정 분리
// ────────────────────────────────────────────────────────────

const MATCH_RULES_TITLE_RE = /경기\s*규정/
const COMMON_APPLY_RE = /공동\s*적용/
const RATING_TABLE_TITLE_RE = /개인\s*등급\s*기준표/
const NUMBERED_HEADING_RE = /^\s*\d+\.\s*\S/
const RATING_ROW_RE = /(점\s*대상자|공동\s*적용|출전\s*불가\s*대상자)/

function isHeadingLike(block: HtmlBlock): boolean {
  return HEADING_RE.test(block.tag) || block.tag === 'p'
}

function isEmptyBlock(block: HtmlBlock): boolean {
  return block.text === '' && (block.tag === 'p' || HEADING_RE.test(block.tag))
}

function isSeparator(block: HtmlBlock): boolean {
  return block.tag === 'hr' || isEmptyBlock(block)
}

export function isMatchRulesHeading(block: HtmlBlock): boolean {
  return (
    isHeadingLike(block) &&
    MATCH_RULES_TITLE_RE.test(block.text) &&
    COMMON_APPLY_RE.test(block.text)
  )
}

export function isRatingTableHeading(block: HtmlBlock): boolean {
  return isHeadingLike(block) && RATING_TABLE_TITLE_RE.test(block.text)
}

/** "경기 규정" 제목 다음부터 번호 소제목(1.~7.)·목록·구분선이 이어지는 동안 소비 */
function matchRulesEnd(blocks: HtmlBlock[], start: number): number {
  let i = start + 1
  while (i < blocks.length) {
    const b = blocks[i]
    const continues =
      isSeparator(b) ||
      LIST_TAGS.has(b.tag) ||
      (HEADING_RE.test(b.tag) && NUMBERED_HEADING_RE.test(b.text))
    if (!continues) break
    i += 1
  }
  return i
}

/** "개인 등급 기준표" 제목 다음부터 "N점 대상자" 문단·목록·구분선이 이어지는 동안 소비 */
function ratingTableEnd(blocks: HtmlBlock[], start: number): number {
  let i = start + 1
  while (i < blocks.length) {
    const b = blocks[i]
    const continues =
      isSeparator(b) ||
      LIST_TAGS.has(b.tag) ||
      (isHeadingLike(b) && RATING_ROW_RE.test(b.text))
    if (!continues) break
    i += 1
  }
  return i
}

export interface StripResult {
  /** 공통 규정을 떼어낸 HTML. 아무것도 못 찾았으면 입력 그대로 */
  html: string
  removedMatchRules: boolean
  removedRatingTable: boolean
  /** 떼어낸 조각 (검토용) */
  removed: { matchRules: string | null; ratingTable: string | null }
}

/**
 * 대회 description 에서 공통 규정 블록을 제거한다.
 * 그 사이에 끼어 있는 대회별 내용(예: 부서별 참가조건)은 그대로 남긴다.
 */
export function stripCommonRegulations(html: string): StripResult {
  const blocks = splitTopLevelBlocks(html)
  const drop = new Set<number>()
  let matchRulesHtml: string | null = null
  let ratingTableHtml: string | null = null

  const matchStart = blocks.findIndex(isMatchRulesHeading)
  if (matchStart >= 0) {
    const end = matchRulesEnd(blocks, matchStart)
    for (let i = matchStart; i < end; i += 1) drop.add(i)
    matchRulesHtml = blocks.slice(matchStart, end).map((b) => b.html).join('')
  }

  const ratingStart = blocks.findIndex((b, i) => !drop.has(i) && isRatingTableHeading(b))
  if (ratingStart >= 0) {
    const end = ratingTableEnd(blocks, ratingStart)
    for (let i = ratingStart; i < end; i += 1) drop.add(i)
    ratingTableHtml = blocks.slice(ratingStart, end).map((b) => b.html).join('')
  }

  if (drop.size === 0) {
    return {
      html,
      removedMatchRules: false,
      removedRatingTable: false,
      removed: { matchRules: null, ratingTable: null },
    }
  }

  const kept = blocks.filter((_, i) => !drop.has(i))
  // 끝에 남은 구분선·빈 문단 정리
  while (kept.length > 0 && isSeparator(kept[kept.length - 1])) kept.pop()

  return {
    html: kept.map((b) => b.html).join(''),
    removedMatchRules: matchRulesHtml !== null,
    removedRatingTable: ratingTableHtml !== null,
    removed: { matchRules: matchRulesHtml, ratingTable: ratingTableHtml },
  }
}

/** description 에 공통 규정이 들어 있는지 (정리 스크립트의 대상 판별용) */
export function hasCommonRegulations(html: string | null | undefined): boolean {
  if (!html) return false
  const blocks = splitTopLevelBlocks(html)
  return blocks.some((b) => isMatchRulesHeading(b) || isRatingTableHeading(b))
}
