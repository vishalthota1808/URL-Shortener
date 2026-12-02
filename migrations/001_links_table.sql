CREATE TABLE links(
    id BIGSERIAL PRIMARY KEY,
    short_code VARCHAR(20) UNIQUE NOT NULL, 
    original_url TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ, 
    user_id UUID,
    click_count BIGINT DEFAULT 0,
    is_active BOOLEAN DEFAULT TRUE
)