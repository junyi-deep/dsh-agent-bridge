// An activity node can mount after switching, before session/new has committed a
// binding for the next provider. A text-only turn has no activity_journal rows.
// Recognize a *previously committed* owner only at the journal read boundary.
// Never substitute a live model selection, or alter admission/dispatch ownership.
export async function journalOwner(sidecar, sid) {
    if (!sidecar)
        return false;
    if (await sidecar.hasDurableActivityOwner(sid))
        return true;
    const db = sidecar.openIfExists?.();
    if (!db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='bridge_kernel_slots'").get())
        return false;
    const saved = db
        .prepare(`
    SELECT parked.workspace, parked.provider, parked.native_id, audit.time, audit.payload
      FROM bridge_kernel_slots AS parked
      JOIN bridge_kernel_slots AS current_slot ON current_slot.sid = parked.sid
        AND current_slot.workspace = parked.workspace AND current_slot.left_at IS NULL
        AND current_slot.native_id IS NULL
      JOIN audit ON audit.dsh_session_id = parked.sid AND audit.kind = 'binding'
        AND audit.acp_provider_id = parked.provider AND audit.acp_session_id = parked.native_id
        AND audit.time = json_extract(parked.payload, '$.bindings.time')
        AND audit.payload = json_extract(parked.payload, '$.bindings.payload')
     WHERE parked.sid = ? AND parked.left_at IS NOT NULL AND parked.route = parked.provider
       AND parked.native_id IS NOT NULL AND json_valid(parked.payload)
       AND parked.sid = json_extract(parked.payload, '$.bindings.dsh_session_id')
       AND parked.provider = json_extract(parked.payload, '$.bindings.acp_provider_id')
       AND parked.native_id = json_extract(parked.payload, '$.bindings.acp_session_id')
       AND NOT EXISTS (SELECT 1 FROM bindings WHERE dsh_session_id = parked.sid)
       AND NOT EXISTS (SELECT 1 FROM deleted_sessions WHERE session_id = parked.sid)
     ORDER BY parked.left_at DESC LIMIT 1
  `)
        .get(sid);
    // The new binding may have committed while the initial owner read yielded.
    if (!saved)
        return sidecar.hasDurableActivityOwner(sid);
    const binding = sidecar.parseBindingRow(saved);
    return (!!binding &&
        binding.provider === saved.provider &&
        'acp-' + binding.profileId === saved.provider &&
        binding.agentSessionId === saved.native_id &&
        (binding.workspaceId == null || binding.workspaceId === saved.workspace));
}
