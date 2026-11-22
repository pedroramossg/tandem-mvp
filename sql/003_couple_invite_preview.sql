-- Persist pending invite code preview strictly while partner_b_id IS NULL so
-- the inviter can view/copy/share or regenerate it in Settings until paired.

ALTER TABLE couples
  ADD COLUMN IF NOT EXISTS invite_code_preview TEXT;

