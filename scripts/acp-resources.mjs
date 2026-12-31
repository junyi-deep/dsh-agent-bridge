// Use metadata on a standard notification. Do not serialize SDK objects:
// they may include commands, endpoint URLs, environment variables or auth.
function serverLabels(servers, statusKey) {
  if (!Array.isArray(servers)) return undefined
  return servers
    .slice(0, 256)
    .filter((item) => typeof item?.name === 'string')
    .map((item) => ({
      name: item.name,
      status: typeof item[statusKey] === 'string' ? item[statusKey] : 'unknown',
    }))
}

export function claudeResources(message) {
  if (message.subtype === 'hook_started')
    return typeof message.hook_event === 'string' ? { hookEvent: message.hook_event } : {}
  const names = (arr) =>
    Array.isArray(arr) ? arr.filter((x) => typeof x === 'string').slice(0, 512) : undefined
  return {
    skills: names(message.skills),
    agents: names(message.agents),
    mcp: serverLabels(message.mcp_servers, 'status'),
  }
}

export function codexResources(kind, result) {
  if (kind === 'servers') return { mcp: serverLabels(result, 'runtimeStatus') }
  if (kind === 'hooks') {
    const hooks = result?.data?.[0]?.hooks
    return Array.isArray(hooks)
      ? {
          hooks: hooks
            .slice(0, 512)
            .map((item) => item.eventName ?? item.event)
            .filter((s) => typeof s === 'string'),
        }
      : {}
  }
  // Agents may also have scalar settings (max_depth etc.). Only object
  // keys describe configured roles. The config itself stays in app-server.
  const roles = result?.config?.agents
  return roles && typeof roles === 'object'
    ? {
        agents: Object.keys(roles)
          .filter((key) => roles[key] && typeof roles[key] === 'object' && !Array.isArray(roles[key]))
          .slice(0, 512),
      }
    : {}
}

// Older app-servers can reject any one of the optional RPCs. Discover each
// independently and only publish while this command list is still current.
export function publishCodexResources(session, shouldPublish, queries) {
  async function report(kind, query) {
    try {
      const data = codexResources(kind, await query())
      if (shouldPublish() && Object.keys(data).length)
        await session.update({ sessionUpdate: 'session_info_update', _meta: { 'dsh/resources': data } })
    } catch {}
  }
  for (const [kind, query] of Object.entries(queries)) void report(kind, query)
}
