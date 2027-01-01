import { isAbsolute } from 'node:path';
import { AcpAgentProcess } from '../process/agent-process.js';
import { AcpClientError, AcpDisconnectedError } from '../../protocol/v1/errors.js';
import { NativeRequestError } from './native-driver.js';
import { AcpSteeringRequestError } from '../../protocol/v1/connection.js';
const unavailable = () => new AcpClientError('protocol-error', 'Native operation unavailable');
// Each thread has a dedicated, host-managed writer. There is no agent
// sidecar, handshake, or secondary stream between these callbacks and DSH.
export class NativeConnection {
    kernel;
    spec;
    options;
    sessions = new Map();
    starting = new Set();
    processes = new Set();
    listeners = new Map();
    disconnected = Promise.withResolvers();
    closing;
    lost;
    failed = this.disconnected.promise;
    agentInfo;
    agentCapabilities;
    get supportsSteering() { return this.kernel === 'codex'; }
    protocolVersion = 1;
    bridgeCheckedAuth = true;
    constructor(kernel, spec, options) {
        this.kernel = kernel;
        this.spec = spec;
        this.options = options;
        void this.failed.catch(() => { });
        this.agentInfo = {
            name: 'dsh-agent-bridge-' + kernel,
            version: '1.0.0',
            title: kernel === 'claude' ? 'Claude Code' : 'Codex',
        };
        this.agentCapabilities = {
            loadSession: kernel === 'codex',
            promptCapabilities: { image: true, embeddedContext: true },
            mcpCapabilities: { http: true },
            sessionCapabilities: { resume: {}, close: {}, fork: {} },
        };
    }
    async initialize({ signal } = {}) {
        signal?.throwIfAborted();
        if (!this.isTransportAvailable)
            throw unavailable();
        return {
            agentInfo: this.agentInfo,
            agentCapabilities: this.agentCapabilities,
            protocolVersion: this.protocolVersion,
            authMethods: [],
        };
    }
    get isClosed() {
        return this.closing !== undefined;
    }
    get isTransportAvailable() {
        return !this.isClosed && !this.lost;
    }
    get exited() {
        return this.lost?.exited ?? null;
    }
    get processSettled() {
        return this.lost?.exitPromise ?? Promise.resolve({ code: null, signal: null });
    }
    get isCleanupConfirmed() {
        return [...this.processes].every((process) => process.isCleanupConfirmed);
    }
    async confirmExit() {
        return (await Promise.all([...this.processes].map((process) => process.confirmExit()))).every(Boolean);
    }
    stderrLines() {
        return [];
    }
    async bridgeClaudeSignedOut() {
        return false;
    }
    verifyInput(driver, input) {
        const model = driver.configOptions.find((o) => o.category === 'model');
        if (!input.some((b) => b.type === 'image'))
            return;
        const denied = model?.type === 'select' && model.options.some((o) => 'value' in o && o.value === model.currentValue && o._meta?.['dsh/images'] === false);
        if (denied || input.some((b) => b.type === 'image' && !/^image\/(png|jpeg|gif|webp)$/.test(b.mimeType)))
            throw new AcpClientError('protocol-error', '所选模型或内核不支持此图片。请更换模型或移除图片。');
    }
    async steer(id, input, onDispatch) {
        const session = this.session(id);
        if (!session.steer || !this.listeners.has(id))
            return 'promptRequired';
        this.verifyInput(session, input);
        let sent = false;
        try {
            return await session.steer(input, () => {
                if (onDispatch?.() === false)
                    return false;
                sent = true;
            });
        }
        catch (error) {
            throw new AcpSteeringRequestError(sent, error);
        }
    }
    async setMode() {
        throw unavailable();
    }
    async deleteSession() {
        throw unavailable();
    }
    diagnosticWaitStage(id) {
        return this.listeners.has(id) ? 'agent' : undefined;
    }
    session(id) {
        const session = this.sessions.get(id);
        if (!session || !this.isTransportAvailable)
            throw unavailable();
        return session;
    }
    async run(fn, { signal, timeoutMs }, budget) {
        if (!this.isTransportAvailable)
            throw new AcpDisconnectedError({});
        if (signal?.aborted)
            throw new AcpClientError('aborted', 'Native operation cancelled');
        const pending = Promise.withResolvers();
        const retire = (reason) => {
            pending.reject(new AcpClientError(reason, 'Native operation interrupted'));
            void this.close();
        };
        const abort = () => retire('aborted');
        signal?.addEventListener('abort', abort, { once: true });
        const timeout = timeoutMs ?? budget;
        const timer = timeout === undefined ? undefined : setTimeout(() => retire('timeout'), timeout);
        try {
            return await Promise.race([fn(), pending.promise]);
        }
        catch (error) {
            if (error instanceof AcpClientError)
                throw error;
            if (this.lost)
                throw new AcpDisconnectedError({});
            if (error instanceof NativeRequestError)
                throw new AcpClientError(error.code === -32000 ? 'auth_required' : 'protocol-error', error.message, {
                    cause: error,
                });
            throw unavailable();
        }
        finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }
    async open(action, source, params, options) {
        const { subprocess, spawnPlan } = this.spec;
        const factory = subprocess.nativeDriver;
        const { argv, env } = spawnPlan ?? this.spec;
        const cwd = params.cwd ?? this.spec.cwd;
        const point = params.historyForkPoint;
        if (!factory ||
            !source && action !== 'new' ||
            !argv[0] ||
            !isAbsolute(argv[0]) ||
            !isAbsolute(cwd) ||
            this.spec.wrapArgv ||
            (point && point.kind !== 'cursor') ||
            (source && action !== 'fork' && this.sessions.has(source)))
            throw unavailable();
        return this.run(async () => {
            let child;
            const allowed = (id, signal) => !signal.aborted &&
                this.isTransportAvailable &&
                this.sessions.get(driver.id) === driver &&
                driver.owns(id) &&
                (id === driver.id || this.options.bridgeChildren?.requestRoot(id) === driver.id) &&
                this.options.hostOperationsAllowed?.() !== false;
            const driver = factory(this.kernel, {
                cwd,
                source,
                fork: action === 'fork',
                replay: action === 'load',
                cursor: point?.cursorId,
                servers: params.mcpServers ?? [],
                children: !!this.options.bridgeChildren,
                cursors: !!this.options.enableSessionCursors,
                spawn: (args, environment = env) => {
                    if (child || !this.isTransportAvailable)
                        throw unavailable();
                    child = new AcpAgentProcess({ argv: [...argv, ...args], cwd, env: environment, subprocess }, {
                        ...this.options,
                        redactStderrLine: () => '',
                    });
                    this.processes.add(child);
                    return child;
                },
                captureReceipt: (id) => {
                    const observer = this.options.captureNativeReceipt
                        ? this.options.captureNativeReceipt(id) : this.options.onSessionUpdate;
                    if (observer)
                        return (notice) => {
                            if (!this.isTransportAvailable || this.sessions.get(driver.id) !== driver)
                                return;
                            try {
                                observer(notice);
                            }
                            catch { /* An observer cannot affect a later turn. */ }
                        };
                },
                update: (notice) => {
                    if (!this.isTransportAvailable)
                        return;
                    for (const callback of [this.options.onSessionUpdate, this.listeners.get(driver.id)]) {
                        try {
                            callback?.(notice);
                        }
                        catch {
                            /* Observers are independent. */
                        }
                    }
                },
                permission: async (request, signal) => {
                    const handler = this.options.onPermissionRequest;
                    const answer = handler && allowed(request.sessionId, signal) && (await handler(request, signal));
                    return answer && allowed(request.sessionId, signal) ? answer : { outcome: { outcome: 'cancelled' } };
                },
                ask: async (request, signal) => {
                    const handler = this.options.onElicitationRequest;
                    const id = 'sessionId' in request && typeof request.sessionId === 'string' ? request.sessionId : undefined;
                    const answer = handler && id && allowed(id, signal) && (await handler(request, signal));
                    return answer && id && allowed(id, signal) ? answer : { action: 'decline' };
                },
                disconnect: () => {
                    if (!child || this.lost || this.sessions.get(driver.id) !== driver)
                        return;
                    this.lost = child;
                    this.disconnected.reject(new AcpDisconnectedError({}));
                },
            }, env);
            this.starting.add(driver);
            try {
                await driver.ready();
                if (!this.isTransportAvailable ||
                    !driver.id ||
                    this.sessions.has(driver.id) ||
                    (source && (action === 'fork') === (source === driver.id)))
                    throw unavailable();
                this.sessions.set(driver.id, driver);
                return { sessionId: driver.id, configOptions: driver.configOptions };
            }
            catch (error) {
                await driver.close();
                throw error;
            }
            finally {
                this.starting.delete(driver);
            }
        }, options, 30_000);
    }
    newSession(params = {}, options = {}) {
        return this.open('new', undefined, params, options);
    }
    resumeSession(id, params = {}, options = {}) {
        return this.open('resume', id, params, options);
    }
    async loadSession(id, params = {}, options = {}) {
        if (!this.agentCapabilities.loadSession)
            throw unavailable();
        return this.open('load', id, params, options);
    }
    forkSession(id, params = {}, options = {}) {
        return this.open('fork', id, params, options);
    }
    nativePermissions(id) {
        return this.session(id).nativePermissions();
    }
    applyNativePermissions(id, choice, options = {}) {
        return this.run(() => this.session(id).applyNativePermissions(choice), options, 15_000);
    }
    setConfigOption(id, option, value, options = {}) {
        return this.run(() => this.session(id).configure(option, value), options, 15_000);
    }
    async prompt(id, input, listener, options = {}) {
        options.beforeDispatchSignal?.throwIfAborted();
        await options.recheckAccess?.();
        options.beforeDispatchSignal?.throwIfAborted();
        const driver = this.session(id);
        if (this.listeners.has(id))
            throw unavailable();
        this.verifyInput(driver, input);
        options.beforeDispatch?.();
        return this.run(async () => {
            this.listeners.set(id, listener ?? (() => { }));
            try {
                const response = driver.prompt(input);
                options.onRequestAttempt?.();
                return await response;
            }
            finally {
                this.listeners.delete(id);
            }
        }, options);
    }
    async cancel(id) {
        const owners = [...this.sessions.values()].filter((driver) => driver.owns(id));
        if (owners.length === 1)
            await owners[0].cancel(id);
    }
    async closeSession(id) {
        const driver = this.sessions.get(id);
        this.sessions.delete(id);
        await driver?.close();
        return {};
    }
    close() {
        return (this.closing ??= Promise.resolve().then(async () => {
            const drivers = [...this.sessions.values(), ...this.starting];
            this.sessions.clear();
            await Promise.all(drivers.map((driver) => driver.close()));
            await Promise.all([...this.processes].map((process) => process.close()));
        }));
    }
}
