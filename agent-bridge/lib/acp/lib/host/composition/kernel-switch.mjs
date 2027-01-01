var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
// Only the bundled adapter installs this service. The DSH event log, permission audit,
// activities and child projections keep the original session ID throughout a switch.
// The mutable single-owner ACP rows move as a unit, under the adapter's own DB lock.
import { isAcpSessionModelSwitch } from '../../contract/model-transition.js';
import { redactSecretText } from '../../contract/redaction.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
// Fresh DSH workspace sessions and sessions read back from SQLite may differ
// only in whether root delegationDepth is written explicitly as zero. Never
// normalize any other field or apply this rule to seeded child identities.
function rootHeader(header) {
    if (header?.origin !== undefined || header?.parentSession !== undefined || !header)
        return header;
    return header.delegationDepth === undefined ? { ...header, delegationDepth: 0 } : header;
}
export async function hasPersistedKernelSelection(ctx, agent, seq, selection) {
    const env_1 = { stack: [], error: void 0, hasError: false };
    try {
        const persistence = ctx.get('sessionPersistence', false);
        if (!persistence)
            return false;
        const session = agent.session;
        const stored = __addDisposableResource(env_1, await persistence.open(session.id, 'read'), true);
        const event = (await stored.read(seq, 1)).events[0];
        return (ctx.get('sessions', false)?.get(session.id) === session &&
            isDeepStrictEqual(rootHeader(stored.header), rootHeader(session.header)) &&
            event?.seq === seq &&
            event.type === 'model/selection' &&
            isDeepStrictEqual(event.data, selection));
    }
    catch (e_1) {
        env_1.error = e_1;
        env_1.hasError = true;
    }
    finally {
        const result_1 = __disposeResources(env_1);
        if (result_1)
            await result_1;
    }
}
const tables = [
    'bindings',
    'option_snapshots',
    'recovery_states',
    'mode_intents',
    'managed_model_intents',
    'dispatch_ledger',
];
const schema = `
CREATE TABLE IF NOT EXISTS bridge_history_grants (
  scope TEXT PRIMARY KEY, endpoints TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS bridge_account_origins (
  sid TEXT NOT NULL, provider TEXT NOT NULL, identity TEXT NOT NULL, PRIMARY KEY (sid,provider)
) STRICT;
CREATE TRIGGER IF NOT EXISTS bridge_account_delete AFTER INSERT ON deleted_sessions
BEGIN
  DELETE FROM bridge_account_origins WHERE sid=NEW.session_id;
END;
CREATE TABLE IF NOT EXISTS bridge_kernel_slots (
  sid TEXT NOT NULL, route TEXT NOT NULL, workspace TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, effort TEXT, native_id TEXT,
  entered_at INTEGER NOT NULL, left_at INTEGER, payload TEXT, share_from INTEGER, digest TEXT, grant_key TEXT, retired INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sid, route),
  CHECK ((left_at IS NULL) = (payload IS NULL))
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS bridge_kernel_active ON bridge_kernel_slots(sid) WHERE left_at IS NULL;
CREATE TRIGGER IF NOT EXISTS bridge_kernel_delete AFTER INSERT ON deleted_sessions
BEGIN DELETE FROM bridge_kernel_slots WHERE sid = NEW.session_id; END;
CREATE TRIGGER IF NOT EXISTS bridge_kernel_dispatch BEFORE INSERT ON dispatch_ledger
BEGIN
  SELECT RAISE(ABORT, 'ACP_KERNEL_CHANGED') WHERE EXISTS (
    SELECT 1 FROM bridge_kernel_slots WHERE sid = NEW.dsh_session_id AND left_at IS NULL
    AND provider IS NOT NEW.provider);
END;
` +
    ['INSERT', 'UPDATE']
        .map((op) => `
CREATE TRIGGER IF NOT EXISTS bridge_kernel_bind_${op} AFTER ${op} ON bindings
BEGIN
  SELECT RAISE(ABORT, 'ACP_KERNEL_CHANGED') WHERE EXISTS (
    SELECT 1 FROM bridge_kernel_slots WHERE sid = NEW.dsh_session_id AND left_at IS NULL
    AND provider IS NOT NEW.acp_provider_id);
  UPDATE bridge_kernel_slots SET native_id = NEW.acp_session_id
    WHERE sid = NEW.dsh_session_id AND left_at IS NULL;
END;`)
        .join('\n');
