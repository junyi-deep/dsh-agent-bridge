import { createHash } from 'node:crypto';
export function teamMcpNames(serverName, definitions) {
    // Claude Code qualifies even tools whose DSH names already start with mcp__.
    const budget = 64 - `mcp__${serverName}__`.length;
    if (budget < 18)
        throw Error('ACP MCP server name exceeds the tool name budget');
    const aliases = new Map();
    // Accept exact legacy names, but never add a second entry to tools/list.
    const byName = new Map(definitions);
    // Reserve all native names first, including normalizations used by OpenCode
    // on Windows. A collision must never redirect an old call or project grant.
    const reserved = new Set([...definitions.keys()].map((name) => name.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase()));
    for (const name of [...definitions.keys()].sort()) {
        if (name.length <= budget && /^[a-zA-Z0-9_-]+$/.test(name))
            continue;
        const stem = name
            .replace(/^mcp__([a-zA-Z0-9-]+)__\1_/, '$1_')
            .replace(/^mcp__/, '')
            .replace(/[^a-zA-Z0-9-]+/g, '_')
            .slice(0, budget - 17);
        let alias;
        for (let attempt = 0;; attempt++) {
            const hash = createHash('sha256')
                .update(JSON.stringify([name, attempt]))
                .digest('hex');
            alias = `${stem}_${hash.slice(0, 16)}`;
            if (!reserved.has(alias.toLowerCase()))
                break;
        }
        reserved.add(alias.toLowerCase());
        aliases.set(name, alias);
        byName.set(alias, definitions.get(name));
    }
    return {
        byName,
        advertise: (name) => aliases.get(name) ?? name,
        // Keep the original searchable when tool discovery is deferred. Only
        // advertise names in this lease, never another session's qualified name.
        describe: (name, description) => aliases.has(name) ? `DSH tool ${JSON.stringify(name)}. ${description ?? ''}` : description,
    };
}
