-- Migration 65: 클럽 대의원 지정
--   대의원은 협회에 보내는 클럽 대표 자격으로, 회장·총무 등 직책과 겸직 가능 → role enum이 아닌 별도 플래그
--   지정된 대의원이 없는 클럽은 회장(OWNER)이 대의원을 겸직한 것으로 간주 (앱 레이어에서 계산, 저장하지 않음)

ALTER TABLE public.club_members
  ADD COLUMN IF NOT EXISTS is_delegate BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.club_members.is_delegate
  IS '대의원 명시 지정 여부. 클럽에 지정자가 없으면 회장이 대의원 겸직(앱에서 계산)';

-- 대의원 조회는 소수 행만 대상 → 부분 인덱스
CREATE INDEX IF NOT EXISTS idx_club_members_delegate
  ON public.club_members (club_id)
  WHERE is_delegate = true;
