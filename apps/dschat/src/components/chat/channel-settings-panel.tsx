import { useState } from "react"
import type { FormEvent } from "react"
import { X } from "lucide-react"

import type { AgentDetailVisibility, ChannelView } from "@/types/workspace"
import type { ChannelSettingsPatch } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

interface ChannelSettingsPanelProps {
  channel: ChannelView
  onClose: () => void
  onSave: (patch: ChannelSettingsPatch) => Promise<void>
}

export function ChannelSettingsPanel({
  channel,
  onClose,
  onSave
}: ChannelSettingsPanelProps) {
  const [routerEnabled, setRouterEnabled] = useState(
    channel.settings.router.enabled
  )
  const [prompt, setPrompt] = useState(channel.settings.router.prompt)
  const [visibility, setVisibility] = useState<AgentDetailVisibility>(
    channel.settings.presentation.agentDetailVisibility
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await onSave({
        router: {
          enabled: routerEnabled,
          prompt
        },
        presentation: {
          agentDetailVisibility: visibility
        }
      })
      onClose()
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Failed to save settings"
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/25"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="channel-settings-title"
        className="flex h-full w-[420px] max-w-[92vw] flex-col border-l bg-background shadow-2xl"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
          <div>
            <h2 id="channel-settings-title" className="text-[17px] font-bold">
              Channel settings
            </h2>
            <div className="text-xs text-muted-foreground">#{channel.name}</div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="Close channel settings"
          >
            <X className="size-4" />
          </Button>
        </div>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="flex-1 space-y-6 overflow-y-auto px-4 py-5">
            <section className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold">Router</h3>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  Control whether DS responds to explicit @ds handoffs in this
                  channel.
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={routerEnabled}
                  onChange={(event) => setRouterEnabled(event.target.checked)}
                  className="size-4 accent-emerald-700"
                />
                Enable DS router
              </label>
            </section>

            <section className="space-y-2">
              <label
                htmlFor="channel-router-prompt"
                className="text-sm font-semibold"
              >
                Channel prompt
              </label>
              <Textarea
                id="channel-router-prompt"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Optional channel-specific instruction for DS"
                className="min-h-28 resize-none"
              />
              <p className="text-xs leading-5 text-muted-foreground">
                Added to the routing decision prompt for this channel.
              </p>
            </section>

            <section className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold">Agent details</h3>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  Choose whether concise agent activity appears inside threads.
                </p>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="agent-detail-visibility"
                  checked={visibility === "hidden"}
                  onChange={() => setVisibility("hidden")}
                  className="mt-0.5 size-4 accent-emerald-700"
                />
                <span>
                  Hidden
                  <span className="block text-xs text-muted-foreground">
                    Threads only show ordinary conversation.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="agent-detail-visibility"
                  checked={visibility === "thread"}
                  onChange={() => setVisibility("thread")}
                  className="mt-0.5 size-4 accent-emerald-700"
                />
                <span>
                  Show concise details in threads
                  <span className="block text-xs text-muted-foreground">
                    Thread panels include short agent status lines without
                    internal ids or execution traces.
                  </span>
                </span>
              </label>
            </section>

            {error ? (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                {error}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 justify-end gap-2 border-t px-4 py-3">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={saving}
              className="bg-[#007a5a] text-white hover:bg-[#006449]"
            >
              {saving ? "Saving…" : "Save settings"}
            </Button>
          </div>
        </form>
      </section>
    </div>
  )
}
