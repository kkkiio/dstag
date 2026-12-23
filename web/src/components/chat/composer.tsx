import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState
} from "react"
import type { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent } from "react"
import { ImagePlus, SendHorizontal, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ServantContext, request } from "@/lib/channel-api"
import { cn } from "@/lib/utils"

const maxImages = 4
const maxImageBytes = 10 * 1024 * 1024
const imageTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"]
const acceptedImageTypes = new Set(imageTypes)

type UploadTicket = {
  id: string
  upload_url: string
  method: string
  headers: Record<string, string>
  expires_at: number
}

type PendingAttachment = {
  localId: string
  name: string
  previewUrl: string
  status: "uploading" | "ready" | "error"
  uploadId?: string
  error?: string
}

type UploadLifetime = {
  cancelled: boolean
  url: string
}

interface ComposerProps {
  channelId: string
  channelName: string
  members?: string[]
  value: string
  onChange: (value: string) => void
  onSend: (text: string, attachments: string[]) => Promise<boolean>
  sending?: boolean
  reply?: boolean
  incomingFiles?: File[]
  onIncomingFilesConsumed?: () => void
}

function imageError(file: File) {
  const name = file.name.trim()
  if (!name || name.length > 255)
    return "Image name must be between 1 and 255 characters."
  if (!acceptedImageTypes.has(file.type))
    return `${name} is not a supported image. Use PNG, JPEG, WebP, or GIF.`
  if (file.size <= 0) return `${name} is empty.`
  if (file.size > maxImageBytes) return `${name} is larger than 10 MiB.`
  return null
}

async function discardUpload(channelId: string, uploadId: string) {
  try {
    await fetch(`/api/channels/${channelId}/uploads/${uploadId}`, {
      method: "DELETE"
    })
  } catch {
    return
  }
}

