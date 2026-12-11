import { Predicate, Result, Schema } from "effect"

/** Presentation modes for router and worker execution detail in a thread. */
export const AgentDetailVisibility = Schema.Literals(["hidden", "thread"])
export type AgentDetailVisibility = typeof AgentDetailVisibility.Type

/** Complete router behavior settings scoped to one channel. */
export const RouterChannelSettings = Schema.Struct({
  enabled: Schema.Boolean,
  prompt: Schema.String.check(Schema.isMaxLength(4000))
})
export type RouterChannelSettings = typeof RouterChannelSettings.Type

/** Complete conversation presentation settings scoped to one channel. */
export const PresentationChannelSettings = Schema.Struct({
  agentDetailVisibility: AgentDetailVisibility
})
export type PresentationChannelSettings =
  typeof PresentationChannelSettings.Type

/** Complete channel-scoped dstag settings exposed to integrations. */
export const ChannelSettings = Schema.Struct({
  router: RouterChannelSettings,
  presentation: PresentationChannelSettings
})
export type ChannelSettings = typeof ChannelSettings.Type

/** Partial router settings accepted by channel settings update operations. */
export const RouterChannelSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  prompt: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4000)))
})
export type RouterChannelSettingsPatch = typeof RouterChannelSettingsPatch.Type

/** Partial presentation settings accepted by channel settings update operations. */
export const PresentationChannelSettingsPatch = Schema.Struct({
  agentDetailVisibility: Schema.optionalKey(AgentDetailVisibility)
})
export type PresentationChannelSettingsPatch =
  typeof PresentationChannelSettingsPatch.Type

/** Partial channel settings accepted by update operations; omitted sections and fields remain unchanged. */
export const ChannelSettingsPatch = Schema.Struct({
  router: Schema.optionalKey(RouterChannelSettingsPatch),
  presentation: Schema.optionalKey(PresentationChannelSettingsPatch)
})
export type ChannelSettingsPatch = typeof ChannelSettingsPatch.Type

/** Default channel settings used when a channel has no stored settings or contains malformed values. */
export const defaultChannelSettings: ChannelSettings = {
  router: {
    enabled: true,
    prompt: ""
  },
  presentation: {
    agentDetailVisibility: "hidden"
  }
}

/**
 * Applies a partial settings update to a complete settings object.
 * Omitted sections and fields retain their current values.
 */
export const applyChannelSettingsPatch = (
  base: ChannelSettings,
  patch: ChannelSettingsPatch
): ChannelSettings => ({
  router: {
    enabled: patch.router?.enabled ?? base.router.enabled,
    prompt: patch.router?.prompt ?? base.router.prompt
  },
  presentation: {
    agentDetailVisibility:
      patch.presentation?.agentDetailVisibility ??
      base.presentation.agentDetailVisibility
  }
})

/**
 * Reads effective channel settings from a channel JSONB config value.
 * Missing or malformed settings fall back to `defaultChannelSettings`.
 */
export const channelSettingsFromConfig = (config: unknown): ChannelSettings => {
  if (!Predicate.isObject(config)) return defaultChannelSettings
  const decoded = Schema.decodeUnknownResult(ChannelSettingsPatch)(
    config.settings ?? {}
  )
  if (!Result.isSuccess(decoded)) return defaultChannelSettings
  return applyChannelSettingsPatch(defaultChannelSettings, decoded.success)
}

/**
 * Merges a settings patch into a channel JSONB config value while preserving unrelated config keys.
 * Returns both the updated config object and the effective complete settings.
 */
export const mergeChannelSettingsIntoConfig = (
  config: unknown,
  patch: ChannelSettingsPatch
): {
  readonly config: Record<string, unknown>
  readonly settings: ChannelSettings
} => {
  const baseConfig = Predicate.isObject(config) ? { ...config } : {}
  const settings = applyChannelSettingsPatch(
    channelSettingsFromConfig(baseConfig),
    patch
  )
  return {
    config: {
      ...baseConfig,
      settings
    },
    settings
  }
}
