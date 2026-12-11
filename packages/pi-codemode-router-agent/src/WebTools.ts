import {
  defineTool,
  type ToolDefinition
} from "@earendil-works/pi-coding-agent"
import type { JsonValue } from "@earendil-works/pi-ai"
import { Type } from "typebox"

/** Options for the DeepSeek-backed web tools. */
export interface WebToolsOptions {
  /** DeepSeek API key sent as a bearer token. */
  readonly apiKey: string
  /** API base URL including `/v1/tools`. Default: `https://api.deepseek.com/v1/tools`. */
  readonly baseUrl?: string
}

const searchInputSchema = Type.Object({
  query: Type.String({ description: "Search query" }),
  count: Type.Optional(
    Type.Number({ description: "Number of results, from 1 through 50" })
  ),
  ori_question: Type.Optional(
    Type.String({
      description:
        "The user question that triggered the search, at most 128 characters"
    })
  ),
  localization: Type.Optional(
    Type.String({ description: "Localization preference for results" })
  ),
  need_content: Type.Optional(
    Type.Boolean({
      description: "Whether results should include fetched page content"
    })
  )
})

const fetchInputSchema = Type.Object({
  url: Type.String({ description: "URL of the page to fetch" })
})

const resultOf = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value ?? null) }],
  details: {},
  structuredContent: (value ?? null) as JsonValue
})

const post = async (
  baseUrl: string,
  apiKey: string,
  path: string,
  body: unknown
): Promise<unknown> => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(body),
    redirect: "error"
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(
      `DeepSeek ${path} failed with HTTP ${response.status}: ${text.slice(0, 500)}`
    )
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`DeepSeek ${path} returned an invalid response body`)
  }
}

/**
 * Creates `web_search` and `web_fetch` tools backed by the DeepSeek Search and
 * Fetch APIs (`POST /v1/tools/search` and `POST /v1/tools/fetch`).
 *
 * `web_search` returns the provider's result list as structured JSON;
 * `web_fetch` returns the requested page as Markdown content. Both fail when
 * the endpoint cannot be reached or answers with an error, because redirects
 * on credential-bearing requests are rejected rather than followed.
 */
export const createWebTools = (options: WebToolsOptions): ToolDefinition[] => {
  const baseUrl = (
    options.baseUrl ?? "https://api.deepseek.com/v1/tools"
  ).replace(/\/+$/, "")
  return [
    defineTool({
      name: "web_search",
      label: "Web Search",
      description:
        "Search the web through the DeepSeek Search API. Incurs charges on the configured API key.",
      parameters: searchInputSchema,
      execute: async (_toolCallId, params) =>
        resultOf(
          await post(baseUrl, options.apiKey, "/search", {
            ...params,
            need_content: params.need_content ?? false
          })
        )
    }),
    defineTool({
      name: "web_fetch",
      label: "Web Fetch",
      description:
        "Fetch one page as Markdown through the DeepSeek Fetch API. Cannot reach intranet or local addresses; incurs charges on the configured API key.",
      parameters: fetchInputSchema,
      execute: async (_toolCallId, params) =>
        resultOf(await post(baseUrl, options.apiKey, "/fetch", params))
    })
  ]
}
