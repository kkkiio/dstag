import { afterEach, describe, expect, it, vi } from "vitest"

import { ApiError, workspaceApi } from "./api.js"

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  })
}

describe("workspaceApi", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("fetches the workspace from GET /api/workspace", async () => {
    const payload = {
      channels: [],
      threadsByChannel: {}
    }
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(payload))
    vi.stubGlobal("fetch", fetchMock)

    const result = await workspaceApi.getWorkspace()

    expect(result).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/workspace",
      expect.objectContaining({
        headers: expect.objectContaining({
          "Content-Type": "application/json"
        })
      })
    )
  })

  it("posts channel messages and returns server ids", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ threadId: "t-1", triggerId: "trg-1" }))
    vi.stubGlobal("fetch", fetchMock)

    const result = await workspaceApi.postChannelMessage("general", "hi @ds")

    expect(result).toEqual({ threadId: "t-1", triggerId: "trg-1" })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe("/api/channels/general/messages")
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      text: "hi @ds"
    })
  })

  it("toggles reactions for a conversation item", async () => {
    const payload = {
      itemId: "trigger-1",
      reactions: [{ emoji: "✅", count: 1, active: true }]
    }
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(payload))
    vi.stubGlobal("fetch", fetchMock)

    const result = await workspaceApi.toggleReaction("trigger-1", "✅")

    expect(result).toEqual(payload)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe("/api/conversation-items/trigger-1/reactions/toggle")
    expect((init as RequestInit).method).toBe("POST")
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      emoji: "✅"
    })
  })

  it("reads and patches channel settings", async () => {
    const settings = {
      router: { enabled: true, prompt: "" },
      presentation: { agentDetailVisibility: "hidden" }
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(jsonResponse(settings))
    vi.stubGlobal("fetch", fetchMock)

    await workspaceApi.getChannelSettings("general")
    await workspaceApi.updateChannelSettings("general", {
      router: { enabled: false }
    })

    expect(fetchMock.mock.calls[0]![0]).toBe("/api/channels/general/settings")
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/channels/general/settings")
    expect((fetchMock.mock.calls[1]![1] as RequestInit).method).toBe("PATCH")
    expect(
      JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)
    ).toEqual({ router: { enabled: false } })
  })

  it("posts thread replies with the text payload", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ threadId: "t-1", triggerId: "trg-9" }))
    vi.stubGlobal("fetch", fetchMock)

    await workspaceApi.postThreadReply("t-1", "reply text")

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe("/api/threads/t-1/replies")
    expect((init as RequestInit).method).toBe("POST")
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      text: "reply text"
    })
  })

  it("encodes path parameters", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ threadId: "t", triggerId: "g" }))
    vi.stubGlobal("fetch", fetchMock)

    await workspaceApi.postThreadReply("thread/odd id", "x")

    expect(fetchMock.mock.calls[0]![0]).toBe(
      "/api/threads/thread%2Fodd%20id/replies"
    )
  })

  it("throws ApiError with the status on non-2xx responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("nope", { status: 500 }))
    )

    const error: unknown = await workspaceApi
      .getWorkspace()
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(500)
    expect((error as ApiError).message).toContain("500")
  })

  it("throws ApiError with status 0 on network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed"))
    )

    const error: unknown = await workspaceApi
      .getWorkspace()
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(0)
  })
})
