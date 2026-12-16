ALTER TABLE dschat_message_reactions DROP CONSTRAINT IF EXISTS dschat_message_reactions_user_id_fkey;
ALTER TABLE dschat_message_reactions DROP CONSTRAINT IF EXISTS dschat_message_reactions_unique;
ALTER TABLE dschat_message_reactions RENAME COLUMN user_id TO actor_id;
ALTER TABLE dschat_message_reactions ADD COLUMN actor_type TEXT NOT NULL DEFAULT 'user';
ALTER TABLE dschat_message_reactions ALTER COLUMN actor_type DROP DEFAULT;
ALTER TABLE dschat_message_reactions ADD CONSTRAINT dschat_message_reactions_actor_type_check
    CHECK (actor_type IN ('user', 'agent'));
ALTER TABLE dschat_message_reactions ADD CONSTRAINT dschat_message_reactions_actor_emoji_key
    UNIQUE (message_id, actor_type, actor_id, emoji);
