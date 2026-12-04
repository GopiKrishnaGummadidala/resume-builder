-- Optional display username; existing accounts continue signing in with email.
ALTER TABLE users ADD COLUMN IF NOT EXISTS username text NOT NULL DEFAULT '';
