import { McpSettings } from "./mcp-settings"
import { useState, type ReactNode } from "react"
import { Tabs } from "radix-ui"
import { Pencil } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { Channel, Viewer } from "@/lib/channel-api"

export type SettingsPatch = Partial<
  Pick<
    Channel,
    "purpose" | "routerPrompt" | "inspect" | "routerEnabled" | "showProgress"
  >
> & { workers?: Record<string, { enabled?: boolean; description?: string }> }

function TextSetting({
  label,
  value,
  placeholder,
  limit,
  pending,
  save,
  children
}: {
  label: string
  value: string
  placeholder: string
  limit: number
  pending: boolean
  save: (text: string) => Promise<boolean>
  children?: ReactNode
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <section className="py-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{label}</h2>
        {draft === null ? (
          <Button
            variant="outline"
            size="sm"
            aria-label={"Edit " + label}
            onClick={() => setDraft(value)}
          >
            <Pencil size={14} />
            Edit
          </Button>
        ) : (
          <div className="flex gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => setDraft(null)}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              aria-label={"Save " + label}
              className="bg-[#007a5a] text-white hover:bg-[#006449]"
              disabled={pending || draft === value}
              onClick={async () => {
                if (await save(draft)) setDraft(null)
              }}
            >
              Save
            </Button>
          </div>
        )}
      </div>
      {draft === null ? (
        <p
          className={
            "mt-2 max-h-[35dvh] overflow-auto whitespace-pre-wrap wrap-anywhere text-sm " +
            (value ? "" : "text-muted-foreground")
          }
        >
          {value || "Not set"}
        </p>
      ) : (
        <Textarea
          autoFocus
          aria-label={label}
          disabled={pending}
          className="mt-3 min-h-28 max-h-[40dvh] resize-y"
          maxLength={limit}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={placeholder}
        />
      )}
      {children}
    </section>
  )
}

export function ChannelSettings({
  channel,
  router,
  children,
  pending,
  save,
  issue
}: {
  channel: Channel
  router: Viewer["router"]
  children: ReactNode
  pending: boolean
  save: (patch: SettingsPatch) => Promise<boolean>
  issue: string
}) {
  return (
    <Tabs.Root defaultValue="General" className="ds-settings-content">
      <Tabs.List aria-label="Channel settings" className="ds-tabs">
        {[
          "General",
          "Router",
          "Members",
          "MCP",
          ...(channel.workers.length ? ["Workers"] : [])
        ].map((tab) => (
          <Tabs.Trigger key={tab} value={tab}>
            {tab}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {issue && <p role="alert">{issue}</p>}
      <Tabs.Content forceMount value="General" className="ds-preferences">
        <TextSetting
          label="Channel purpose"
          value={channel.purpose}
          limit={1000}
          placeholder="What is this channel for?"
          pending={pending}
          save={(purpose) => save({ purpose: purpose.trim() })}
        >
          <small className="block mt-2">
            Shared with channel members and agents.
          </small>
        </TextSetting>
        <label className="ds-option">
          <input
            type="checkbox"
            checked={channel.inspect}
            disabled={pending}
            onChange={(e) => void save({ inspect: e.target.checked })}
          />
          <span>
            Inspect<small>Show the Tickets tab to channel members.</small>
          </span>
        </label>
      </Tabs.Content>
      <Tabs.Content forceMount value="Router" className="ds-preferences">
        <TextSetting
          label="Channel prompt"
          value={channel.routerPrompt ?? ""}
          limit={8000}
          placeholder={`How should ${router.label} respond in this channel?`}
          pending={pending}
          save={(routerPrompt) => save({ routerPrompt })}
        />
        <label className="ds-option">
          <input
            type="checkbox"
            checked={channel.routerEnabled}
            disabled={pending}
            onChange={(e) => void save({ routerEnabled: e.target.checked })}
          />
          <span>
            Enable {router.label} router
            <small>
              Let {router.label} respond when someone mentions @{router.handle}.
            </small>
          </span>
        </label>
        <fieldset disabled={pending}>
          <legend>Progress details</legend>
          <label className="ds-option">
            <input
              type="radio"
              name="progress"
              checked={!channel.showProgress}
              onChange={() => void save({ showProgress: false })}
            />
            Hidden
          </label>
          <label className="ds-option">
            <input
              type="radio"
              name="progress"
              checked={channel.showProgress}
              onChange={() => void save({ showProgress: true })}
            />
            Show concise details in threads
          </label>
        </fieldset>
      </Tabs.Content>
      <Tabs.Content value="MCP" className="ds-preferences">
        <McpSettings channel={channel.id} />
      </Tabs.Content>
      <Tabs.Content forceMount value="Members">
        {children}
      </Tabs.Content>
      {channel.workers.length > 0 && (
        <Tabs.Content value="Workers" className="ds-preferences">
          {channel.workers.map(
            ({
              name,
              type,
              model,
              thinking,
              environment,
              transport,
              github,
              description,
              enabled
            }) => (
              <div role="group" aria-label={name} key={name}>
                <label className="ds-option">
                  <input
                    type="checkbox"
                    aria-label={"Enable " + name}
                    checked={enabled}
                    disabled={pending}
                    onChange={(e) =>
                      void save({
                        workers: { [name]: { enabled: e.target.checked } }
                      })
                    }
                  />
                  <span className="min-w-0 wrap-anywhere">
                    {name}
                    <small>
                      {type === "server_agent"
                        ? "Server Agent"
                        : type === "devin_cloud"
                          ? "Devin Cloud"
                          : type}
                    </small>
                  </span>
                </label>
                <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-sm wrap-anywhere [&_dt]:text-muted-foreground">
                  {model && (
                    <>
                      <dt>Model</dt>
                      <dd>{model}</dd>
                    </>
                  )}
                  {thinking && (
                    <>
                      <dt>Thinking</dt>
                      <dd className="capitalize">{thinking}</dd>
                    </>
                  )}
                  {environment && (
                    <>
                      <dt>Environment</dt>
                      <dd>
                        {environment} · {transport?.toUpperCase()}
                      </dd>
                    </>
                  )}
                  {github && (
                    <>
                      <dt>GitHub</dt>
                      <dd>
                        {github.repositories.map((repo) => (
                          <div key={repo}>
                            {github.owner}/{repo}
                          </div>
                        ))}
                        <div className="mt-1 text-xs text-muted-foreground">
                          {Object.entries(github.permissions)
                            .map(
                              ([key, value]) =>
                                key.replaceAll("_", " ") +
                                " · " +
                                (value === "write" ? "read & write" : value)
                            )
                            .join(" / ")}
                        </div>
                      </dd>
                    </>
                  )}
                </dl>
                <TextSetting
                  label="Description"
                  value={description}
                  placeholder="When should this worker be used?"
                  limit={1000}
                  pending={pending}
                  save={(value) =>
                    save({ workers: { [name]: { description: value } } })
                  }
                />
              </div>
            )
          )}
        </Tabs.Content>
      )}
    </Tabs.Root>
  )
}
