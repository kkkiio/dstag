CREATE TABLE IF NOT EXISTS "user" (
    "id" text NOT NULL PRIMARY KEY,
    "name" text NOT NULL,
    "email" text NOT NULL UNIQUE,
    "emailVerified" boolean NOT NULL,
    "image" text,
    "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "session" (
    "id" text NOT NULL PRIMARY KEY,
    "expiresAt" timestamptz NOT NULL,
    "token" text NOT NULL UNIQUE,
    "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamptz NOT NULL,
    "ipAddress" text,
    "userAgent" text,
    "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "account" (
    "id" text NOT NULL PRIMARY KEY,
    "accountId" text NOT NULL,
    "providerId" text NOT NULL,
    "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" timestamptz,
    "refreshTokenExpiresAt" timestamptz,
    "scope" text,
    "password" text,
    "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS "verification" (
    "id" text NOT NULL PRIMARY KEY,
    "identifier" text NOT NULL,
    "value" text NOT NULL,
    "expiresAt" timestamptz NOT NULL,
    "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS "passkey" (
    "id" text NOT NULL PRIMARY KEY,
    "name" text,
    "publicKey" text NOT NULL,
    "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
    "credentialID" text NOT NULL,
    "counter" integer NOT NULL,
    "deviceType" text NOT NULL,
    "backedUp" boolean NOT NULL,
    "transports" text,
    "createdAt" timestamptz,
    "aaguid" text
);

CREATE INDEX IF NOT EXISTS "session_userId_idx" ON "session" ("userId");

CREATE INDEX IF NOT EXISTS "account_userId_idx" ON "account" ("userId");

CREATE INDEX IF NOT EXISTS "verification_identifier_idx" ON "verification" ("identifier");

CREATE INDEX IF NOT EXISTS "passkey_userId_idx" ON "passkey" ("userId");

CREATE INDEX IF NOT EXISTS "passkey_credentialID_idx" ON "passkey" ("credentialID");

CREATE TABLE IF NOT EXISTS dschat_channel_members (
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    role VARCHAR(32) NOT NULL DEFAULT 'member'
        CHECK (role IN ('owner', 'admin', 'member', 'guest')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dropped_at TIMESTAMPTZ,
    PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE IF NOT EXISTS credentials (
    user_id VARCHAR(64) NOT NULL REFERENCES "user"(id),
    kind VARCHAR(16) NOT NULL,
    provider VARCHAR(64) NOT NULL DEFAULT '',
    identifier VARCHAR(255) NOT NULL,
    secret TEXT NOT NULL,
    verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT NOT NULL,
    last_used_at BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (kind, provider, identifier)
);

CREATE TABLE IF NOT EXISTS sessions (
    session_key VARCHAR(64) PRIMARY KEY,
    session_data TEXT NOT NULL,
    expires_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS dschat_tasks (
    id TEXT PRIMARY KEY NOT NULL,
    task_name TEXT NOT NULL,
    queue_name TEXT NOT NULL DEFAULT 'default' CHECK (queue_name <> ''),
    status TEXT NOT NULL DEFAULT 'ready',
    args JSONB NOT NULL,
    run_after BIGINT NOT NULL,
    enqueued_at BIGINT NOT NULL,
    started_at BIGINT,
    lease_expires_at BIGINT,
    finished_at BIGINT,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL,
    return_value JSONB,
    errors JSONB NOT NULL DEFAULT '[]',
    worker_ids JSONB NOT NULL DEFAULT '[]',
    CHECK (max_attempts >= 1),
    CHECK (attempts BETWEEN 0 AND max_attempts),
    CHECK ((status = 'running') = (lease_expires_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS dschat_tasks_ready_idx
    ON dschat_tasks (queue_name, run_after, enqueued_at, id)
    WHERE status = 'ready';

CREATE INDEX IF NOT EXISTS dschat_tasks_lease_idx
    ON dschat_tasks (queue_name, lease_expires_at, id)
    WHERE status = 'running';

CREATE TABLE IF NOT EXISTS dschat_messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    thread_root_id BIGINT,
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'agent', 'system')),
    author_id TEXT REFERENCES "user"(id),
    content TEXT NOT NULL CHECK (length(content) <= 16000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    edited_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ,
    UNIQUE (channel_id, id),
    FOREIGN KEY (channel_id, thread_root_id) REFERENCES dschat_messages(channel_id, id),
    CHECK ((author_type = 'user') = (author_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS dschat_messages_timeline_idx
    ON dschat_messages(channel_id, thread_root_id, id DESC);

CREATE TABLE IF NOT EXISTS file_objects (
    key TEXT PRIMARY KEY,
    hash TEXT NOT NULL,
    size BIGINT NOT NULL CHECK (size >= 0),
    content_type TEXT
);

CREATE TABLE IF NOT EXISTS dschat_attachments (
    id TEXT PRIMARY KEY NOT NULL,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    uploader_id TEXT NOT NULL REFERENCES "user"(id),
    message_id BIGINT REFERENCES dschat_messages(id),
    file_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
    size BIGINT NOT NULL CHECK (size > 0 AND size <= 10485760),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dschat_attachments_message_idx
    ON dschat_attachments(message_id);

CREATE INDEX IF NOT EXISTS dschat_attachments_channel_created_idx
    ON dschat_attachments(channel_id, created_at);

CREATE TABLE IF NOT EXISTS dschat_message_progress (
    message_id BIGINT PRIMARY KEY REFERENCES dschat_messages(id),
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    typing BOOLEAN NOT NULL DEFAULT FALSE,
    state TEXT CHECK (state IN ('forwarded', 'complete', 'failed', 'stopped', 'no_reply')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dschat_message_progress_channel_typing_idx
    ON dschat_message_progress(channel_id)
    WHERE typing;

CREATE TABLE IF NOT EXISTS dschat_read_states (
    user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    last_read_message_id BIGINT REFERENCES dschat_messages(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, channel_id)
);

CREATE TABLE IF NOT EXISTS dschat_drafts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
    channel_id BIGINT NOT NULL REFERENCES channels(id),
    thread_root_id BIGINT REFERENCES dschat_messages(id),
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS dschat_drafts_user_channel_idx
    ON dschat_drafts(user_id, channel_id);

CREATE TABLE IF NOT EXISTS dschat_message_reactions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    message_id BIGINT NOT NULL REFERENCES dschat_messages(id),
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent')),
    actor_id TEXT NOT NULL,
    emoji VARCHAR(64) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT dschat_message_reactions_actor_emoji_key
        UNIQUE (message_id, actor_type, actor_id, emoji)
);

CREATE INDEX IF NOT EXISTS dschat_message_reactions_agent_eyes_idx
    ON dschat_message_reactions(message_id)
    WHERE actor_type = 'agent' AND emoji = '👀';

CREATE TABLE IF NOT EXISTS login_links (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    expires_at BIGINT NOT NULL,
    bound_user_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_links_email_time ON login_links(email,created_at);
CREATE TABLE IF NOT EXISTS passkey_challenges (
    value TEXT PRIMARY KEY,
    nonce TEXT NOT NULL,
    rp_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    user_id TEXT,
    expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_activations (
    digest BYTEA PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE REFERENCES "user"(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL
);
