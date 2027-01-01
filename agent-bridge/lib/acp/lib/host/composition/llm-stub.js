/**
 * Model discovery for one configured Agent. AcpProfileAdapter delegates its
 * picker and Settings queries here and owns the live conversation stream.
 */
/// <reference types="node" />
import os from 'node:os';
import { acpRouteNames, disambiguateModelLabels } from '../../contract/model-labels.js';
import { LlmAdapter, LlmError, ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { acpProbeConfigKey, acpProbeFresh } from '../../domain/session/agent-config.js';
import { effectiveRuntimeOf, profileDisplayName, retiredAgentReason } from '../../contract/agent-config.js';
import { matchesReviewer } from '../../contract/review-cli.js';
import { modelProbeOptions, supportsAgentManagedModels } from '../../agents/compatibility.js';
import { acpConfigOptionsSnapshot } from '../../protocol/v1/config-options.js';
import { optionsForModel, reasoningChoices } from '../../domain/session/acp-config-options.js';
import { acpCanonicalHash16 } from '../../persistence/sidecar.js';
import { AcpClientConnection } from '../../protocol/v1/connection.js';
import { AcpClientError } from '../../protocol/v1/errors.js';
import { providerFailureHint } from '../../protocol/v1/request-error.js';
import { ACP_CURRENT_CONFIG_MODEL_ID, acpDeclaredModelRoute, acpModelConfigOption, acpModelSelection, } from '../../contract/model-selection.js';
/** Resolve ACP thought-level metadata into DSH's adapter-owned reasoning shape. */
export function reasoningInfoFromConfigOptions(configOptions) {
    const choices = reasoningChoices(configOptions);
    if (!choices)
        return undefined;
    const efforts = choices.entries.map((entry) => ({
        id: ReasoningEffortId(entry.value),
        name: entry.name,
        ...(entry.description === undefined || entry.description === null ? {} : { description: entry.description }),
    }));
    const current = choices.current;
    return {
        efforts,
        ...(efforts.some((effort) => effort.id === current) ? { defaultEffort: ReasoningEffortId(current) } : {}),
    };
}
export function probeModels(provider, configOptions) {
    const option = acpModelConfigOption(configOptions);
    const seen = new Set();
    const models = [];
    for (const entry of option?.options ?? []) {
        // SessionConfigSelectOptions is a flat option list OR a group list; devin's
        // 40-variant catalog arrives grouped. Flatten without assuming either.
        const options = 'options' in entry ? entry.options : [entry];
        for (const item of options) {
            // LlmRuntime.listModels rejects duplicates with INVALID_CATALOG, which
            // would fail the whole provider row — dedupe at the source instead.
            if (seen.has(item.value))
                continue;
            seen.add(item.value);
            models.push({
                provider,
                id: acpDeclaredModelRoute(item.value),
                name: item.name,
                ...(item.description === undefined || item.description === null ? {} : { description: item.description }),
            });
        }
    }
    if (models.length === 0)
        return [{ provider, id: ACP_CURRENT_CONFIG_MODEL_ID, name: acpRouteNames.en.agentCurrentConfiguration }];
    return disambiguateModelLabels(models);
}
function unverified(models) {
    return models.map(model => ({
        ...model, badge: { tone: 'warning', text: { en: 'Incomplete model list', zh: '目录不完整' } },
    }));
}
/** A missing model is conclusive only for a fresh catalog from the actual reviewer's verified launch. */
export function checkedReviewModels(agent, profile, snapshot) {
    if (snapshot?.result.kind === 'ok' &&
        matchesReviewer(agent, snapshot.result.agentInfo) &&
        acpProbeFresh(snapshot, acpProbeConfigKey(profile), Date.now()))
        return snapshot.result.models;
    if (agent !== 'devin' &&
        agent !== 'opencode' &&
        snapshot?.result.kind === 'ok' &&
        !matchesReviewer(agent, snapshot.result.agentInfo))
        return [];
    return undefined;
}
export function supportsNamedModelSwitch(result, profile) {
    const option = acpModelConfigOption(result.configOptions);
    return (result.agentCapabilities?.loadSession === true &&
        supportsAgentManagedModels(result.agentInfo?.name, profile) &&
        option !== undefined &&
        option.description !== 'Incomplete model list' &&
        option.options.some((entry) => 'options' in entry
            ? entry.options.some((item) => item.value === option.currentValue)
            : entry.value === option.currentValue));
}
// Rebuild cached feedback from the classified failure. Launch commands,
// stderr, service responses and correlation ids stay out of the picker.
function probeError(kind, locale) {
    const zh = /^zh(?:[-_]|$)/i.test(locale ?? '');
    const hints = {
        'spawn-failure': ['无法启动内核。请检查安装、命令和执行权限。', 'Cannot start the kernel. Check the installation, command and execute permissions.'],
        auth_required: ['无法读取模型。请在内核设置中登录后再刷新。', 'Cannot load models. Sign in through kernel settings and refresh.'],
        'resource-exhausted': ['无法读取模型。请核对账号额度后再刷新。', 'Cannot load models. Check the account quota and refresh.'],
        timeout: ['读取模型超时。请检查内核连接后再刷新。', 'Model discovery timed out. Check the kernel connection and refresh.'],
        aborted: ['模型检查已取消。', 'Model check cancelled.'],
        crash: ['读取模型时内核已断开。请检查连接并刷新。', 'Disconnected while loading models. Check the connection and refresh.'],
        'protocol-error': ['无法读取模型。请检查内核版本与连接后再刷新。', 'Could not load models. Check the kernel version and connection, then refresh.'],
    };
    const message = providerFailureHint(kind, zh) || (hints[kind] ?? hints['protocol-error'])[zh ? 0 : 1];
    return LlmError.fromFailure({ message, code: 'ACP_PROBE_FAILED' });
}
/** A send can race background discovery. Its exact row has priority over
 * passive picker metadata. Cancelling a send never cancels another session. */
class ModelDiscoveryQueue {
    rejected = new Set();
    waiting = new Map();
    first() {
        return this.waiting.keys().next().value;
    }
    async wait(model, probe, caller) {
        const signal = caller ? AbortSignal.any([probe, caller]) : probe;
        signal.throwIfAborted();
        const done = Promise.withResolvers();
        const finish = () => done.resolve();
        const group = this.waiting.get(model) ?? new Set();
        this.waiting.set(model, group);
        group.add(finish);
        signal.addEventListener('abort', finish, { once: true });
        try {
            await done.promise;
            signal.throwIfAborted();
        }
        finally {
            signal.removeEventListener('abort', finish);
            if (group.delete(finish) && group.size === 0)
                this.waiting.delete(model);
        }
    }
    resolve(model) {
        for (const done of this.waiting.get(model) ?? [])
            done();
        this.waiting.delete(model);
    }
    finish() {
        for (const id of this.waiting.keys())
            this.resolve(id);
    }
}
/**
 * Probe helper owned by one ACP profile adapter. `stream()` throws guidance;
 * `listModels` serves that profile's shared ModelPicker/Settings probe cache.
 * Both success and failure are cached by config hash. Settings/health consumes
 * the latest outcome, while model selection can retain the last verified
 * catalog after an automatic refresh failure for the same configuration.
 */
export class AcpStubAdapter extends LlmAdapter {
    options;
    probeOptions;
    cache = new Map();
    lastGoodCatalog = new Map();
    /** In-flight probes, so concurrent catalog builds share one spawn per route. */
    inflight = new Map();
    preferred = new Map();
    pendingCleanup = new Set();
    /** Only a real selection may reorder discovery. DSH resolves the entire picker in parallel. */
    preferModel(provider, model) {
        const route = acpModelSelection(model);
        if (route.kind === 'declared-model')
            this.preferred.set(provider, route.value);
        else
            this.preferred.delete(provider);
    }
    async waitForModel(provider, model, preparing, signal) {
        const pending = this.inflight.get(provider);
        const entry = this.cache.get(provider);
        if (!pending || entry?.key !== pending.key || entry.result.kind !== 'ok' || entry.result.cleanup)
            return;
        const route = acpModelSelection(model);
        if (route.kind !== 'declared-model' || (!preparing && this.preferred.get(provider) !== route.value))
            return;
        if (optionsForModel(entry.result, model) !== undefined || pending.queue.rejected.has(route.value))
            return;
        await pending.queue.wait(route.value, pending.abort.signal, signal);
    }
    async close() {
        this.invalidateProbe();
        await Promise.allSettled(this.pendingCleanup);
    }
    constructor(options) {
        super();
        this.options = options;
        this.probeOptions = options.probeOptions ?? {};
    }
    providerInfo(provider) {
        const config = this.options.agents().get(provider);
        // Unknown route (a stale registration mid-swap) degrades to the bare id —
        // LlmRuntime refuses an empty name, and the registry's facts guard real swaps.
        return { id: provider, name: config === undefined ? provider : profileDisplayName(config) };
    }
    async listModels(provider, onProgress) {
        const config = this.options.agents().get(provider);
        if (config === undefined) {
            throw LlmError.fromFailure({
                message: `ACP provider "${provider}" is no longer configured; refresh the model catalog`,
                code: 'ACP_UNKNOWN_PROVIDER',
            });
        }
        const retired = retiredAgentReason(provider.replace(/^acp-/, ''), config);
        if (retired !== undefined)
            throw LlmError.fromFailure({ message: retired, code: 'ACP_AGENT_RETIRED' });
        const key = acpProbeConfigKey(config);
        const cached = this.cache.get(provider);
        if (cached !== undefined && acpProbeFresh(cached, key, Date.now())) {
            if (cached.result.kind === 'ok')
                return cached.result.models;
            const catalog = this.lastGoodCatalog.get(provider);
            if (catalog?.key === key)
                return unverified(catalog.models);
            throw probeError(cached.result.failureKind, this.options.locale?.());
        }
        const pending = this.inflight.get(provider);
        if (pending !== undefined && pending.key === key)
            return await pending.promise;
        pending?.abort.abort();
        const abort = new AbortController();
        const queue = new ModelDiscoveryQueue();
        const ready = Promise.withResolvers();
        let published = false;
        const progress = () => {
            if (abort.signal.aborted)
                return;
            try {
                onProgress?.();
            }
            catch {
                this.options.onWarn?.('Could not notify model discovery listeners');
            }
        };
        const finished = this.probeAndCache(provider, config, key, abort.signal, queue, (models) => {
            if (published)
                progress();
            else {
                published = true;
                ready.resolve(models);
            }
        })
            .finally(() => {
            if (this.inflight.get(provider)?.abort === abort)
                this.inflight.delete(provider);
            queue.finish();
            if (published)
                progress();
        })
            .then(ready.resolve, ready.reject);
        this.pendingCleanup.add(finished);
        void finished.then(() => this.pendingCleanup.delete(finished));
        this.inflight.set(provider, { key, abort, queue, promise: ready.promise });
        return await ready.promise;
    }
    /**
     * This route never serves a model call. The error is what a session whose
     * selection points at an ACP route surfaces (: switching a blank
     * session to an ACP provider mid-life reports guidance, and the runtime
     * normalizes the throw into a terminal stream failure).
     */
    stream(_options) {
        throw LlmError.fromFailure({
            message: 'An ACP provider does not execute through the native model-call path. Select the ACP model for a new session instead',
            code: 'ACP_STUB_ROUTE',
        });
    }
    /** Drop the probe. Single-route retries keep that generation's last verified display copy. */
    invalidateProbe(provider) {
        if (provider === undefined) {
            for (const item of this.inflight.values())
                item.abort.abort();
            this.inflight.clear();
            this.preferred.clear();
            this.cache.clear();
            this.lastGoodCatalog.clear();
            return;
        }
        this.inflight.get(provider)?.abort.abort();
        this.inflight.delete(provider);
        this.preferred.delete(provider);
        this.cache.delete(provider);
        // Keep only a matching generation for display if this refresh fails.
    }
    /** A saved profile can replace a running launch under the same route. */
    probeInFlight(provider, key) {
        return this.inflight.get(provider)?.key === key;
    }
    /** Last cached probe outcome for the health endpoint; undefined when never probed. */
    probeSnapshot(provider) {
        return this.cache.get(provider);
    }
    /** Session configuration from the last verified catalog for the current config. */
    configOptions(provider) {
        return this.currentCatalog(provider)?.configOptions;
    }
    /** Configuration confirmed after selecting one model in the disposable
     * probe session. A missing model-specific result cannot borrow another
     * model's reasoning choices. Agents without model-specific discovery keep
     * their original session-scoped snapshot. */
    configOptionsForModel(provider, model) {
        const catalog = this.currentCatalog(provider);
        return catalog && optionsForModel(catalog, model);
    }
    currentCatalog(provider) {
        const config = this.options.agents().get(provider);
        const catalog = this.lastGoodCatalog.get(provider);
        return config !== undefined && catalog?.key === acpProbeConfigKey(config) ? catalog : undefined;
    }
    async probeAndCache(provider, config, key, signal, queue, partial) {
        const publish = (probe) => {
            signal.throwIfAborted();
            const partial = config.nativeKernel === 'codex' &&
                acpModelConfigOption(probe.configOptions)?.description === 'Incomplete model list';
            const previous = partial && this.currentCatalog(provider);
            const discovered = probeModels(provider, probe.configOptions);
            const models = partial ? unverified(previous ? previous.models : discovered) : discovered;
            const entry = {
                key,
                at: Date.now(),
                result: {
                    kind: 'ok',
                    ...(partial && { partial: true }),
                    models,
                    authMethods: probe.authMethods,
                    agentInfo: probe.agentInfo,
                    agentCapabilities: probe.agentCapabilities,
                    ...('cleanup' in probe ? { cleanup: probe.cleanup } : {}),
                    capabilityHash: acpCanonicalHash16(probe.agentCapabilities ?? null),
                    protocolVersion: probe.protocolVersion,
                    ...(probe.modes ? { modes: probe.modes } : {}),
                    configOptions: acpConfigOptionsSnapshot(probe.configOptions),
                    ...(probe.modelConfigOptions === undefined
                        ? {}
                        : {
                            modelConfigOptions: Object.fromEntries(Object.entries(probe.modelConfigOptions).map(([model, options]) => [
                                model,
                                acpConfigOptionsSnapshot(options) ?? [],
                            ])),
                        }),
                },
            };
            this.cache.set(provider, entry);
            if (partial)
                return models;
            const probed = probe.agentInfo?.name === 'OpenCode' && entry.result.modelConfigOptions === undefined
                ? acpModelConfigOption(entry.result.configOptions)?.currentValue
                : undefined;
            this.lastGoodCatalog.set(provider, {
                key,
                ...(probed && entry.result.configOptions
                    ? { modelConfigOptions: { [probed]: entry.result.configOptions } }
                    : {}),
                models,
                configOptions: entry.result.configOptions,
                ...(entry.result.modelConfigOptions === undefined
                    ? {}
                    : { modelConfigOptions: entry.result.modelConfigOptions }),
            });
            return models;
        };
        const warn = (message) => {
            const sink = this.options.onWarn;
            if (sink)
                sink(message);
            else
                process.stderr.write(`dsh-acp: ${message}\n`);
        };
        let preparation;
        try {
            const resolution = this.options.subprocess;
            if (!resolution.ok)
                throw new AcpClientError('spawn-failure', resolution.message, { category: 'config' });
            const argv = [config.command, ...config.args];
            const preparer = this.options.prepareProbe;
            preparation = preparer === undefined ? undefined : await preparer({ provider, config, argv });
            signal.throwIfAborted();
            const runtimeId = config.acpKernel ?? effectiveRuntimeOf(provider.replace(/^acp-/, ''), config);
            // Resolve reasoning choices on the selected model before offering them to the user.
            const modelDiscovery = modelProbeOptions(runtimeId, config);
            const onProcessWarn = this.probeOptions.onProcessWarn ??
                (this.options.onProcessWarn === undefined
                    ? undefined
                    : (message) => this.options.onProcessWarn(provider, message));
            const probe = await AcpClientConnection.probe(preparation === undefined
                ? { nativeKernel: config.nativeKernel, argv, cwd: os.tmpdir(), env: { ...config.env }, subprocess: resolution.seam }
                : {
                    nativeKernel: config.nativeKernel,
                    argv,
                    cwd: preparation.cwd ?? os.tmpdir(),
                    env: {},
                    spawnPlan: preparation.plan,
                    subprocess: resolution.seam,
                }, {
                ...this.probeOptions,
                ...(preparation?.cwd === undefined ? {} : { cwd: preparation.cwd }),
                ...modelDiscovery,
                signal,
                onModelCatalog: (probe) => partial(publish(probe)),
                getPreferredModel: () => queue.first() ?? this.preferred.get(provider),
                onModelRejected: (id) => {
                    queue.rejected.add(id);
                    queue.resolve(id);
                },
                onPreferredModelOptions: (model, options) => {
                    const current = this.cache.get(provider);
                    if (signal.aborted || current?.key !== key || current.result.kind !== 'ok' || current.result.partial)
                        return;
                    const result = current.result;
                    const modelConfigOptions = {
                        ...result.modelConfigOptions,
                        [model]: acpConfigOptionsSnapshot(options) ?? [],
                    };
                    this.cache.set(provider, { ...current, result: { ...result, modelConfigOptions } });
                    this.lastGoodCatalog.set(provider, {
                        key,
                        models: result.models,
                        configOptions: result.configOptions,
                        modelConfigOptions,
                    });
                    queue.resolve(model);
                    partial(result.models);
                },
                ...(onProcessWarn === undefined ? {} : { onProcessWarn }),
            });
            return publish(probe);
        }
        catch (error) {
            signal.throwIfAborted();
            const kind = error instanceof AcpClientError ? error.providerCode ?? error.kind : 'protocol-error';
            const failure = {
                kind,
                phase: error instanceof AcpClientError ? error.probePhase : undefined,
                error: probeError(kind, this.options.locale?.()),
            };
            if (failure.kind === 'auth_required' && this.lastGoodCatalog.get(provider)?.key === key)
                this.lastGoodCatalog.delete(provider);
            this.cache.set(provider, {
                key,
                at: Date.now(),
                result: { kind: 'error', failureKind: failure.kind, error: failure.error, probePhase: failure.phase },
            });
            const catalog = this.lastGoodCatalog.get(provider);
            if (catalog?.key === key) {
                warn(failure.error.message);
                return unverified(catalog.models);
            }
            throw failure.error;
        }
        finally {
            if (preparation !== undefined) {
                try {
                    await preparation.cleanup();
                }
                catch (error) {
                    warn(`Model discovery cleanup incomplete.`);
                }
            }
        }
    }
}
