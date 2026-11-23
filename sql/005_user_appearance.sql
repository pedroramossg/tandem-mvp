-- Tandem MVP — User Appearance Preferences (App Accent & Avatar Ring Color)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS accent_color TEXT NOT NULL DEFAULT 'mint',
  ADD COLUMN IF NOT EXISTS avatar_ring_color TEXT NOT NULL DEFAULT 'mint';
