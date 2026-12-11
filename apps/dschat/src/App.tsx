import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, LoaderCircle } from "lucide-react"

import { AccountMenu } from "@/components/auth/account-menu"
import { LoginScreen } from "@/components/auth/login-screen"
import { AgentStatusStrip } from "@/components/chat/agent-status-strip"
import { ChannelSidebar } from "@/components/chat/channel-sidebar"
import { Composer } from "@/components/chat/composer"
import { ConversationHeader } from "@/components/chat/conversation-header"
import { MessageList } from "@/components/chat/message-list"
import { ThreadPanel } from "@/components/chat/thread-panel"
import { WorkspaceRail } from "@/components/chat/workspace-rail"
import { Button } from "@/components/ui/button"
import { TooltipProvider } from "@/components/ui/tooltip"
import { actors } from "@/data/chat"
import { ApiError, getAuthStatus, workspaceApi } from "@/lib/api"
import { authClient } from "@/lib/auth-client"
import { mapWorkspace } from "@/lib/workspace-mapper"
import {
  buildAgentStatusItems,
  confirmPendingSend,
  countWaitingAssignments,
  createUserReply,
  createUserThread,
  failPendingSend,
  filterThreads,
  initialSyncState,
  markChannelRead,
  queuePendingSend,
  reconcileWorkspace,
  recordChannelRead,
  resolveApprovalWithOverlay,
  shouldHandoffToAgent,
  toggleReactionWithOverlay
} from "@/lib/workspace-state"
import type { CurrentUser } from "@/types/auth"
import type { ActorView, ApprovalStatus } from "@/types/workspace"

const POLL_INTERVAL_MS = 2000

function formatTime(date: Date) {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit"
  }).format(date)
}