const route = (provider) => (provider.startsWith('acp-') ? provider : 'dsh');
const digest = (input) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const unavailable = '无法核验内核绑定，请检查原会话连接后重试。';
const changed = '会话已变化，请重新选择内核。';
const busy = '请等待回复、工具、审批和子代理结束后再切换。';
const recovery = '请先在原内核中核对未确认的操作，并完成恢复。';
function check(condition, message = unavailable) {
    if (!condition)
        throw Object.assign(new Error(message), { bridgeKernel: true });
}
function snapshot(db, sid) {
    const rows = {};
    for (const table of tables) {
        const matched = db.prepare('SELECT * FROM ' + table + ' WHERE dsh_session_id = ?').all(sid);
        check(matched.length <= 1);
        if (matched.length)
            rows[table] = matched[0];
    }
    return rows;
}
function restore(db, sid, rows) {
    check(Object.keys(rows).every((key) => tables.includes(key)));
    for (const table of tables) {
        db.prepare('DELETE FROM ' + table + ' WHERE dsh_session_id = ?').run(sid);
        const row = rows[table];
        if (!row)
            continue;
        // Only fixed table names and SQLite's own positional column order form SQL.
        const columns = db
            .prepare('PRAGMA table_info(' + table + ')')
            .all()
            .map((c) => c.name);
        check(row.dsh_session_id === sid &&
            Object.keys(row).length === columns.length &&
            columns.every((key) => Object.hasOwn(row, key)));
        db.prepare('INSERT INTO ' + table + ' VALUES (' + columns.map(() => '?').join(',') + ')').run(...columns.map((key) => row[key]));
    }
}
export function createKernelSwitch(ctx, sidecar, profiles, hooks) {
    const switching = new Set();
    const hasSlots = (db) => db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='bridge_kernel_slots'").get();
    const active = (sid, db = sidecar.openIfExists()) => hasSlots(db) ? db.prepare('SELECT * FROM bridge_kernel_slots WHERE sid=? AND left_at IS NULL').get(sid) : undefined;
    const parked = (sid, db = sidecar.openIfExists()) => hasSlots(db)
        ? db
            .prepare('SELECT * FROM bridge_kernel_slots WHERE sid=? AND left_at IS NOT NULL ORDER BY left_at DESC')
            .all(sid)
        : [];
    const installed = (provider) => route(provider) === 'dsh' || hooks.ownsProvider(provider);
    const owner = (agent, workspace) => {
        const ws = ctx.get('workspaceRegistry', false);
        return (!ctx.fiber.signal.aborted &&
            !ws?.archivedSessionIds.includes(agent.id) &&
            ws?.list().some((w) => w.id === workspace && w.sessionIds.includes(agent.id)) &&
            ctx.get('agents', false)?.get(agent.id) === agent &&
            ctx.get('sessions', false)?.get(agent.id) === agent.session);
    };
    // A pending stock picker selection is not authority to swap a native binding.
    // A crash between the DSH append and the SQLite transaction also fails closed.
    function gate(agent, target) {
        if (switching.has(agent.id))
            return 'blocked';
        const slot = active(agent.id);
        if (!slot)
            return 'none';
        const selected = agent.model?.current?.();
        if (!owner(agent, slot.workspace) ||
            agent.session.header.origin !== undefined ||
            route(target.provider) !== slot.route ||
            !installed(target.provider) ||
            selected?.provider !== target.provider ||
            selected.model !== target.model)
            return 'blocked';
        const event = agent.session.snapshotEvents(slot.entered_at, slot.entered_at + 1)[0];
        if (event?.type !== 'model/selection' || event.data.provider !== slot.provider || event.data.model !== slot.model)
            return 'blocked';
        const crossing = route(agent.session.requestHeader()?.config.provider ?? '') !== slot.route;
        if (slot.route === 'dsh')
            return crossing ? 'resume' : 'current';
        const row = sidecar.stmtGetBinding.get(agent.id);
        if (slot.native_id !== (row?.acp_session_id ?? null) || (row && row.acp_provider_id !== slot.provider))
            return 'blocked';
        if (crossing && target.model !== slot.model)
            return 'blocked';
        return !row ? 'new' : crossing ? 'resume' : 'current';
    }
    function assertIdle(sid) {
        let cannotRestore = false;
        for (const profile of profiles.values()) {
            const runtime = profile.runtimeForSession(sid);
            check(!profile.closing &&
                !profile.ownsActiveDispatch(sid) &&
                !profile.localSettlementStatus(sid) &&
                !profile.recoveryStateFallback(sid) &&
                !profile.sessionControls.writes.has(sid) &&
                !profile.launchRestores.has(sid) &&
                ![...profile.pendingRecoveries].some((r) => r.sessionId === sid) &&
                !runtime?.hasPendingHostCalls?.() &&
                !runtime?.hasUncommittedHostFeedback?.() &&
                !runtime?.hasRetainedHostFeedback?.() &&
                !runtime?.activeReview, busy);
            const caps = runtime?.liveAgentCapabilities;
            if (caps && runtime.acpSessionId && !caps.loadSession && caps.sessionCapabilities?.resume == null)
                cannotRestore = true;
        }
        return cannotRestore;
    }
    // An absent session or an unsupported resume operation is conclusive.
    // Timeouts, missing replies and mismatched IDs never justify starting over.
    function lost(rows) {
        if (!rows.recovery_states)
            return false;
        const r = hooks.recovery(JSON.parse(rows.recovery_states.payload));
        return (!!r?.acpSessionId &&
            !r.disconnectedDispatchKey &&
            !r.interruptedTurnId &&
            ((r.kind === 'session-lost' && r.cause === 'id-not-found') ||
                (r.kind === 'reconciliation-required' && r.cause === 'capability-missing')));
    }
    function validate(sid, workspace, provider, rows, expectedId, departing = false) {
        const binding = rows.bindings && sidecar.parseBindingRow(rows.bindings);
        if (rows.bindings) {
            check(binding &&
                binding.provider === provider &&
                'acp-' + binding.profileId === provider &&
                binding.agentSessionId === rows.bindings.acp_session_id &&
                rows.bindings.acp_provider_id === provider &&
                (binding.workspaceId == null || binding.workspaceId === workspace));
            const profile = profiles.get(binding.profileId);
            const config = profile?.readConfig();
            if (!departing)
                check(config &&
                    profile.matchesExecutionHost(binding) &&
                    hooks.compatible(binding.launchFingerprint, profile.launchFingerprint(config)), '内核启动配置已改变，请先恢复原来的账号和启动配置。');
        }
        if (expectedId !== undefined)
            check((binding?.agentSessionId ?? null) === expectedId);
        if (rows.recovery_states) {
            const state = hooks.recovery(JSON.parse(rows.recovery_states.payload));
            check((state?.kind === 'healthy' || lost(rows)) &&
                state.dshSessionId === sid &&
                state.lastUserAction !== 'rebind-blank' &&
                (!state.provider || state.provider === provider) &&
                (!state.acpSessionId || state.acpSessionId === binding?.agentSessionId), recovery);
        }
        check(!rows.dispatch_ledger || (rows.dispatch_ledger.state === 'settled' && rows.dispatch_ledger.provider === provider), recovery);
        check(!rows.managed_model_intents || rows.managed_model_intents.confirmed === 1, recovery);
        return binding;
    }
    function plan(agent, workspace, target) {
        const sid = agent.id;
        const db = sidecar.ensureDb();
        const current = agent.model?.current?.();
        const header = agent.session.requestHeader()?.config;
        const slot = active(sid, db);
        // A recorded identity may be retired. Its binding can be parked but must
        // pass full validation if it is ever restored.
        const recorded = current &&
            hasSlots(db) &&
            db.prepare('SELECT 1 FROM bridge_account_origins WHERE sid=? AND provider=?').get(sid, current.provider);
        check(agent.session.header.origin === undefined &&
            !agent.session.header.parentSession &&
            (header || recorded) &&
            current &&
            owner(agent, workspace) &&
            (!slot || slot.workspace === workspace), changed);
        check(route(current.provider) !== route(target.provider) &&
            installed(target.provider) &&
            (recorded || installed(current.provider)));
        check((slot?.route ?? route(header?.provider ?? current.provider)) === route(current.provider), '请先选回上次使用的内核。');
        check(!db.prepare('SELECT 1 FROM pending_permission_withdrawals WHERE dsh_session_id=?').get(sid), busy);
        check(!db.prepare('SELECT 1 FROM deleted_sessions WHERE session_id=?').get(sid), changed);
        const rows = snapshot(db, sid);
        const original = validate(sid, workspace, current.provider, rows, slot?.native_id, !!recorded && !installed(current.provider));
        if (route(current.provider) !== 'dsh')
            check(original || slot?.native_id === null || recorded, '请先完成原内核的首次连接。');
        const prior = parked(sid, db).find((r) => r.route === route(target.provider));
        check(!prior || prior.workspace === workspace);
        const restoreRows = prior && !prior.retired ? JSON.parse(prior.payload) : {};
        const restoring = validate(sid, workspace, target.provider, restoreRows, prior?.retired ? null : prior?.native_id);
        const applyChoice = restoring && isAcpSessionModelSwitch(prior, target, ctx.get('agentPresets', false)?.presetForSession(agent.session), profiles.get(restoring.profileId)?.supportsNamedModelSwitch?.(target.provider) === true);
        const selection = restoring && !applyChoice
            ? {
                provider: prior.provider,
                model: prior.model,
                ...(prior.effort ? { reasoningEffort: prior.effort } : {}),
            }
            : target;
        const saved = original && header?.provider === current.provider && header.model !== current.model ? header : current;
        return {
            db,
            prior,
            current: saved,
            rows,
            restoreRows,
            selection,
            originalId: original?.agentSessionId ?? null,
            returnId: restoring?.agentSessionId ?? null,
            from: restoring?.committedPromptOrdinal > 0 ? prior.left_at : 0,
            revision: digest([
                sid,
                workspace,
                agent.session.seq,
                slot,
                prior,
                saved,
                target.provider,
                target.model,
                selection,
                rows.bindings,
                rows.recovery_states,
                rows.dispatch_ledger,
            ]),
        };
    }
    function remember(grant) {
        database().prepare('INSERT OR REPLACE INTO bridge_history_grants VALUES (?,?)').run(grant.key, JSON.stringify(grant));
    }
    function commit(agent, workspace, before, options, at) {
        const { db, selection, current, originalId, returnId, rows, prior, restoreRows } = before;
        const sid = agent.id;
        sidecar.transaction(() => {
            db.exec(schema);
            check(!db.prepare('SELECT 1 FROM deleted_sessions WHERE session_id=?').get(sid), changed);
            check(!db.prepare('SELECT 1 FROM pending_permission_withdrawals WHERE dsh_session_id=?').get(sid), busy);
            check(digest(snapshot(db, sid)) === digest(rows) &&
                digest(parked(sid, db).find((r) => r.route === route(selection.provider)) ?? null) === digest(prior ?? null), changed);
            if (options.destination)
                db.prepare('INSERT OR IGNORE INTO bridge_account_origins VALUES (?,?,?)').run(sid, selection.provider, JSON.stringify(options.destination));
            if (options.remember)
                remember(options.remember);
            const previous = active(sid, db);
            check(!previous || previous.route === route(current.provider), changed);
            db.prepare('DELETE FROM bridge_kernel_slots WHERE sid=? AND route IN (?,?)').run(sid, route(selection.provider), route(current.provider));
            db.prepare(`INSERT INTO bridge_kernel_slots
        (sid, route, workspace, provider, model, effort, native_id, entered_at, left_at, payload, retired)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(sid, route(current.provider), workspace, current.provider, current.model, current.reasoningEffort ?? null, originalId, previous?.entered_at ?? 0, at, JSON.stringify(rows), Number(options.cannotRestore || lost(rows)));
            db.prepare(`INSERT INTO bridge_kernel_slots
        (sid, route, workspace, provider, model, effort, native_id, entered_at, share_from, digest, grant_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(sid, route(selection.provider), workspace, selection.provider, selection.model, selection.reasoningEffort ?? null, returnId, at, options.share ? options.from : null, options.share ? options.digest : null, options.grant ?? null);
            restore(db, sid, restoreRows);
        });
    }
    function database() {
        const db = sidecar.ensureDb();
        if (!hasSlots(db))
            db.exec(schema);
        return db;
    }
    return {
        identity(sid, provider, source) {
            const db = database();
            if (source)
                db.prepare('INSERT OR IGNORE INTO bridge_account_origins VALUES (?,?,?)').run(sid, provider, JSON.stringify(source));
            const row = db
                .prepare('SELECT identity FROM bridge_account_origins WHERE sid=? AND provider=?')
                .get(sid, provider);
            return row && JSON.parse(row.identity);
        },
        safeText(text) {
            return redactSecretText(text) === text;
        },
        grants() {
            return database()
                .prepare('SELECT endpoints FROM bridge_history_grants')
                .all()
                .map((row) => JSON.parse(row.endpoints));
        },
        remember(sid, { entered, scope, from, digest }) {
            check(!switching.has(sid), busy);
            const db = database();
            sidecar.transaction(() => {
                const result = db.prepare('UPDATE bridge_kernel_slots SET grant_key=?, share_from=?, digest=? WHERE sid=? AND provider=? AND entered_at=? AND left_at IS NULL').run(scope.key, from, digest, sid, scope.target.provider, entered);
                check(result.changes === 1, changed);
                remember(scope);
            });
        },
        revoke(key) {
            const db = database();
            sidecar.transaction(() => {
                db.prepare('DELETE FROM bridge_history_grants WHERE scope=?').run(key);
                db.prepare('UPDATE bridge_kernel_slots SET grant_key=NULL, share_from=NULL, digest=NULL WHERE grant_key=?').run(key);
            });
        },
        gate,
        selectModel(agent, workspace, target) {
            const current = agent.model.current();
            if (!owner(agent, workspace) || !hooks.ownsProvider(target.provider) ||
                agent.session.header.origin !== undefined || current?.provider !== target.provider ||
                agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length ||
                gate(agent, current) === 'blocked')
                return false;
            assertIdle(agent.id);
            const prior = agent.session.requestHeader()?.config;
            if (current.model !== target.model && prior && !isAcpSessionModelSwitch(current, target, ctx.get('agentPresets', false)?.presetForSession(agent.session), profiles.get(target.provider.slice(4))?.supportsNamedModelSwitch?.(target.provider) === true))
                return 'branch';
            if (gate(agent, current) === 'resume' && current.model !== target.model)
                return 'branch';
            hooks.select(agent, target);
            return true;
        },
        active,
        count(provider) {
            const db = sidecar.openIfExists();
            return hasSlots(db)
                ? db
                    .prepare('SELECT COUNT(*) n FROM bridge_kernel_slots WHERE provider=? AND left_at IS NOT NULL AND native_id IS NOT NULL')
                    .get(provider).n
                : 0;
        },
        providers() {
            const db = sidecar.openIfExists();
            return hasSlots(db)
                ? db
                    .prepare('SELECT DISTINCT provider FROM bridge_kernel_slots WHERE left_at IS NOT NULL AND native_id IS NOT NULL')
                    .all()
                    .map((row) => row.provider)
                : [];
        },
        parked: (sid) => parked(sid).map(({ provider, model, native_id, entered_at, left_at }) => ({
            provider, model, nativeId: native_id, entered: entered_at, left: left_at,
        })),
        preview(agent, workspace, target) {
            check(!switching.has(agent.id), busy);
            const p = plan(agent, workspace, target);
            return { model: p.selection.model, resume: !!p.returnId, revision: p.revision, from: p.from };
        },
        async change(agent, workspace, target, options, current) {
            const sid = agent.id;
            check(!switching.has(sid), busy);
            switching.add(sid);
            const at = agent.session.seq;
            const old = agent.model.current();
            let selected;
            try {
                check(current() && owner(agent, workspace), changed);
                const cannotRestore = assertIdle(sid);
                const first = plan(agent, workspace, target);
                check(first.revision === options.revision, changed);
                for (const profile of profiles.values()) {
                    if (profile.runtimeForSession(sid))
                        await profile.disposeSession({ id: sid, identity: agent.session });
                }
                assertIdle(sid);
                const before = plan(agent, workspace, target);
                check(before.revision === options.revision && current() && owner(agent, workspace), changed);
                selected = before.selection;
                hooks.select(agent, selected);
                const saved = (await ctx.get('sessions').flush(agent.session)) && (await hooks.persisted(ctx, agent, at, selected));
                check(saved && current(selected) && owner(agent, workspace), changed);
                assertIdle(sid);
                commit(agent, workspace, before, { ...options, cannotRestore }, at);
            }
            catch (error) {
                // A lost response must never trigger inference. Roll back only our own append.
                if (selected &&
                    owner(agent, workspace) &&
                    agent.session.seq === at + 1 &&
                    agent.model.current()?.provider === selected.provider &&
                    agent.model.current()?.model === selected.model) {
                    hooks.select(agent, old);
                    await ctx.get('sessions').flush(agent.session);
                }
                throw error;
            }
            finally {
                switching.delete(sid);
            }
        },
    };
}