export function Composer({
  channelId,
  channelName,
  members = [],
  value,
  onChange,
  onSend,
  sending,
  reply,
  incomingFiles,
  onIncomingFilesConsumed
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const consumedFiles = useRef<File[] | null>(null)
  const dragDepth = useRef(0)
  const attachmentsRef = useRef<PendingAttachment[]>([])
  const lifetimes = useRef(new Map<string, UploadLifetime>())
  const activeChannel = useRef(channelId)
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const [attachError, setAttachError] = useState("")
  const [dragging, setDragging] = useState(false)
  const router = useContext(ServantContext)
  const handoff = new RegExp(
    `(^|\\s)@${router.handle}(?![\\p{L}\\p{N}_])`,
    "iu"
  ).test(value)

  function updateAttachments(
    update: (items: PendingAttachment[]) => PendingAttachment[]
  ) {
    const next = update(attachmentsRef.current)
    attachmentsRef.current = next
    setAttachments(next)
  }

  function clearAttachments() {
    for (const entry of lifetimes.current.values()) {
      entry.cancelled = true
      URL.revokeObjectURL(entry.url)
    }
    lifetimes.current.clear()
    updateAttachments(() => [])
    setAttachError("")
  }

  function patchAttachment(localId: string, patch: Partial<PendingAttachment>) {
    if (!lifetimes.current.has(localId)) return
    updateAttachments((items) =>
      items.map((item) =>
        item.localId === localId ? { ...item, ...patch } : item
      )
    )
  }

  async function startUpload(
    localId: string,
    file: File,
    entry: UploadLifetime
  ) {
    let ticket: UploadTicket | null = null
    try {
      ticket = await request<UploadTicket>(`channels/${channelId}/uploads`, {
        name: file.name.trim(),
        content_type: file.type,
        size: file.size
      })
      if (entry.cancelled) {
        void discardUpload(channelId, ticket.id)
        return
      }
      const response = await fetch(ticket.upload_url, {
        method: ticket.method,
        headers: ticket.headers,
        body: file
      })
      if (!response.ok) throw new Error(`Upload failed (${response.status})`)
      if (entry.cancelled) {
        void discardUpload(channelId, ticket.id)
        return
      }
      patchAttachment(localId, {
        status: "ready",
        uploadId: ticket.id,
        error: undefined
      })
    } catch (e) {
      if (ticket) void discardUpload(channelId, ticket.id)
      if (entry.cancelled) return
      patchAttachment(localId, {
        status: "error",
        error: (e as Error).message || "Upload failed"
      })
    }
  }

  function addFiles(files: File[]) {
    if (sending || !files.length) return
    setAttachError("")
    const errors: string[] = []
    const accepted: File[] = []
    let remaining = maxImages - attachmentsRef.current.length
    for (const file of files) {
      const problem = imageError(file)
      if (problem) {
        errors.push(problem)
        continue
      }
      if (remaining <= 0) {
        errors.push(`You can attach up to ${maxImages} images per message.`)
        break
      }
      remaining -= 1
      accepted.push(file)
    }
    if (errors.length) setAttachError(errors.join(" "))
    if (!accepted.length) return
    const created = accepted.map((file) => {
      const localId = crypto.randomUUID()
      const previewUrl = URL.createObjectURL(file)
      lifetimes.current.set(localId, { cancelled: false, url: previewUrl })
      const item: PendingAttachment = {
        localId,
        name: file.name.trim(),
        previewUrl,
        status: "uploading"
      }
      return { item, file }
    })
    updateAttachments((items) => [...items, ...created.map(({ item }) => item)])
    for (const { item, file } of created) {
      const entry = lifetimes.current.get(item.localId)
      if (entry) void startUpload(item.localId, file, entry)
    }
  }

  useEffect(() => {
    if (!incomingFiles?.length || sending) return
    if (consumedFiles.current === incomingFiles) return
    consumedFiles.current = incomingFiles
    addFiles(incomingFiles)
    onIncomingFilesConsumed?.()
  }, [incomingFiles, sending])

  function removeAttachment(localId: string) {
    const item = attachmentsRef.current.find(
      (entry) => entry.localId === localId
    )
    if (!item) return
    const entry = lifetimes.current.get(localId)
    if (entry) {
      entry.cancelled = true
      URL.revokeObjectURL(entry.url)
      lifetimes.current.delete(localId)
    }
    updateAttachments((items) =>
      items.filter((entry) => entry.localId !== localId)
    )
    if (item.status === "ready" && item.uploadId) {
      void discardUpload(channelId, item.uploadId)
    }
  }

  useEffect(() => {
    if (activeChannel.current === channelId) return
    activeChannel.current = channelId
    clearAttachments()
  }, [channelId])

  useEffect(
    () => () => {
      for (const entry of lifetimes.current.values()) {
        entry.cancelled = true
        URL.revokeObjectURL(entry.url)
      }
      lifetimes.current.clear()
    },
    []
  )

  function handlePaste(event: ClipboardEvent<HTMLElement>) {
    if (event.defaultPrevented) return
    const files = Array.from(event.clipboardData.files)
    if (!files.length) {
      for (const item of Array.from(event.clipboardData.items)) {
        if (item.kind !== "file") continue
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (!files.length || sending) return
    event.preventDefault()
    addFiles(files)
  }

  function hasFiles(event: DragEvent<HTMLFormElement>) {
    return (
      Array.from(event.dataTransfer.types).includes("Files") ||
      event.dataTransfer.files.length > 0
    )
  }

  function handleDragEnter(event: DragEvent<HTMLFormElement>) {
    if (sending || !hasFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }

  function handleDragOver(event: DragEvent<HTMLFormElement>) {
    if (sending || !hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }

  function handleDragLeave(event: DragEvent<HTMLFormElement>) {
    if (!hasFiles(event)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }

  function handleDrop(event: DragEvent<HTMLFormElement>) {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (sending) return
    const files = Array.from(event.dataTransfer.files)
    if (files.length) addFiles(files)
  }

  const listId = useId()
  const [cursor, setCursor] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const match =
    cursor === null
      ? null
      : value.slice(0, cursor).match(/(?:^|\s)@([^\s@]*)$/u)
  const names = match
    ? [
        router.handle,
        ...new Set(
          members.filter((name) => name.toLowerCase() !== router.handle)
        )
      ].filter((name) => name.toLowerCase().startsWith(match[1].toLowerCase()))
    : []
  const index = active < names.length ? active : 0
  const uploading = attachments.some((item) => item.status === "uploading")
  const readyIds = attachments.flatMap((item) =>
    item.status === "ready" && item.uploadId ? [item.uploadId] : []
  )
  const canSend =
    !sending && !uploading && (value.trim().length > 0 || readyIds.length > 0)

  function updateCursor(input: HTMLTextAreaElement) {
    setCursor(
      input.selectionStart === input.selectionEnd ? input.selectionStart : null
    )
    setActive(0)
  }

  const selection = useRef<number | null>(null)
  useLayoutEffect(() => {
    const end = selection.current
    if (end !== null) {
      selection.current = null
      textareaRef.current?.setSelectionRange(end, end)
    }
  })

  function mention(name: string) {
    if (!match || cursor === null) return
    const prefix = value.slice(0, cursor - match[1].length) + name
    const rest = value.slice(cursor).replace(/^[\p{L}\p{N}_-]*/u, "")
    const text = prefix + (/^[\s.,!?，。！？]/u.test(rest) ? "" : " ") + rest
    if (text.length > 16000) return
    selection.current = prefix.length + Number(text[prefix.length] === " ")
    onChange(text)
    setCursor(null)
  }

  function addressRouter() {
    textareaRef.current?.focus()
    if (handoff || sending) return
    const draft = `@${router.handle} ${value}`
    if (draft.length > 16000) return
    selection.current = draft.length
    onChange(draft)
    setCursor(null)
  }

  async function sendMessage(text: string, ids: string[]) {
    const channel = channelId
    const sent = await onSend(text, ids)
    if (sent && activeChannel.current === channel) clearAttachments()
  }

  function submit() {
    const text = value.trim()
    if (!canSend) return
    textareaRef.current?.focus()
    void sendMessage(text, readyIds)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.shiftKey) return
    if (names.length) {
      if (event.key === "Escape") {
        event.preventDefault()
        setCursor(null)
        return
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault()
        const next =
          (index + (event.key === "ArrowDown" ? 1 : -1) + names.length) %
          names.length
        setActive(next)
        document
          .getElementById(`${listId}-${next}`)
          ?.scrollIntoView({ block: "nearest" })
        return
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault()
        mention(names[index])
        return
      }
    }
    if (event.key === "Enter") {
      event.preventDefault()
      submit()
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      onPaste={handlePaste}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      data-dragging={dragging ? "true" : undefined}
      className={cn(
        "ds-composer shrink-0 border-t bg-background px-4 pt-3 pb-4",
        dragging && "ds-composer-drop"
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={imageTypes.join(",")}
        multiple
        tabIndex={-1}
        aria-label="Attach images"
        className="sr-only"
        onChange={(event) => {
          const input = event.currentTarget
          const files = Array.from(input.files ?? [])
          input.value = ""
          if (files.length) addFiles(files)
        }}
      />
      <div className="relative rounded-xl border bg-background shadow-sm focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20">
        {attachments.length > 0 && (
          <div
            className="ds-composer-attachments"
            role="group"
            aria-label="Pending attachments"
          >
            {attachments.map((item) => (
              <div
                key={item.localId}
                className="ds-attachment-preview"
                data-state={item.status}
              >
                <img src={item.previewUrl} alt={item.name} />
                <div className="ds-attachment-info">
                  <span className="ds-attachment-name" title={item.name}>
                    {item.name}
                  </span>
                  <span className="ds-attachment-status">
                    {item.status === "uploading"
                      ? "Uploading…"
                      : item.status === "ready"
                        ? "Ready"
                        : item.error || "Upload failed"}
                  </span>
                </div>
                <button
                  type="button"
                  className="ds-attachment-remove"
                  aria-label={`Remove ${item.name}`}
                  title="Remove attachment"
                  onClick={() => removeAttachment(item.localId)}
                  disabled={sending}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachError && (
          <p className="ds-attachment-alert" role="alert">
            {attachError}
          </p>
        )}
        {names.length > 0 && (
          <div
            role="listbox"
            aria-label="Mentions"
            id={listId}
            className="absolute z-20 bottom-full mb-2 left-0 w-72 max-w-full max-h-[min(14rem,35vh)] overflow-y-auto rounded-xl border bg-background p-1 shadow-lg"
          >
            {names.map((name, i) => (
              <div
                role="option"
                aria-label={`@${name}`}
                aria-selected={i === index}
                key={name}
                id={`${listId}-${i}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => mention(name)}
                className={cn(
                  "flex items-center gap-2 cursor-pointer rounded-lg px-3 py-2 text-sm hover:bg-muted",
                  i === index && "bg-violet-50 text-violet-900"
                )}
              >
                <span
                  className={cn(
                    "rounded-md text-xs font-semibold text-white grid size-7 shrink-0 place-items-center",
                    name === router.handle ? "bg-[#3f0e40]" : "bg-[#007a5a]"
                  )}
                >
                  {name.slice(0, 2).toUpperCase()}
                </span>
                <span className="truncate">@{name}</span>
              </div>
            ))}
          </div>
        )}
        <Textarea
          ref={textareaRef}
          value={value}
          aria-autocomplete="list"
          aria-controls={names.length ? listId : undefined}
          aria-activedescendant={
            names.length ? `${listId}-${index}` : undefined
          }
          onBlur={() => setCursor(null)}
          onSelect={(event) => updateCursor(event.currentTarget)}
          onPaste={handlePaste}
          onChange={(event) => {
            onChange(event.target.value)
            updateCursor(event.target)
          }}
          onKeyDown={handleKeyDown}
          placeholder={reply ? "Reply in thread" : `Message #${channelName}`}
          maxLength={16000}
          readOnly={sending}
          className="max-h-44 min-h-20 resize-none border-0 px-3 py-2.5 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-between border-t px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={handoff}
              onMouseDown={(event) => event.preventDefault()}
              onClick={addressRouter}
              disabled={
                sending ||
                (!handoff && value.length + router.handle.length + 2 > 16000)
              }
              className="min-h-9 px-3 font-semibold text-[#3f0e40] hover:bg-violet-50 aria-pressed:bg-violet-50"
            >
              @{router.handle}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Attach images"
              title="Attach images"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending}
              className="min-h-9 px-2.5 text-[#3f0e40] hover:bg-violet-50"
            >
              <ImagePlus className="size-4" />
            </Button>
            {handoff ? (
              <span className="ds-handoff hidden rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700 sm:inline">
                {router.label} mentioned
              </span>
            ) : null}
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={!canSend}
            className="bg-[#007a5a] text-white hover:bg-[#006449]"
          >
            <SendHorizontal className="size-3.5" />
            Send
          </Button>
        </div>
      </div>
    </form>
  )
}
