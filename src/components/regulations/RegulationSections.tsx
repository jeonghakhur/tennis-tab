import type { RegulationSectionData } from '@/lib/regulations/types'
import { formatRegulationDate } from '@/lib/regulations/format'

/** 섹션 앵커 id — 목차 링크·대회 페이지 딥링크에 공용 */
export function regulationAnchorId(key: string): string {
  return `reg-${key.toLowerCase().replace(/_/g, '-')}`
}

interface RegulationSectionsProps {
  sections: RegulationSectionData[]
  /**
   * page: /regulations 전문 — h2 + 본문을 모두 펼쳐 보여줌
   * tournament: 대회 상세 — 섹션별 <details> 로 접어 두고 제목만 노출
   */
  variant?: 'page' | 'tournament'
}

/**
 * 공통 규정 섹션 렌더러 (서버 컴포넌트)
 * body_html 은 어드민만 작성하는 TipTap 출력이며, 대회 description 과 같은 신뢰 수준으로 그대로 렌더링한다.
 */
export function RegulationSections({ sections, variant = 'page' }: RegulationSectionsProps) {
  if (sections.length === 0) return null

  if (variant === 'tournament') {
    return (
      <div className="space-y-3">
        {sections.map((section) => (
          <details
            key={section.key}
            id={regulationAnchorId(section.key)}
            className="group rounded-xl overflow-hidden"
            style={{ backgroundColor: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}
          >
            <summary
              className="flex items-center justify-between gap-3 px-5 py-4 cursor-pointer list-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--accent-color) focus-visible:ring-inset"
              style={{ color: 'var(--text-primary)' }}
            >
              <h3 className="text-base md:text-lg font-bold">{section.title}</h3>
              <svg
                className="w-5 h-5 flex-shrink-0 transition-transform group-open:rotate-180"
                style={{ color: 'var(--text-muted)' }}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </summary>
            <div
              className="px-5 pb-5 pt-1 editor-content prose max-w-none prose-headings:font-bold"
              style={{ color: 'var(--text-primary)', borderTop: '1px solid var(--border-color)' }}
              dangerouslySetInnerHTML={{ __html: section.body_html }}
            />
          </details>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-10">
      {sections.map((section) => {
        const anchor = regulationAnchorId(section.key)
        const headingId = `${anchor}-heading`
        return (
          <section key={section.key} id={anchor} aria-labelledby={headingId} className="scroll-mt-24">
            <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 id={headingId} className="text-xl md:text-2xl font-bold" style={{ color: 'var(--text-primary)' }}>
                {section.title}
              </h2>
              {section.effective_from && (
                <p className="text-xs md:text-sm" style={{ color: 'var(--text-muted)' }}>
                  시행 {formatRegulationDate(section.effective_from)}
                </p>
              )}
            </div>
            <div
              className="rounded-xl p-6 md:p-8 editor-content prose max-w-none prose-headings:font-bold"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                border: '1px solid var(--border-color)',
                color: 'var(--text-primary)',
              }}
              dangerouslySetInnerHTML={{ __html: section.body_html }}
            />
          </section>
        )
      })}
    </div>
  )
}
