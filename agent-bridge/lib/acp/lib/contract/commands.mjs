// DSH's resume button starts a new turn with source "goal", not "user".
// Only the first step following the matching host resume event is eligible.
// The adapter still verifies the binding, dispatch key and disjoint input IDs.
export async function manualGoalResume(session, messages, proof) {
    if (proof?.step !== 1 || !Number.isSafeInteger(proof.turn))
        return false;
    const goals = messages.filter((m) => m.source.kind === 'goal');
    if (goals.length !== 1 ||
        messages.some((m) => !['goal', 'time-context', 'runtime-context', 'skill-catalog'].includes(m.source.kind)))
        return false;
    const { id, source } = goals[0];
    if (!id ||
        !proof.acceptedMessageIds.includes(id) ||
        !source.goalId ||
        !Number.isSafeInteger(source.revision) ||
        !Number.isSafeInteger(source.round))
        return false;
    const owner = session?.identity;
    const end = owner?.seq;
    if (!Number.isSafeInteger(end) || !owner.readEvents)
        return false;
    const events = await owner.readEvents(0, end);
    if (owner.seq !== end || !Array.isArray(events) || events.length !== end)
        return false;
    const start = events.findLastIndex((e) => e.type === 'turn/start' || e.type === 'turn/end');
    if (start < 1 || events[start].type !== 'turn/start' || events[start].data.turn !== proof.turn)
        return false;
    const step = events.findLastIndex((e) => e.type === 'step/start' || e.type === 'step/end');
    if (step <= start || events[step].type !== 'step/start' || events[step].seq !== proof.startSeq)
        return false;
    const logged = events.slice(step + 1).find((e) => e.type === 'user/message' && e.data.id === id)?.data.source;
    if (logged?.kind !== 'goal' ||
        logged.goalId !== source.goalId ||
        logged.revision !== source.revision ||
        logged.round !== source.round)
        return false;
    const change = events.findLastIndex((e) => e.type === 'goal/change');
    if (change < 0 ||
        change >= start ||
        events.slice(change + 1, start).some((e) => e.type === 'turn/start' || e.type === 'turn/end'))
        return false;
    const d = events[change].data;
    return (d.operation === 'resume' &&
        d.goal?.phase === 'active' &&
        d.goal.id === source.goalId &&
        d.goal.revision === source.revision &&
        d.roundsStarted + 1 === source.round);
}
export function commandRevision(messages) {
    const command = messages.find(m => m.source.kind === 'user' && m.source.rpcId?.startsWith('bridge-command-'));
    return command?.source.rpcId.split('.')[1];
}
export function pickedCommand(messages) {
    const picked = messages.filter(({ source }) => source.kind === 'user' &&
        (!source.principal || source.principal.kind === 'owner') &&
        /^bridge-command-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?:\.[a-f0-9-]{36})?$/i.test(source.rpcId));
    if (!picked.length)
        return;
    const [m] = picked;
    // A queue can combine inputs. Do not let other user text, plugin notices,
    // custom instructions, or attachment placeholders become command arguments.
    const part = m.content[0];
    if (picked.length !== 1 ||
        part?.type !== 'text' ||
        !/^[/$]\S+/.test(part.text) ||
        m.content.slice(1).some((p) => p.type !== 'image') ||
        messages.some((x) => x !== m && !['time-context', 'runtime-context', 'skill-catalog', 'model-selection'].includes(x.source.kind)))
        throw new Error('当前回合还有其他输入，请单独发送内核命令。');
    return part.text;
}
/** @param {new () => Error} NotDispatched
 * @param {string} [revision]
 * @param {string} [peer] */
export function commandBlocks(text, content, directory, NotDispatched = Error, revision = undefined, peer = undefined) {
    // A normal Error can leave a persisted "remote outcome unknown" guard even
    // though the local check ran before connection.prompt. Use ACP's rollback.
    const reject = (message) => {
        throw Object.assign(new NotDispatched(), { message });
    };
    if (revision && directory?.connectionId !== revision)
        reject('当前连接的命令目录已变化，请重新选择。');
    const token = text.split(/\s/, 1)[0];
    if (peer === 'dsh-agent-bridge-codex' && token === '/compact' &&
        (text.trim() !== token || content.some(p => p.type === 'image')))
        reject('当前内核压缩不接受参数或附件，请移除后重试。');
    const offered = directory?.commands.filter((c) => (c.name.startsWith('$') || c.name.startsWith('/') ? c.name : '/' + c.name) === token);
    if (offered?.some(c => c.ambiguous) || (token.startsWith('$') && offered?.length > 1))
        reject('同名技能无法指定来源，请先在内核中停用重复项。');
    if (!offered?.length)
        reject('内核未加载此命令，请检查项目权限和当前连接的命令目录。');
    const command = content.find((p) => p.type === 'text' && p.text === text);
    if (!command)
        reject('命令内容已变化，请重新选择。');
    return [command, ...content.filter((p) => p.type === 'image')];
}
// Claude can advertise models while signed out. Ask the running bridge, which
// sees the actual launch environment. Never read credentials or retain accounts.
export async function claudeSignedOut(connection, signal) {
    if (connection.agentInfo?.name !== '@agentclientprotocol/claude-agent-acp' ||
        connection.agentCapabilities?.auth?.status == null)
        return false;
    const status = await connection.rpc('auth/status', (agent) => agent.request('auth/status', {}), { signal }, 6500);
    return status.state === 'unauthenticated';
}
