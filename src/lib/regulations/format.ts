/**
 * DATE 컬럼(YYYY-MM-DD) 포맷 — 타임존 변환 없이 문자열을 그대로 분해한다.
 * (new Date('2026-01-21') 은 UTC 자정이라 서버 TZ 에 따라 하루 밀릴 수 있음)
 */
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/

export function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && ISO_DATE_RE.test(value)
}

/** '2026-01-21' → '2026년 1월 21일' */
export function formatRegulationDate(value: string | null | undefined): string {
  if (!value) return '-'
  const m = value.match(ISO_DATE_RE)
  if (!m) return value
  const [, y, mm, dd] = m
  return `${y}년 ${Number(mm)}월 ${Number(dd)}일`
}

/** '2026-01-21' → '2026.01.21' (PDF·표용) */
export function formatRegulationDateShort(value: string | null | undefined): string {
  if (!value) return '-'
  const m = value.match(ISO_DATE_RE)
  if (!m) return value
  const [, y, mm, dd] = m
  return `${y}.${mm}.${dd}`
}