function describeError(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

const localUser: CurrentUser = {
  id: "you",
  email: "local@dstag.dev",
  name: "Local User"
}

function userInitials(user: CurrentUser) {
  const words = user.name.trim().split(/\s+/).filter(Boolean)
  if (words.length > 1) {
    return `${words[0]![0]}${words.at(-1)![0]}`.toUpperCase()
  }
  return (words[0] ?? user.email).slice(0, 2).toUpperCase()
}

function actorForUser(user: CurrentUser, authEnabled: boolean): ActorView {
  const displayName = user.name.trim() || user.email.split("@")[0]!
  return {
    id: authEnabled ? user.email : "you",
    name: displayName,
    handle: user.email,
    initials: userInitials(user),
    color: "bg-emerald-600",
    role: "Member",
    status: "online",
    kind: "human"
  }
}

function LoadingScreen({ label }: { label: string }) {
  return (
    <main className="flex h-screen flex-col items-center justify-center gap-3 bg-background text-foreground">
      <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
      <p className="text-sm text-muted-foreground">{label}</p>
    </main>
  )
}

function WorkspaceApp({
  user,
  authEnabled
}: {
  user: CurrentUser
  authEnabled: boolean
}) {
  const [sync, setSync] = useState(initialSyncState)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null)
  const [openThreadId, setOpenThreadId] = useState<string | null>(null)
  const [draftsByChannel, setDraftsByChannel] = useState<
    Record<string, string>
  >({})
  const [searchQuery, setSearchQuery] = useState("")
  const localSequence = useRef(0)
  const hasLoadedRef = useRef(false)
  const currentActor = useMemo(
    () => actorForUser(user, authEnabled),
    [authEnabled, user]
  )
  const actorsById = useMemo(
    () => ({ ...actors, [currentActor.id]: currentActor }),
    [currentActor]
  )

  const workspace = sync.workspace
  const activeChannel =
    workspace.channels.find((channel) => channel.id === activeChannelId) ??
    workspace.channels[0]

  const activeThreads = useMemo(
    () =>
      activeChannel ? (workspace.threadsByChannel[activeChannel.id] ?? []) : [],
    [activeChannel, workspace.threadsByChannel]
  )
  const visibleThreads = useMemo(
    () => filterThreads(activeThreads, searchQuery),
    [activeThreads, searchQuery]
  )
  const openThread =
    activeThreads.find((thread) => thread.id === openThreadId) ?? null
  const statusItems = useMemo(
    () => buildAgentStatusItems(workspace.agentSessions, workspace.assignments),
    [workspace.agentSessions, workspace.assignments]
  )
  const waitingCount = countWaitingAssignments(workspace.assignments)
  const draft = activeChannel ? (draftsByChannel[activeChannel.id] ?? "") : ""

  const refresh = useCallback(async () => {
    try {
      const dto = await workspaceApi.getWorkspace()
      const server = mapWorkspace(dto)
      setSync((current) => reconcileWorkspace(server, current.overlay))
      hasLoadedRef.current = true
      setHasLoaded(true)
      setFatalError(null)
    } catch (error) {
      if (hasLoadedRef.current) {
        setSendError(describeError(error, "Workspace refresh failed"))
      } else {
        setFatalError(describeError(error, "Failed to load workspace"))
      }
    }
  }, [])

  useEffect(() => {
    void refresh()
    const interval = window.setInterval(() => void refresh(), POLL_INTERVAL_MS)
    return () => window.clearInterval(interval)
  }, [refresh])

  function nextLocalId(prefix: string) {
    localSequence.current += 1
    return `local-${prefix}-${localSequence.current}`
  }

  function markRead(channelId: string) {
    setSync((current) => {
      const channel = current.workspace.channels.find(
        (candidate) => candidate.id === channelId
      )
      return {
        workspace: markChannelRead(current.workspace, channelId),
        overlay: channel
          ? recordChannelRead(current.overlay, channel)
          : current.overlay
      }
    })
  }

  function selectChannel(channelId: string) {
    setActiveChannelId(channelId)
    setOpenThreadId(null)
    setSearchQuery("")
    markRead(channelId)
  }

  function openAssignment(assignmentId: string) {
    const assignment = workspace.assignments.find(
      (candidate) => candidate.id === assignmentId
    )
    if (!assignment) return

    setActiveChannelId(assignment.channelId)
    setOpenThreadId(assignment.threadId)
    setSearchQuery("")
    markRead(assignment.channelId)
  }

  function updateDraft(value: string) {
    if (!activeChannel) return
    setDraftsByChannel((current) => ({
      ...current,
      [activeChannel.id]: value
    }))
  }

  function sendMessage(text: string) {
    if (!activeChannel) return
    const channelId = activeChannel.id
    const clientMutationId = nextLocalId("send")
    const thread = createUserThread({
      id: nextLocalId("thread"),
      itemId: nextLocalId("trg"),
      channelId,
      authorId: currentActor.id,
      body: text,
      createdAtLabel: formatTime(new Date())
    })

    setSync((current) =>
      queuePendingSend(current, {
        clientMutationId,
        kind: "thread",
        channelId,
        threadId: thread.id,
        item: thread.root,
        optimisticThread: thread
      })
    )
    setDraftsByChannel((current) => ({ ...current, [channelId]: "" }))
    setSendError(null)

    if (shouldHandoffToAgent(text)) {
      setOpenThreadId(thread.id)
    }

    workspaceApi
      .postChannelMessage(channelId, text)
      .then((result) => {
        setSync((current) =>
          confirmPendingSend(current, clientMutationId, result)
        )
        setOpenThreadId((current) =>
          current === thread.id ? result.threadId : current
        )
        void refresh()
      })
      .catch((error) => {
        setSync((current) => failPendingSend(current, clientMutationId))
        setDraftsByChannel((current) => ({ ...current, [channelId]: text }))
        setSendError(describeError(error, "Failed to send message"))
      })
  }

  function sendReply(threadId: string, text: string) {
    if (!activeChannel) return
    const channelId = activeChannel.id
    const clientMutationId = nextLocalId("send")
    const reply = createUserReply({
      id: nextLocalId("trg"),
      channelId,
      threadId,
      authorId: currentActor.id,
      body: text,
      createdAtLabel: formatTime(new Date())
    })

    setSync((current) =>
      queuePendingSend(current, {
        clientMutationId,
        kind: "reply",
        channelId,
        threadId,
        item: reply
      })
    )
    setSendError(null)

    workspaceApi
      .postThreadReply(threadId, text)
      .then((result) => {
        setSync((current) =>
          confirmPendingSend(current, clientMutationId, result)
        )
        void refresh()
      })
      .catch((error) => {
        setSync((current) => failPendingSend(current, clientMutationId))
        setSendError(describeError(error, "Failed to send reply"))
      })
  }

  function toggleReactionHandler(itemId: string, emoji: string) {
    if (!activeChannel) return
    setSync((current) =>
      toggleReactionWithOverlay(current, activeChannel.id, itemId, emoji)
    )
  }

  function resolveApprovalHandler(
    itemId: string,
    resolution: Exclude<ApprovalStatus, "pending">
  ) {
    if (!activeChannel) return
    const thread = activeThreads.find(
      (candidate) =>
        candidate.root.id === itemId ||
        candidate.replies.some((reply) => reply.id === itemId)
    )
    if (!thread) return

    setSync((current) =>
      resolveApprovalWithOverlay(current, {
        channelId: activeChannel.id,
        threadId: thread.id,
        itemId,
        resolution,
        actorName: currentActor.name,
        replyId: nextLocalId("out"),
        createdAtLabel: formatTime(new Date())
      })
    )
  }

  if (!hasLoaded && fatalError) {
    return (
      <main className="flex h-screen flex-col items-center justify-center gap-3 bg-background text-foreground">
        <AlertTriangle className="size-6 text-destructive" />
        <p className="font-semibold">Could not load the workspace</p>
        <p className="max-w-md text-center text-sm text-muted-foreground">
          {fatalError}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void refresh()}
        >
          Retry
        </Button>
      </main>
    )
  }

  if (!hasLoaded || !activeChannel) {
    return (
      <main className="flex h-screen flex-col items-center justify-center gap-3 bg-background text-foreground">
        {hasLoaded ? (
          <>
            <p className="font-semibold">No channels configured</p>
            <p className="text-sm text-muted-foreground">
              Connect a source to start receiving triggers.
            </p>
          </>
        ) : (
          <>
            <LoaderCircle className="size-6 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Loading workspace…</p>
          </>
        )}
      </main>
    )
  }

  return (
    <TooltipProvider>
      <main className="relative flex h-screen overflow-hidden bg-background text-foreground">
        <WorkspaceRail
          actor={currentActor}
          accountMenu={authEnabled ? <AccountMenu user={user} /> : undefined}
        />
        <ChannelSidebar
          actor={currentActor}
          channels={workspace.channels}
          agentSessions={workspace.agentSessions}
          assignments={workspace.assignments}
          activeChannelId={activeChannel.id}
          onSelectChannel={selectChannel}
          onOpenAssignment={openAssignment}
        />
        <section className="flex min-w-0 flex-1 flex-col">
          <ConversationHeader
            channel={activeChannel}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
          />
          <AgentStatusStrip
            items={statusItems}
            waitingCount={waitingCount}
            onOpenAssignment={openAssignment}
          />
          {sendError ? (
            <div className="flex shrink-0 items-center gap-2 border-b bg-red-50 px-4 py-1.5 text-xs text-red-800">
              <AlertTriangle className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">{sendError}</span>
              <button
                type="button"
                onClick={() => setSendError(null)}
                className="font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          ) : null}
          <MessageList
            channel={activeChannel}
            threads={visibleThreads}
            actorsById={actorsById}
            searchQuery={searchQuery}
            onOpenThread={setOpenThreadId}
            onToggleReaction={toggleReactionHandler}
            onResolveApproval={resolveApprovalHandler}
          />
          <Composer
            channelName={activeChannel.name}
            value={draft}
            onChange={updateDraft}
            onSend={sendMessage}
          />
        </section>
        {openThread ? (
          <ThreadPanel
            key={openThread.id}
            thread={openThread}
            channelName={activeChannel.name}
            actorsById={actorsById}
            onClose={() => setOpenThreadId(null)}
            onSendReply={sendReply}
            onResolveApproval={resolveApprovalHandler}
          />
        ) : null}
      </main>
    </TooltipProvider>
  )
}

function AuthenticatedWorkspace() {
  const session = authClient.useSession()

  if (session.isPending) {
    return <LoadingScreen label="Checking your session…" />
  }
  if (!session.data) return <LoginScreen />
  return <WorkspaceApp user={session.data.user} authEnabled />
}

/** DS Chat application root with optional Better Auth session enforcement. */
export function App() {
  const [authEnabled, setAuthEnabled] = useState<boolean | null>(null)
  const [authStatusError, setAuthStatusError] = useState<string | null>(null)

  const loadAuthStatus = useCallback(async () => {
    try {
      const status = await getAuthStatus()
      setAuthEnabled(status.enabled)
      setAuthStatusError(null)
    } catch (error) {
      setAuthStatusError(
        describeError(error, "Could not determine authentication mode")
      )
    }
  }, [])

  useEffect(() => {
    void loadAuthStatus()
  }, [loadAuthStatus])

  if (authStatusError) {
    return (
      <main className="flex h-screen flex-col items-center justify-center gap-3 bg-background text-foreground">
        <AlertTriangle className="size-6 text-destructive" />
        <p className="font-semibold">Could not start DS Chat</p>
        <p className="max-w-md text-center text-sm text-muted-foreground">
          {authStatusError}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadAuthStatus()}
        >
          Retry
        </Button>
      </main>
    )
  }

  if (authEnabled === null) {
    return <LoadingScreen label="Loading DS Chat…" />
  }
  if (!authEnabled) {
    return <WorkspaceApp user={localUser} authEnabled={false} />
  }
  return <AuthenticatedWorkspace />
}
