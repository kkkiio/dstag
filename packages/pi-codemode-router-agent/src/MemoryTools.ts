/**
 * Router memory seam.
 *
 * TODO: The memory system is deliberately unfinished. A future memory system
 * (for example one built on RawLogs) may provide tools such as
 * `memory_search_logs` to search previous SessionLogs. The runtime currently
 * does not wire memory tools into router sessions; callers that need them can
 * build tools from this interface and pass them as ordinary custom tools.
 */

/** Narrow promise client for router memory access. */
export interface RouterMemoryClient {
  /** Searches previous session logs for the query. */
  searchLogs(input: {
    readonly query: string
    readonly limit?: number
    readonly cursor?: string
  }): Promise<unknown>
  /** Reads one memory or session-log resource. */
  read(input: {
    readonly resource: string
    readonly id?: string
    readonly cursor?: string
    readonly limit?: number
  }): Promise<unknown>
}
