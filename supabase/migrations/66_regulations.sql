-- Migration 66: 협회 공통 "대회 운영 규정" 상설 저장소
--   - regulations          : 규정 섹션 (경기 규정, 개인 등급 기준표, 총회 의결 사항 …) — key 로 식별, HTML 본문
--   - regulation_revisions : 개정 이력 (의결일 · 의결 기구 · 내용) — /regulations 하단 표
--   대회별 요강(tournaments.description)에 복사돼 있던 공통 규정을 한 곳에서 관리하고,
--   대회 상세 페이지·요강 PDF·/regulations 가 같은 데이터를 참조한다.
--   변경은 ADMIN 이상만 (Server Action src/lib/regulations/actions.ts).

-- ============================================================================
-- 테이블
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.regulations (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key                TEXT NOT NULL UNIQUE CHECK (key ~ '^[A-Z][A-Z0-9_]*$'),
  title              TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  body_html          TEXT NOT NULL DEFAULT '',
  effective_from     DATE,
  display_order      INTEGER NOT NULL DEFAULT 0,
  is_active          BOOLEAN NOT NULL DEFAULT true,
  show_on_tournament BOOLEAN NOT NULL DEFAULT true,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  public.regulations IS '협회 공통 대회 운영 규정 섹션 — 대회 요강에서 분리한 상설 규정';
COMMENT ON COLUMN public.regulations.key IS '코드에서 참조하는 식별자 (MATCH_RULES / RATING_TABLE / ASSEMBLY_DECISIONS …)';
COMMENT ON COLUMN public.regulations.body_html IS 'TipTap 에디터 HTML. 어드민만 작성';
COMMENT ON COLUMN public.regulations.effective_from IS '시행일';
COMMENT ON COLUMN public.regulations.show_on_tournament IS '대회 상세 페이지·요강 PDF 에 함께 노출할지';

CREATE TABLE IF NOT EXISTS public.regulation_revisions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  regulation_id  UUID REFERENCES public.regulations(id) ON DELETE SET NULL,
  decided_at     DATE NOT NULL,
  decided_by     TEXT NOT NULL CHECK (char_length(decided_by) BETWEEN 1 AND 100),
  content        TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 1000),
  effective_from DATE,
  display_order  INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  public.regulation_revisions IS '대회 운영 규정 개정 이력 — 의결일·의결 기구·내용';
COMMENT ON COLUMN public.regulation_revisions.regulation_id IS '특정 섹션에 대한 개정이면 연결, 규정 전반이면 NULL';
COMMENT ON COLUMN public.regulation_revisions.decided_by IS '의결 기구 (예: 2026년도 정기대의원총회, 이사회)';

CREATE TRIGGER update_regulations_updated_at
  BEFORE UPDATE ON public.regulations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

CREATE INDEX IF NOT EXISTS idx_regulations_active_order
  ON public.regulations (display_order) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_regulation_revisions_decided_at
  ON public.regulation_revisions (decided_at DESC, display_order);

-- ============================================================================
-- RLS — 읽기는 공개(비로그인 포함), 변경은 ADMIN 이상
-- ============================================================================

ALTER TABLE public.regulations          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.regulation_revisions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can view active regulations"
  ON public.regulations FOR SELECT TO anon, authenticated
  USING (is_active = true);

CREATE POLICY "Anyone can view regulation revisions"
  ON public.regulation_revisions FOR SELECT TO anon, authenticated
  USING (true);

CREATE POLICY "Admins manage regulations"
  ON public.regulations FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('ADMIN', 'SUPER_ADMIN'))
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('ADMIN', 'SUPER_ADMIN'))
  );

CREATE POLICY "Admins manage regulation revisions"
  ON public.regulation_revisions FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('ADMIN', 'SUPER_ADMIN'))
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('ADMIN', 'SUPER_ADMIN'))
  );

