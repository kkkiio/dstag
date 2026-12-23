import { McpSettings } from "./mcp-settings"
import { useState, type ReactNode } from "react"
import { Tabs } from "radix-ui"
import { Pencil, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { Channel, Viewer } from "@/lib/channel-api"

export type SettingsPatch = Partial<
  Pick<
    Channel,
    | "purpose"
    | "servantPrompt"
    | "inspect"
    | "wiki"
    | "servantEnabled"
    | "showProgress"
  >
> & {
  workers?: Record<
    string,
    { add?: true; enabled?: boolean; description?: string } | null
  >
}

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
  servant,
  children,
  pending,
  save,
  issue
}: {
  channel: Channel
  servant: Viewer["servant"]
  children: ReactNode
  pending: boolean
  save: (patch: SettingsPatch) => Promise<boolean>
  issue: string
}) {
  return (
    <Tabs.Root defaultValue="General" className="ds-settings-content">
      <Tabs.List aria-label="Channel settings" className="ds-tabs">
        {["General", "Servant", "Members", "MCP", "Workers"].map((tab) => (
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
        <label className="ds-option">
          <input
            type="checkbox"
            checked={channel.wiki}
            disabled={pending}
            onChange={(e) => void save({ wiki: e.target.checked })}
          />
          <span>
            Wiki<small>Show the read-only Wiki tab to channel members.</small>
          </span>
        </label>
      </Tabs.Content>
      <Tabs.Content forceMount value="Servant" className="ds-preferences">
        <TextSetting
          label="Channel prompt"
          value={channel.servantPrompt ?? ""}
          limit={8000}
          placeholder={`How should ${servant.label} respond in this channel?`}
          pending={pending}
          save={(servantPrompt) => save({ servantPrompt })}
        />
        <label className="ds-option">
          <input
            type="checkbox"
            checked={channel.servantEnabled}
            disabled={pending}
            onChange={(e) => void save({ servantEnabled: e.target.checked })}
          />
          <span>
            Enable {servant.label} servant
            <small>
              Let {servant.label} respond when someone mentions @
              {servant.handle}.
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
      <Tabs.Content value="Workers" className="ds-preferences">
        <WorkerSettings
          key={channel.id}
          workers={channel.workers}
          save={save}
          pending={pending}
        />
      </Tabs.Content>
    </Tabs.Root>
  )
}

type Worker = Channel["workers"][number]

function workerSummary(worker: Worker) {
  return worker.model
    ? worker.model + (worker.environment ? " · " + worker.environment : "")
    : "Agent"
}

function WorkerDetails({
  model,
  thinking,
  environment,
  transport,
  github
}: Worker) {
  return (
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
  )
}

function WorkerSettings({
  workers,
  save,
  pending
}: {
  workers: Worker[]
  save: (patch: SettingsPatch) => Promise<boolean>
  pending: boolean
}) {
  const [adding, setAdding] = useState(false)
  const [selected, setSelected] = useState("")
  const [description, setDescription] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [removing, setRemoving] = useState<string | null>(null)
  const assigned = workers.filter((w) => w.assigned)
  const available = workers.filter((w) => !w.assigned && w.editable)
  const choice = available.find((w) => w.name === selected)
  if (adding && choice)
    return (
      <form
        className="space-y-5 py-5 text-sm"
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            await save({
              workers: { [choice.name]: { add: true, enabled, description } }
            })
          )
            setAdding(false)
        }}
      >
        <h2 className="font-semibold">Add worker</h2>
        <label className="block">
          Worker
          <select
            className="mt-2 block w-full rounded-md border bg-background p-2"
            value={choice.name}
            disabled={pending}
            onChange={(e) => setSelected(e.target.value)}
          >
            {available.map((w) => (
              <option key={w.name} value={w.name}>
                {w.name} · {workerSummary(w)}
              </option>
            ))}
          </select>
        </label>
        <WorkerDetails {...choice} />
        <label className="block">
          Description
          <Textarea
            className="mt-2"
            value={description}
            maxLength={1000}
            disabled={pending}
            placeholder="When should this worker be used?"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={enabled}
            disabled={pending}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          Enable for this Channel
        </label>
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => setAdding(false)}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            Save worker
          </Button>
        </div>
      </form>
    )
  return (
    <div className="text-sm">
      <section className="flex items-center justify-between gap-2 py-5">
        <h2 className="font-semibold">Channel workers</h2>
        {available.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => {
              setSelected(available[0].name)
              setDescription("")
              setEnabled(true)
              setRemoving(null)
              setAdding(true)
            }}
          >
            <Plus />
            Add worker
          </Button>
        )}
      </section>
      {!assigned.length && (
        <p className="py-5 text-muted-foreground">
          {available.length
            ? "No workers added."
            : "No workers available for this account."}
        </p>
      )}
      {assigned.map((w) => {
        const { name, enabled, editable, description } = w
        return (
          <div
            role="group"
            aria-label={name}
            key={name}
            className="border-b pb-5"
          >
            <label className="ds-option">
              <input
                type="checkbox"
                aria-label={"Enable " + name}
                checked={enabled}
                disabled={pending || !editable}
                onChange={(e) =>
                  void save({
                    workers: { [name]: { enabled: e.target.checked } }
                  })
                }
              />
              <span className="min-w-0 wrap-anywhere">
                {name}
                <small>{workerSummary(w)}</small>
              </span>
            </label>
            <WorkerDetails {...w} />
            {editable ? (
              <>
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
                {removing === name ? (
                  <div className="flex flex-wrap items-center gap-2 pt-3">
                    <span className="mr-auto wrap-anywhere">
                      Remove {name} from this Channel?
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={pending}
                      onClick={() => setRemoving(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={pending}
                      onClick={async () => {
                        if (await save({ workers: { [name]: null } }))
                          setRemoving(null)
                      }}
                    >
                      Confirm removal
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-3 text-destructive"
                    disabled={pending}
                    onClick={() => setRemoving(name)}
                  >
                    Remove worker
                  </Button>
                )}
              </>
            ) : (
              <div className="mt-4 space-y-2">
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {description}
                </p>
                <small>Managed by a workspace admin</small>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
