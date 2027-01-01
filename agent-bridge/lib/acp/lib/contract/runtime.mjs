export function turnOutcome(dispatched, response) {
    if (!dispatched)
        return 'idle';
    if (response?.stopReason === 'cancelled')
        return 'cancelled';
    return response?.stopReason ? 'finished' : 'unknown';
}
export function compactionStatus(previous, update) {
    if (update.sessionUpdate !== 'compaction_update')
        return previous;
    if (update.status === 'in_progress')
        return 'running';
    if (update.status === 'completed')
        return 'completed';
    if (update.status === 'cancelled' || update.status === 'failed')
        return update.status;
    return previous;
}
// Compaction is a control operation. The terminal ACP status is its receipt.
// Neither automatic compaction nor a summary chunk answers a user's prompt.
export function compactReceipt(command, response, status, locale) {
    if (!/^\/compact(?:\s|$)/.test(command ?? '') || response?.stopReason !== 'end_turn' || status !== 'completed')
        return;
    return !locale || locale === 'auto' || locale.startsWith('zh')
        ? '已压缩当前会话的上下文。'
        : 'Context compacted for this session.';
}
// A passive read never creates or resumes an agent session. Keep only state
// codes on an evicted runtime. In particular, no content, IDs or token costs.
export function runtimeView(adapter, sid) {
    const session = adapter?.sessionOf(sid);
    const owner = session?.identity ?? session;
    if (!owner)
        return null;
    const runtime = adapter.runtimeForSession(sid);
    if (!runtime)
        return adapter.bridgeLastTurns?.get(owner) ?? null;
    if (adapter.runtimeOwners.get(runtime) !== owner)
        return null;
    const { used, size } = runtime.contextUsage ?? {};
    const live = runtime.connection?.isTransportAvailable === true && !runtime.cancelledSessionRefreshPending;
    const model = runtime.configOptions?.find(o => o.category === 'model' && o.type === 'select');
    const images = model?.options?.find(o => o.value === model.currentValue)?._meta?.['dsh/images'];
    const turn = runtime.promptActive
        ? runtime.promptSignal?.aborted
            ? 'stopping'
            : 'running'
        : (runtime.bridgeTurn ?? 'idle');
    return {
        turn,
        ...(runtime.bridgeReceived && { received: true }),
        followup: runtime.bridgeFollowup ?? 'none',
        ...(live && typeof runtime.inputImageSupported === 'boolean' && {
            images: runtime.inputImageSupported && images !== false,
            ...(images !== undefined && { imageModel: model.currentValue }),
        }),
        steering: live && runtime.canSteer === true && turn !== 'stopping' && !runtime.activeReview?.bridgeCommand,
        ...(live && runtime.nativeCommands && { directory: runtime.nativeCommands.connectionId, commands: runtime.nativeCommands.commands.map(c => c.name.replace(/^\//, '')) }),
        compact: live && !!runtime.nativeCommands?.commands.some((c) => c.name === 'compact' || c.name === '/compact'),
        ...(Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(used) && used >= 0
            ? { usage: { used, size }, ...(live && runtime.bridgeSample && { sample: runtime.bridgeSample }) }
            : {}),
        ...(runtime.bridgeCompaction && { compaction: runtime.bridgeCompaction }),
    };
}
