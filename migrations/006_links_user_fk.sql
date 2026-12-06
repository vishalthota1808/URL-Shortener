ALTER TABLE links
    ADD CONSTRAINT links_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

CREATE INDEX links_user_id_idx ON links(user_id);