-- ============================================================================
-- 초기 데이터
--   출처 1) 2026 협회장기 대회 페이지(e608dacb-6b07-4e5b-8451-77ef71050ae3) description 의
--          "경기 규정 (개인전·단체전 공동 적용)" / "마포구 대회 개인 등급 기준표"
--   출처 2) 「마포구테니스협회 대회 운영 규정」(2026-12-19 문서화, 구글 드라이브 00.기타\규정)
--          제3조~제7조 — 2026-01-21 정기대의원총회 의결 사항
--   ON CONFLICT DO NOTHING: 재실행해도 어드민이 수정한 본문을 덮어쓰지 않는다
-- ============================================================================

INSERT INTO public.regulations (key, title, body_html, effective_from, display_order, show_on_tournament)
VALUES
(
  'MATCH_RULES',
  '경기 규정 (개인전·단체전 공동 적용)',
  $html$<h3>1. 선수 출전 및 신분 규정</h3><ul><li><p>경기 시작 전 상대 팀의 출전 선수 여부를 반드시 확인한다.</p></li><li><p>모든 선수는 신분 확인을 위해 <strong>신분증 등 증빙 자료</strong>를 반드시 소지한다.</p></li><li><p>집행부의 신분 확인 요청에 불응할 경우 해당 경기는 <strong>기권 처리</strong>된다.</p></li><li><p><strong>집행부의 판단에 따라 참가자의 회비 납부 내역 증빙을 요청할 수 있다. 최근 3개월간의 회비 납부 내역을 확인하며, 확인이 불가능하면 부정 선수로 간주한다.</strong></p></li><li><p><strong>단체전의 경우 1년간 한 클럽 소속으로 참가 가능하다.</strong></p></li><li><p>모든 참가자는 반드시 지정된 시간에 참석해야 하며 <strong>시간 엄수</strong>를 철저히 지켜야 한다.</p></li></ul><h3>2. 예선 및 순위 결정 규정</h3><ul><li><p>예선 리그에서 <strong>두 팀이 동률일 경우</strong> → <strong>승자승 원칙 적용</strong></p></li><li><p><strong>세 팀 이상이 동률일 경우</strong> → 동률 팀 간 아래 순서로 순위 결정</p><ol><li><p>게임 득실률</p></li><li><p>승자승</p></li><li><p>연장자 순서</p></li></ol></li></ul><h3>3. 경기 방식 및 진행 규정</h3><ul><li><p>모든 경기는 <strong>단판 세트 / 노애드(No-Ad) 룰</strong>로 진행된다.</p></li><li><p>게임 스코어가 <strong>5:5</strong>일 경우 → <strong>타이브레이크 적용</strong></p></li><li><p>모든 경기는 <strong>셀프 저지(Self-Judging)</strong> 방식으로 진행되며, 각 선수는 자신의 코트에서 발생한 <strong>인/아웃 판정</strong>을 정직하게 수행해야 한다.</p></li><li><p>선수는 로빙엄파이어의 판정에 따라야 하며, 이 제도 하에서는 선수 간의 신사적인 셀프 판정이 우선시된다.</p></li></ul><h3>4. 출전 지연 및 부상 처리</h3><ul><li><p>선수 출전 호명 후 <strong>5분 이내 미출전 시</strong> → 해당 조는 <strong>기권패 처리</strong></p></li><li><p>경기 도중 부상 발생 시 → 팀당 <strong>회당 2회, 회당 5분 이내</strong> 휴식 시간 허용</p></li><li><p>허용된 시간을 초과할 경우 해당 팀은 <strong>기권 처리</strong></p></li></ul><h3>5. 부정 선수 및 징계</h3><ul><li><p>부정 선수에 대한 의문이 있을 경우 <strong>반드시 경기 시작 전에 이의 제기</strong>한다.</p></li><li><p>부정 선수로 <strong>판명될 경우</strong>:</p><ul><li><p>해당 팀은 <strong>몰수패 처리</strong></p></li><li><p><strong>경기 종료 후라도</strong> 수령한 상금 및 상품은 <strong>회수</strong></p></li></ul></li><li><p><strong>해당 클럽은 1년간 대회 출전 정지, 해당 선수는 모든 클럽에서 영구 제적 처리된다.</strong></p></li><li><p>모든 징계는 <strong>마포구테니스협회 소청위원회</strong> 결정에 따른다.</p></li></ul><h3>6. 이의 제기 및 항의 절차</h3><ul><li><p>상대 선수 또는 클럽에 대한 이의 제기는 <strong>경기 시작 전</strong>, <strong>대표자 1인만</strong> 제기할 수 있다.</p></li><li><p>이의 제기는 반드시 <strong>6하 원칙</strong>(누가, 언제, 어디서, 무엇을, 어떻게, 왜)에 따라 <strong>명확한 자료를 제출한 경우에만 인정</strong>된다.</p></li><li><p>심판 판정 또는 경기 운영 전반에 대해 불복하거나 난동 등으로 <strong>경기에 지장을 초래하는 팀은 모든 경기 몰수패 처리</strong>된다.</p></li></ul><h3>7. 기타 규정 및 운영 방침</h3><ul><li><p>본 규정에 명시되지 않은 사항은 <strong>집행부의 유권 해석</strong>과 <strong>대한테니스협회 규정</strong>에 따른다.</p></li><li><p>이에 대한 <strong>불복 또는 이의 제기는 불허</strong>한다.</p></li></ul>$html$,
  NULL,
  10,
  true
),
(
  'RATING_TABLE',
  '마포구 대회 개인 등급 기준표 (개인전·단체전 공동 적용)',
  $html$<h3>8점 대상자</h3><ul><li><p>전국대회(오픈부, 베테랑부, 신인부) 3회 이상 우승자</p></li><li><p>초등학교 이하 테니스 선수 출신</p></li><li><p>소프트테니스 선수 출신</p></li></ul><h3>7점 대상자</h3><ul><li><p>전국대회 3회 이상 우승자 중 60세 이상 또는 우승 후 8년 경과된 동호인</p></li></ul><h3>6점 대상자</h3><ul><li><p>전국대회(오픈부, 베테랑부, 신인부) 우승자</p></li><li><p>소청위원회에서 확인된 동호인</p></li></ul><h3>5점 대상자</h3><ul><li><p>전국대회 우승 후 5년 경과된 동호인</p></li><li><p>마포구 마스터부 개인전 우승, 준우승자</p></li><li><p>전국대회 입상자</p></li></ul><h3>4점 대상자</h3><ul><li><p>마포구 챌린저부 (단체전, 개인전) 우승, 준우승자</p></li><li><p>마포구 마스터부 우승/준우승 후 5년 경과된 동호인</p></li><li><p>전국대회 입상자 중 4년 경과된 동호인</p></li><li><p>마포구 마스터부 해당 동호인</p></li><li><p>소청위원회에서 확인된 동호인</p></li><li><p><strong>전국대회 입상자는 60세 이상 시 3점으로 내려가지 않음</strong></p></li></ul><h3>3점 대상자</h3><ul><li><p>위 4점 기준 중 60세 이상 동호인</p></li><li><p>소청위원회에서 확인된 동호인</p></li></ul><h3>2점 대상자</h3><ul><li><p>마포구 챌린저부 해당 동호인</p></li><li><p>국화부 동호인</p></li></ul><h3>1점 대상자</h3><ul><li><p>개나리부</p></li></ul><h3>기타 (출전 불가 대상자)</h3><ul><li><p>중학교 이상 테니스 선수 출신, 동호인 지도자</p></li></ul>$html$,
  NULL,
  20,
  true
),
(
  'ASSEMBLY_DECISIONS',
  '협회비·참가비·출전 자격 (2026년 정기대의원총회 의결)',
  -- TODO(확인 필요): 제5조 퓨처스부 출전 자격은 두 출처가 다르다.
  --   · 총회 의결(규정 문서): 만 65세 이상 출전 불가 · 남성은 구력 5년 이하만 · 여성은 제한 없음(국화 2점·개나리 1점)
  --   · 2026 대회 요강(협회장기/구청장기): 2021년(구청장기는 2022년) 이후 입문한 동호인, 나이 불문
  --   어느 쪽을 상설 규정으로 할지 확정되면 아래 "확인 중" 문단을 교체한다 (어드민 > 규정 관리에서도 수정 가능).
  $html$<h3>제3조 (협회비)</h3><p>① 클럽이 협회에 납부하는 연간 협회비는 대회 참가 팀 수와 관계없이 <strong>클럽당 연 100,000원</strong>으로 한다.</p><p>② 협회비의 납부 시기와 방법은 협회가 매년 정하여 안내한다.</p><h3>제4조 (참가비)</h3><p>① 단체전 참가비는 <strong>팀당 50,000원</strong>으로 한다.</p><p>② 개인전 참가비는 <strong>30,000원</strong>으로 한다.</p><p>③ 참가비는 대회 요강에서 정하는 기한까지 납부하여야 한다.</p><h3>제5조 (퓨처스부 출전 자격)</h3><p><em>※ 퓨처스부 출전 자격 조항은 총회 의결 내용과 대회 요강의 기준이 달라 확인 중입니다. 확정 후 게시합니다.</em></p><h3>제6조 (단일 클럽 출전)</h3><p>① 단체전은 한 해 동안 <strong>하나의 클럽 소속으로만</strong> 출전할 수 있다.</p><p>② 같은 해에 서로 다른 클럽 소속으로 단체전에 출전한 선수는 부정 선수로 볼 수 있다.</p><h3>제7조 (회비 납부 증명)</h3><p>① 대회 운영진은 공정한 경기 운영을 위하여 필요하다고 판단하는 경우 참가 선수에게 <strong>소속 클럽 회비 납부 내역의 증빙</strong>을 요청할 수 있다.</p><p>② <strong>최근 3개월간</strong>의 회비 납부 내역이 확인되지 않는 선수는 부정 선수로 보아 출전을 제한할 수 있다.</p>$html$,
  DATE '2026-01-21',
  30,
  true
)
ON CONFLICT (key) DO NOTHING;

