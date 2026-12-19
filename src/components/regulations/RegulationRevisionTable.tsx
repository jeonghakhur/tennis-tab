import type { RegulationRevision } from '@/lib/regulations/types'
import { formatRegulationDateShort } from '@/lib/regulations/format'

interface RegulationRevisionTableProps {
  revisions: RegulationRevision[]
  /** regulation_id → 섹션 제목 (관련 섹션 표기용) */
  sectionTitleById?: Record<string, string>
}

/**
 * 개정 이력 표 (서버 컴포넌트)
 * 의결일 · 의결 기구 · 내용 · 시행일 — 모바일은 가로 스크롤
 */
export function RegulationRevisionTable({ revisions, sectionTitleById = {} }: RegulationRevisionTableProps) {
  if (revisions.length === 0) {
    return (
      <p className="rounded-xl p-6 text-sm text-center" style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-muted)' }}>
        등록된 개정 이력이 없습니다.
      </p>
    )
  }

  const cellStyle = { borderBottom: '1px solid var(--border-color)' }

  return (
    <div
      className="rounded-xl overflow-x-auto"
      style={{ backgroundColor: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}
    >
      <table className="w-full text-sm min-w-[560px]">
        <caption className="sr-only">대회 운영 규정 개정 이력 — 의결일, 의결 기구, 내용, 시행일</caption>
        <thead>
          <tr style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-muted)' }}>
            <th scope="col" className="text-left font-medium px-4 py-3 whitespace-nowrap" style={cellStyle}>의결일</th>
            <th scope="col" className="text-left font-medium px-4 py-3 whitespace-nowrap" style={cellStyle}>의결 기구</th>
            <th scope="col" className="text-left font-medium px-4 py-3" style={cellStyle}>내용</th>
            <th scope="col" className="text-left font-medium px-4 py-3 whitespace-nowrap" style={cellStyle}>시행일</th>
          </tr>
        </thead>
        <tbody style={{ color: 'var(--text-primary)' }}>
          {revisions.map((rev, idx) => {
            const isLast = idx === revisions.length - 1
            const rowCell = isLast ? undefined : cellStyle
            const sectionTitle = rev.regulation_id ? sectionTitleById[rev.regulation_id] : undefined
            return (
              <tr key={rev.id}>
                <td className="px-4 py-3 whitespace-nowrap align-top tabular-nums" style={rowCell}>
                  {formatRegulationDateShort(rev.decided_at)}
                </td>
                <td className="px-4 py-3 whitespace-nowrap align-top" style={rowCell}>{rev.decided_by}</td>
                <td className="px-4 py-3 align-top" style={rowCell}>
                  <p>{rev.content}</p>
                  {sectionTitle && (
                    <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>관련 섹션: {sectionTitle}</p>
                  )}
                </td>
                <td className="px-4 py-3 whitespace-nowrap align-top tabular-nums" style={rowCell}>
                  {formatRegulationDateShort(rev.effective_from ?? rev.decided_at)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