-- 개정 이력 — 2026-01-21 정기대의원총회 심의 의결안건 제3항(대회 요강 변경의 건)
INSERT INTO public.regulation_revisions (regulation_id, decided_at, decided_by, content, effective_from, display_order)
SELECT r.id, v.decided_at, v.decided_by, v.content, v.effective_from, v.display_order
FROM (VALUES
  (DATE '2026-01-21', '2026년도 정기대의원총회', '협회비: 대회 참가 팀 수와 관계없이 클럽당 연 100,000원 (제3조)', DATE '2026-01-21', 1),
  (DATE '2026-01-21', '2026년도 정기대의원총회', '참가비: 단체전 팀당 50,000원, 개인전 30,000원 (제4조)', DATE '2026-01-21', 2),
  (DATE '2026-01-21', '2026년도 정기대의원총회', '퓨처스부 출전 자격 신설 (제5조) — 세부 기준 확인 중', DATE '2026-01-21', 3),
  (DATE '2026-01-21', '2026년도 정기대의원총회', '단체전은 한 해 동안 하나의 클럽 소속으로만 출전 (제6조)', DATE '2026-01-21', 4),
  (DATE '2026-01-21', '2026년도 정기대의원총회', '운영진이 참가 선수에게 최근 3개월 회비 납부 증빙을 요청할 수 있음 (제7조)', DATE '2026-01-21', 5)
) AS v(decided_at, decided_by, content, effective_from, display_order)
JOIN public.regulations r ON r.key = 'ASSEMBLY_DECISIONS'
WHERE NOT EXISTS (SELECT 1 FROM public.regulation_revisions);

INSERT INTO public.regulation_revisions (regulation_id, decided_at, decided_by, content, effective_from, display_order)
SELECT NULL, DATE '2026-12-19', '사무국', '총회 의결 사항을 「마포구테니스협회 대회 운영 규정」 조문(제1~10조·부칙·별표)으로 문서화하고 홈페이지 상설 규정으로 게시', NULL, 6
WHERE NOT EXISTS (
  SELECT 1 FROM public.regulation_revisions WHERE decided_at = DATE '2026-12-19' AND decided_by = '사무국'
);
