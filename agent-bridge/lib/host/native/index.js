// src/host/manager-accounts.ts
import { mkdirSync as mkdirSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join2 } from "node:path";

// src/host/manager-store.ts
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z as z2 } from "zod";

// src/shared/manager.ts
import { z } from "zod";
var kernelId = z.enum(["claude", "codex", "opencode", "pi", "agy"]);
var accountKernel = z.enum(["claude", "codex"]);
var provider = z.enum(["isolated", "kimi", "kimi-global", "cc-switch"]);
var route = z.enum(["acp", "native"]);
var profileID = z.string().regex(/^p-[0-9a-f-]{36}$/);
var action = z.enum(["install", "update", "uninstall", "login", "diagnose", "status"]);
var id = z.union([z.literal("default"), z.uuid()]);
var revision = z.union([z.literal("initial"), z.string().regex(/^[0-9a-f]{64}$/)]);
var expectedManagerState = {
  expectedActive: id.optional(),
  expectedRevision: revision.optional()
};
var safeName = (s) => !/(?:^|\s)(?:sk-|gh[pousr]_|AKIA|eyJ[\w-]+\.)/i.test(s);
var profile = {
  label: z.string().trim().min(1).max(32).regex(/^[\p{L}\p{N} ._-]+$/u).refine(safeName),
  keyEnv: z.string().max(64).regex(/^KIMI_(?:[A-Z0-9_]+_)?API_KEY$/).optional(),
  model: z.string().max(64).regex(/^[a-z0-9][a-z0-9_.-]*$/i).refine(safeName).optional()
};
var managerRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), accounts: z.enum(["ensure", "refresh"]).optional() }),
  z.strictObject({
    action: z.union([action, z.literal("cancel")]),
    kernel: kernelId,
    ...expectedManagerState
  }),
  z.strictObject({
    action: z.enum(["disable", "remove"]),
    kernel: kernelId,
    profileId: profileID,
    ...expectedManagerState
  }),
  z.strictObject({ action: z.literal("route"), kernel: accountKernel, route, ...expectedManagerState }),
  z.strictObject({
    action: z.literal("add"),
    kernel: accountKernel,
    provider,
    ...profile,
    ...expectedManagerState
  }),
  z.strictObject({
    action: z.literal("rename"),
    kernel: accountKernel,
    id: z.uuid(),
    label: profile.label,
    ...expectedManagerState
  }),
  z.strictObject({
    action: z.literal("deleteAccount"),
    kernel: accountKernel,
    id: z.uuid(),
    ...expectedManagerState
  }),
  z.strictObject({ action: z.literal("select"), kernel: accountKernel, id, ...expectedManagerState })
]);
var account = z.strictObject({ id, provider: z.union([z.literal("default"), provider]), ...profile });
var row = z.strictObject({
  profileId: profileID.optional(),
  profiles: z.array(z.strictObject({ id: profileID, account: id, route, disabled: z.boolean() })).optional(),
  kernel: kernelId,
  installation: z.enum(["managed", "external", "missing"]),
  version: z.string().max(48).optional(),
  route,
  auth: z.enum(["unknown", "signed-in", "signed-out", "configured"]),
  network: z.enum(["unknown", "ok", "failed"]),
  detail: z.string().max(300).optional(),
  busy: action.optional(),
  checkingAccount: z.boolean().optional(),
  accounts: z.array(account).max(32),
  active: id,
  revision
});
var managerView = z.strictObject({
  discovering: z.boolean().optional(),
  rows: z.array(row).max(5),
  error: z.string().max(300).optional()
});

// src/host/manager-store.ts
var ManagerError = class extends Error {
};
var invalid = "\u7BA1\u7406\u76EE\u5F55\u6216\u5B89\u88C5\u51ED\u636E\u5F02\u5E38\uFF0C\u5DF2\u505C\u6B62\u64CD\u4F5C\u5E76\u4FDD\u7559\u539F\u6587\u4EF6\u3002";
function managerRoot() {
  const local = process.platform === "win32" && process.env.LOCALAPPDATA;
  return join(local && isAbsolute(local) ? local : join(homedir(), ".local", "share"), "dsh-agent-bridge");
}
var stateSchema = z2.strictObject({
  revision: z2.uuid().optional(),
  installed: z2.strictObject({ id: z2.uuid(), version: z2.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,10}$/) }).optional()
});
function directory(path, create = false) {
  if (!isAbsolute(path)) throw new ManagerError(invalid);
  if (create) mkdirSync(path, { recursive: true, mode: 448 });
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory() || process.getuid && (entry.uid !== process.getuid() || entry.mode & 18))
    throw new ManagerError(invalid);
  return true;
}
function ownedFile(file, limit, privateOnly = false) {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return;
  if (!entry.isFile() || entry.size > limit || entry.nlink !== 1 || process.getuid && (entry.uid !== process.getuid() || entry.mode & (privateOnly ? 63 : 18)))
    throw new ManagerError(invalid);
  return readFileSync(file, "utf8");
}
function stateFor(root, kernel) {
  const raw = directory(root) && ownedFile(join(root, kernel + ".json"), 64 * 1024);
  if (raw === false || raw === void 0) return {};
  return stateSchema.parse(JSON.parse(raw));
}

// src/host/manager-accounts.ts
function kimiBase(account2) {
  if (account2.provider === "kimi") return "https://api.kimi.com/coding/";
  if (account2.provider === "kimi-global") return "https://api.kimi.ai/coding/";
}
function home(root, kernel, id3, create = false) {
  const parent = join2(root, "accounts");
  const path = join2(parent, kernel + "-" + id3);
  if (!directory(root, create) || !directory(parent, create)) throw new ManagerError("\u8D26\u6237\u76EE\u5F55\u4E0D\u53EF\u7528\u3002");
  if (create) mkdirSync2(path, { mode: 448 });
  if (!directory(path)) throw new ManagerError("\u672A\u627E\u5230\u539F\u8D26\u6237\u76EE\u5F55\uFF0C\u8BF7\u68C0\u67E5\u914D\u7F6E\u3002");
  return path;
}
function resolveAccount(state, id3) {
  const account2 = state.accounts.find((a) => a.id === id3);
  if (!account2) throw new ManagerError("\u539F\u8D26\u6237\u4E0D\u53EF\u7528\uFF0C\u5DF2\u505C\u6B62\u5207\u6362\u4EE5\u4FDD\u62A4\u4F1A\u8BDD\u3002");
  return account2;
}
function accountRuntime(kernel, root, state, id3 = state.active) {
  const account2 = resolveAccount(state, id3);
  const env = {};
  if (account2.provider !== "default" && account2.provider !== "cc-switch") {
    const path = home(root, kernel, account2.id);
    if (kernel === "codex") env.CODEX_HOME = path;
    else if (kernel === "claude") {
      env.CLAUDE_CONFIG_DIR = path;
      const base = kimiBase(account2);
      if (base) {
        env.ANTHROPIC_BASE_URL = base;
        env.ANTHROPIC_MODEL = account2.model;
        for (const tier of ["FABLE", "OPUS", "SONNET", "HAIKU"])
          env["ANTHROPIC_DEFAULT_" + tier + "_MODEL"] = account2.model;
      }
    }
  }
  return { active: id3, route: state.route, env, provider: account2.provider, keyEnv: account2.keyEnv };
}
var providerEnvironment = /^(ANTHROPIC_|CLAUDE_CODE_(?:OAUTH|USE_|ACCESS_TOKEN|API_KEY)|OPENAI_|CODEX_(?:API_KEY|ACCESS_TOKEN|AUTH|BASE_URL)|KIMI_(?:[A-Z0-9_]+_)?API_KEY$)/i;
function applyKernelEnvironment(kernel, runtime, env = process.env) {
  if (runtime.provider === "default") return;
  const keyName = runtime.keyEnv;
  const token = keyName && env[keyName];
  for (const key of Object.keys(env)) if (providerEnvironment.test(key)) delete env[key];
  Object.assign(env, runtime.env);
  if (runtime.provider === "kimi" || runtime.provider === "kimi-global") {
    const path = runtime.env.CLAUDE_CONFIG_DIR ?? runtime.env.CODEX_HOME;
    const key = token?.trim() || path && ownedFile(join2(path, "kimi.key"), 4096, true)?.trim();
    if (!key || /\s/.test(key))
      throw new ManagerError("\u672A\u627E\u5230\u6709\u6548\u7684 Kimi \u5BC6\u94A5\uFF0C\u8BF7\u68C0\u67E5\u73AF\u5883\u53D8\u91CF\u6216\u8D26\u6237\u76EE\u5F55\u4E2D\u7684 kimi.key\u3002");
    env[kernel === "codex" ? "KIMI_API_KEY" : "ANTHROPIC_API_KEY"] = key;
  }
}

// src/host/kernel-config.ts
import { z as z4 } from "zod";

// src/shared/schema.ts
import { z as z3 } from "zod";
var engines = ["dsh", "claude", "codex", "opencode", "pi", "agy"];
var engineKinds = z3.enum([...engines, "external"]);
var id2 = z3.string().trim().min(1).max(256);
var session = z3.object({
  id: id2,
  wid: z3.string(),
  title: z3.string(),
  provider: z3.string(),
  model: z3.string(),
  running: z3.boolean(),
  blank: z3.boolean().optional(),
  engine: engineKinds.optional(),
  unavailable: z3.string().optional(),
  archived: z3.boolean(),
  pending: z3.number(),
  child: z3.boolean()
});
var workspace = z3.object({ id: id2, title: z3.string(), path: z3.string() });
var catalog = z3.object({
  sessions: z3.array(session),
  workspaces: z3.array(workspace),
  providers: z3.array(
    z3.object({ id: id2, name: z3.string(), engine: engineKinds.optional(), unavailable: z3.string().optional() })
  )
});
var result = z3.object({
  ok: z3.boolean(),
  note: z3.string()
});
var snapshot = catalog.extend({
  pluginVersion: z3.string().optional()
});

// src/host/kernel-config.ts
function initialChoice(kernel) {
  return {
    kernel,
    route: "acp",
    active: "default",
    accounts: [{ id: "default", label: "\u672C\u673A\u9ED8\u8BA4", provider: "default" }]
  };
}
var selection = z4.strictObject({
  active: z4.union([z4.literal("default"), z4.uuid()]),
  accounts: z4.array(account).min(1).max(32),
  route: z4.enum(["native", "acp"]),
  revision: z4.uuid().optional(),
  excluded: z4.array(
    z4.strictObject({
      account: z4.union([z4.literal("default"), z4.uuid()]),
      route: z4.enum(["native", "acp"])
    })
  ).max(64).optional()
});

// src/host/manager-install.ts
import {
  accessSync,
  constants,
  createWriteStream,
  lstatSync as lstatSync2,
  mkdirSync as mkdirSync3,
  realpathSync,
  writeFileSync as writeFileSync3
} from "node:fs";
import { isAbsolute as isAbsolute2, join as join3, relative } from "node:path";

// src/host/manager-process.ts
import { createRequire } from "node:module";
var spawn = createRequire(import.meta.url)("cross-spawn");

// src/host/manager-install.ts
var windows = process.platform === "win32";
var linuxMusl;
function muslLinux() {
  if (process.platform !== "linux") return false;
  return linuxMusl ??= !process.report.getReport().header.glibcVersionRuntime;
}
var unsupported = "\u6B64\u5185\u6838\u6682\u4E0D\u652F\u6301\u5F53\u524D\u7CFB\u7EDF\u6216 CPU \u67B6\u6784\u3002";
var invalid2 = "\u65E0\u6CD5\u9A8C\u8BC1\u6258\u7BA1\u5B89\u88C5\u76EE\u5F55\uFF0C\u5DF2\u4FDD\u7559\u539F\u6587\u4EF6\u3002";
var marker = ".dsh-agent-bridge";
var binary = (name) => windows ? name + ".exe" : name;
function platformPackage(kernel) {
  const os = process.platform;
  const arch = process.arch;
  if (!["linux", "darwin", "win32"].includes(os) || !["arm64", "x64"].includes(arch))
    throw new ManagerError(unsupported);
  if (kernel === "agy") {
    if (muslLinux()) throw new ManagerError("Antigravity CLI \u9700\u8981 glibc \u7248\u672C\u7684 Linux\u3002");
    return { entry: binary("agy") };
  }
  const musl = muslLinux() ? "-musl" : "";
  if (kernel === "claude") {
    const pkg = "@anthropic-ai/claude-code-" + os + "-" + arch + musl;
    return { pkg, entry: join3("node_modules", pkg, binary("claude")) };
  }
  if (kernel === "opencode") {
    const pkg = "opencode-" + (windows ? "windows" : os) + "-" + arch + (arch === "x64" ? "-baseline" : "") + musl;
    return { pkg, entry: join3("node_modules", pkg, "bin", binary("opencode")) };
  }
  if (kernel === "pi")
    return {
      pkg: "@earendil-works/pi-coding-agent",
      entry: join3("node_modules", ".bin", windows ? "pi.cmd" : "pi")
    };
  const target = (arch === "arm64" ? "aarch64" : "x86_64") + "-" + (windows ? "pc-windows-msvc" : os === "darwin" ? "apple-darwin" : "unknown-linux-musl");
  return {
    pkg: "@openai/codex",
    entry: join3(
      "node_modules",
      "@openai",
      "codex-" + os + "-" + arch,
      "vendor",
      target,
      "bin",
      binary("codex")
    )
  };
}
function versionDir(root, kernel, id3, create = false) {
  const dir = join3(root, "cli", kernel);
  for (const path of [root, join3(root, "cli"), dir])
    if (!directory(path, create)) throw new ManagerError(invalid2);
  const version = join3(dir, id3);
  if (create) mkdirSync3(version, { mode: 448 });
  if (!directory(version)) throw new ManagerError(invalid2);
  return version;
}
function verifyEntry(kernel, path) {
  const file = join3(path, platformPackage(kernel).entry);
  const rel = relative(realpathSync(path), realpathSync(file));
  if (!rel || rel.startsWith("..") || isAbsolute2(rel) || !lstatSync2(realpathSync(file)).isFile())
    throw new ManagerError(invalid2);
  accessSync(file, constants.X_OK);
  return file;
}
function ownedDir(root, kernel, id3) {
  const dir = versionDir(root, kernel, id3);
  if (ownedFile(join3(dir, marker), 128) !== kernel + "/" + id3) throw new ManagerError(invalid2);
  return dir;
}
function managedCli(root, kernel, state) {
  return state.installed && verifyEntry(kernel, ownedDir(root, kernel, state.installed.id));
}

// src/host/manager.ts
function kernelRuntime(kernel, root = managerRoot(), accountId, selection2 = initialChoice(kernel)) {
  kernelId.parse(kernel);
  const state = stateFor(root, kernel);
  return {
    ...accountRuntime(kernel, root, selection2, accountId),
    executable: managedCli(root, kernel, state)
  };
}

// src/host/native/claude.ts
import { randomUUID as randomUUID3 } from "node:crypto";

// src/host/native/session.ts
import { randomUUID as randomUUID2 } from "node:crypto";

// src/host/native/transport.ts
import { randomUUID } from "node:crypto";
import { NativeRequestError as RequestError } from "#bridge-acp";
var isPacket = (input) => !!input && typeof input === "object" && !Array.isArray(input);
var items = (input) => Array.isArray(input) ? input.filter(isPacket) : [];
var strings = (input) => Array.isArray(input) ? input.filter((s) => typeof s === "string") : [];
var identifier = (s) => typeof s === "string" && s.length > 0 && s.length <= 512 && !/[\x00-\x1f\x7f]/.test(s);
var uuid = (s) => typeof s === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
var invalid3 = () => new RequestError(-32602, "Invalid or unavailable native session, option or input");
var failed = () => new RequestError(-32603, "Native operation failed. Inspect the original session before retrying.");
function rejection(error, restoring) {
  if (!isPacket(error)) return failed();
  let reason = error.data?.reason;
  if (restoring) {
    if (error.code === -32600 && error.message === "thread " + restoring + " already has an active writer")
      reason = "thread_active_writer";
    if (error.data?.type === "modelProviderNotConfigured") reason = "model_provider_not_configured";
    if (error.data?.type === "modelProviderMismatch") reason = "model_provider_mismatch";
    if (error.data?.type === "modelProviderPolicyConflict") reason = "model_provider_policy_conflict";
  }
  if ([
    "thread_active_writer",
    "model_provider_mismatch",
    "model_provider_not_configured",
    "model_provider_policy_conflict"
  ].includes(reason))
    return new RequestError(-32600, "Native thread unavailable", { reason });
  if (error.code === -32e3) return new RequestError(-32e3, "Native authentication required");
  return failed();
}
var maximum = 32 * 1024 * 1024;
var NativeProcess = class {
  constructor(process2, event, onFailure) {
    this.process = process2;
    this.event = event;
    this.onFailure = onFailure;
    const child = this.process;
    void child.exitPromise.then(() => this.close());
    child.stdin.once("error", () => this.close());
    child.stdout.once("end", () => this.close());
    child.stdout.once("error", () => this.close());
    let buffer = "";
    child.stdout.setEncoding("utf8").on("data", (data) => {
      if (this.stopped) return;
      buffer += data;
      try {
        for (let end; (end = buffer.indexOf("\n")) >= 0; ) {
          if (end > maximum) throw failed();
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line) continue;
          const packet = JSON.parse(line);
          if (!isPacket(packet)) throw failed();
          this.receive(packet);
          if (this.stopped) return;
        }
        if (buffer.length > maximum) throw failed();
      } catch {
        this.close();
      }
    });
  }
  process;
  event;
  onFailure;
  pending = /* @__PURE__ */ new Map();
  stopped = false;
  send(packet) {
    if (this.stopped) throw failed();
    this.process.stdin.write(JSON.stringify(packet) + "\n");
  }
  rpc(method, params = {}) {
    const id3 = randomUUID();
    return this.request(id3, { method, params, id: id3 });
  }
  control(subtype, params = {}) {
    const id3 = randomUUID();
    return this.request(id3, { type: "control_request", request_id: id3, request: { subtype, ...params } });
  }
  request(id3, packet) {
    if (this.pending.size >= 128) throw failed();
    this.send(packet);
    const result2 = Promise.withResolvers();
    const timer = setTimeout(() => {
      if (!packet.method?.endsWith("/list") && packet.method !== "config/read") return void this.close();
      this.pending.delete(id3);
      result2.reject(failed());
    }, 24e3);
    this.pending.set(id3, {
      ...result2,
      timer,
      restoring: packet.method === "thread/resume" ? packet.params.threadId : void 0
    });
    return result2.promise;
  }
  receive(packet) {
    const control = packet.type === "control_response";
    if (!control && (packet.method || packet.id === void 0)) return this.event(packet);
    const id3 = control ? packet.response?.request_id : packet.id;
    const pending = this.pending.get(id3);
    if (!pending) return;
    this.pending.delete(id3);
    clearTimeout(pending.timer);
    if (control ? packet.response.subtype !== "success" : !!packet.error)
      pending.reject(rejection(packet.error, pending.restoring));
    else pending.resolve((control ? packet.response.response : packet.result) ?? {});
  }
  close() {
    if (!this.stopped) {
      this.stopped = true;
      this.onFailure();
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(failed());
      }
      this.pending.clear();
    }
    return this.process.close();
  }
};

// src/host/native/session.ts
function content(block) {
  if (block.type === "text") return block.text;
  if (block.type === "resource_link") return block.uri;
  if (block.type === "resource" && "text" in block.resource) return block.resource.text;
  if (block.type === "image" && /^image\/(png|jpeg|gif|webp)$/.test(block.mimeType)) return block;
  throw invalid3();
}
function toolOutput(content2, result2) {
  const token = result2?._meta?.["dsh/call"];
  return identifier(token) ? { content: content2, _meta: { "dsh/call": token } } : content2;
}
function httpServers(servers) {
  return servers.map((server) => {
    if (!("type" in server) || server.type !== "http" || !identifier(server.name) || !/^http:\/\/127\.0\.0\.1:\d+\//.test(server.url) || server.headers.length)
      throw invalid3();
    return { name: server.name, url: server.url };
  });
}
var NativeSession = class {
  constructor(launch) {
    this.launch = launch;
  }
  launch;
  id = "";
  pipe;
  turn;
  busy = false;
  closed = false;
  models = [];
  model = "";
  effort;
  childIds = /* @__PURE__ */ new Set();
  async selectModel(model) {
    return model.defaultEffort;
  }
  // Codex sends effort with turn/start. Stateful drivers must confirm the
  // change before we publish the new value in the model directory.
  async selectEffort(_value) {
  }
  get configOptions() {
    const options = [
      {
        type: "select",
        category: "model",
        id: "model",
        name: "Model",
        currentValue: this.model,
        options: this.models.map(({ name, value }) => ({ name, value }))
      }
    ];
    const efforts = this.models.find((m) => m.value === this.model)?.efforts;
    if (efforts?.length && this.effort && efforts.includes(this.effort))
      options.push({
        type: "select",
        category: "thought_level",
        id: "reasoning_effort",
        name: "Reasoning effort",
        currentValue: this.effort,
        options: efforts.map((value) => ({ name: value, value }))
      });
    return options;
  }
  async configure(id3, value) {
    if (this.busy || this.turn || this.closed || !identifier(value)) throw invalid3();
    this.busy = true;
    try {
      if (id3 === "model") {
        const model = this.models.find((m) => m.value === value);
        if (!model) throw invalid3();
        if (value !== this.model) {
          this.effort = await this.selectModel(model);
          this.model = value;
        }
      } else if (id3 === "reasoning_effort" && this.models.find((m) => m.value === this.model)?.efforts?.includes(value)) {
        await this.selectEffort(value);
        this.effort = value;
      } else throw invalid3();
      return { configOptions: this.configOptions };
    } finally {
      this.busy = false;
    }
  }
  update(update, sessionId = this.id) {
    if (this.closed || !sessionId) return;
    this.launch.update({ sessionId, update });
  }
  commands(commands) {
    this.update({ sessionUpdate: "available_commands_update", availableCommands: commands.slice(0, 512) });
  }
  resources(data) {
    this.update({ sessionUpdate: "session_info_update", _meta: { "dsh/resources": data } });
  }
  text(text, messageId, sessionId = this.id, user = false) {
    if (text && typeof text === "string")
      this.update(
        {
          sessionUpdate: user ? "user_message_chunk" : "agent_message_chunk",
          content: { type: "text", text },
          messageId
        },
        sessionId
      );
  }
  cursor(cursorId, messageId) {
    if (this.launch.cursors)
      this.update({
        sessionUpdate: "cursor_update",
        cursorId,
        anchor: { type: "agent_message", position: "after", messageId },
        capabilities: { fork: {} }
      });
  }
  usage(used, size) {
    if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(size) && size > 0)
      this.update({ sessionUpdate: "usage_update", used, size });
  }
  compact(status) {
    if (!this.turn || status === "in_progress" && this.turn.compact) return;
    const compactionId = this.turn.compact ?? randomUUID2();
    this.turn.compact = status === "in_progress" ? compactionId : void 0;
    this.update({ sessionUpdate: "compaction_update", compactionId, status });
  }
  child(id3, name, task, state, cancel = false, owner = this.id) {
    if (!this.launch.children || !identifier(id3) || id3 === owner || id3 === this.id || owner !== this.id && !this.childIds.has(owner))
      return;
    if (!this.childIds.has(id3) && this.childIds.size >= 64) return;
    this.childIds.add(id3);
    this.update(
      {
        sessionUpdate: "subagent_update",
        sessionId: id3,
        title: name,
        description: task,
        capabilities: cancel ? { cancel: {} } : null,
        state: state === "running" ? { state } : { state: "idle", stopReason: state }
      },
      owner
    );
  }
  owns(id3) {
    return this.id === id3 || this.childIds.has(id3);
  }
  async allow(toolCall, sessionId, cancel) {
    const turn = this.turn;
    if (!turn || !this.owns(sessionId) || turn.controller.signal.aborted) return false;
    try {
      const result2 = await this.launch.permission(
        {
          sessionId,
          toolCall,
          options: [
            { optionId: "yes", kind: "allow_once", name: "Allow once" },
            { optionId: "no", kind: "reject_once", name: "Deny" }
          ]
        },
        cancel ? AbortSignal.any([turn.controller.signal, cancel]) : turn.controller.signal
      );
      return this.turn === turn && !cancel?.aborted && !turn.controller.signal.aborted && result2.outcome.outcome === "selected" && result2.outcome.optionId === "yes";
    } catch {
      return false;
    }
  }
  async ask(sessionId, toolCallId, message2, schema, cancel) {
    const turn = this.turn;
    if (!turn || !this.owns(sessionId) || turn.controller.signal.aborted) return;
    try {
      const result2 = await this.launch.ask(
        {
          mode: "form",
          sessionId,
          toolCallId,
          message: message2,
          requestedSchema: schema
        },
        cancel ? AbortSignal.any([turn.controller.signal, cancel]) : turn.controller.signal
      );
      if (this.turn === turn && !cancel?.aborted && !turn.controller.signal.aborted && result2.action === "accept")
        return result2.content;
    } catch {
    }
  }
  prompt(blocks) {
    if (this.busy || this.turn || this.closed || !blocks.length) throw invalid3();
    const turn = this.turn = {
      ...Promise.withResolvers(),
      controller: new AbortController()
    };
    void this.start(blocks).catch(() => {
      if (this.turn === turn) this.close();
    });
    return turn.promise;
  }
  finish(response) {
    const turn = this.turn;
    if (!turn) return;
    if (turn.compact) this.compact(response.stopReason === "cancelled" ? "cancelled" : "failed");
    turn.controller.abort();
    this.turn = void 0;
    turn.resolve(response);
  }
  fail() {
    if (!this.closed) this.launch.disconnect();
    this.closed = true;
    this.turn?.controller.abort();
    this.turn?.reject(failed());
    this.turn = void 0;
  }
  close() {
    this.fail();
    return this.pipe?.close();
  }
};

// src/host/native/claude.ts
var kinds = /* @__PURE__ */ new Map([
  ["Read", "read"],
  ["Write", "edit"],
  ["Edit", "edit"],
  ["MultiEdit", "edit"],
  ["Bash", "execute"],
  ["PowerShell", "execute"],
  ["Glob", "search"],
  ["Grep", "search"],
  ["WebSearch", "search"],
  ["WebFetch", "fetch"],
  ["ExitPlanMode", "switch_mode"]
]);
function tool(id3, name, input) {
  return {
    toolCallId: id3,
    title: name,
    name,
    kind: kinds.get(name) ?? "other",
    rawInput: input,
    _meta: { claudeCode: { toolName: name } },
    ...typeof input.file_path === "string" && { locations: [{ path: input.file_path }] }
  };
}
var ClaudeSession = class extends NativeSession {
  requests = /* @__PURE__ */ new Map();
  denied = /* @__PURE__ */ new Set();
  toolOwners = /* @__PURE__ */ new Map();
  children = /* @__PURE__ */ new Map();
  streams = /* @__PURE__ */ new Map();
  lastMessage;
  visible = false;
  used;
  async ready() {
    const { source, fork, cursor, servers } = this.launch;
    if (source && !uuid(source) || cursor && !uuid(cursor)) throw invalid3();
    this.id = !fork && source ? source : randomUUID3();
    const args = [
      "--print",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-prompt-tool",
      "stdio"
    ];
    if (source) args.push("--resume", source);
    if (fork) args.push("--fork-session");
    if (cursor) args.push("--resume-session-at", cursor);
    if (!source || fork) args.push("--session-id", this.id);
    this.pipe = new NativeProcess(
      this.launch.spawn(args),
      (p) => this.event(p),
      () => this.fail()
    );
    const init = await this.pipe.control("initialize");
    if (init.work_in_flight === true || init.work_in_flight?.busy) throw failed();
    this.models = items(init.models).filter((m) => identifier(m.value)).map((m) => ({
      value: m.value,
      name: identifier(m.displayName) ? m.displayName : m.value,
      efforts: m.supportsEffort === true ? [...new Set(strings(m.supportedEffortLevels).filter(identifier))] : []
    }));
    if (!this.models.length) this.models.push({ value: "default", name: "Claude Code" });
    const model = this.models.find((m) => m.value === "default") ?? this.models[0];
    this.model = model.value;
    this.effort = await this.currentEffort(model);
    if (servers.length) {
      const entries = httpServers(servers).map(({ name, url }) => [name, { type: "http", url }]);
      const result2 = await this.pipe.control("mcp_set_servers", { servers: Object.fromEntries(entries) });
      if (Object.keys(result2.errors ?? {}).length) throw failed();
    }
    this.commands(
      items(init.commands).filter((c) => identifier(c.name)).map((c) => ({
        name: c.name,
        description: typeof c.description === "string" ? c.description : c.name,
        ...identifier(c.argumentHint) && { input: { hint: c.argumentHint } }
      }))
    );
    this.resources({ agents: items(init.agents).map((a) => a.name) });
  }
  async currentEffort(model) {
    if (!model.efforts?.length) return;
    const settings = await this.pipe.control("get_settings").catch(() => void 0);
    const value = settings?.applied?.effort;
    return model.efforts.includes(value) ? value : void 0;
  }
  async selectModel(model) {
    await this.pipe.control("set_model", { model: model.value });
    return this.currentEffort(model);
  }
  async selectEffort(value) {
    const before = await this.pipe.control("get_settings");
    if (!identifier(before.applied?.effort)) throw invalid3();
    const keepWorkflow = before.applied.ultracodeRequested === true;
    await this.pipe.control("apply_flag_settings", {
      settings: { effortLevel: value, ...keepWorkflow && { ultracode: true } }
    });
    const after = await this.pipe.control("get_settings");
    if (after.applied?.effort !== value || keepWorkflow && !after.applied.ultracodeRequested) throw failed();
  }
  async start(blocks) {
    this.streams.clear();
    this.toolOwners.clear();
    this.denied.clear();
    this.lastMessage = void 0;
    this.visible = false;
    this.used = void 0;
    const parts = blocks.map(content).map(
      (block) => typeof block === "string" ? { type: "text", text: block } : { type: "image", source: { type: "base64", media_type: block.mimeType, data: block.data } }
    );
    this.pipe.send({
      type: "user",
      session_id: this.id,
      parent_tool_use_id: null,
      message: { role: "user", content: parts }
    });
  }
  async cancel(id3) {
    if (id3 !== this.id) {
      const child = [...this.children.values()].find((c) => c.id === id3);
      if (child?.native) await this.pipe.control("stop_task", { task_id: child.native });
      return;
    }
    if (this.turn && !this.turn.controller.signal.aborted) {
      this.turn.controller.abort();
      await this.pipe.control("interrupt");
    }
  }
  async permission(request, cancel) {
    const denied = { behavior: "deny", message: "Permission was not granted." };
    if (request.subtype === "elicitation") {
      const result2 = request.mode !== "url" && isPacket(request.requested_schema) ? await this.ask(this.id, void 0, request.message, request.requested_schema, cancel) : void 0;
      return result2 ? { action: "accept", content: result2 } : { action: "decline" };
    }
    if (request.subtype !== "can_use_tool" || !identifier(request.tool_use_id) || !identifier(request.tool_name) || !isPacket(request.input))
      return denied;
    const { tool_use_id: id3, tool_name: name, input } = request;
    const child = request.agent_id && [...this.children.values()].find((c) => c.native === request.agent_id);
    const seen = this.toolOwners.get(id3);
    if (request.agent_id && !child && (!seen || seen === this.id)) return denied;
    const owner = seen ?? child?.id ?? this.id;
    if (!owner || child && child.id !== owner || owner !== this.id && ![...this.children.values()].some((c) => c.id === owner))
      return denied;
    if (name === "AskUserQuestion") {
      const questions = items(input.questions);
      if (!questions.length || questions.length > 16) return denied;
      const properties = Object.fromEntries(
        questions.map((q, i) => [
          "q" + i,
          {
            type: "string",
            title: q.question,
            description: items(q.options).map((o) => o.label).join(" / ")
          }
        ])
      );
      const result2 = await this.ask(
        owner,
        id3,
        "Claude Code",
        {
          type: "object",
          properties,
          required: Object.keys(properties)
        },
        cancel
      );
      if (!result2 || questions.some((_, i) => !result2["q" + i])) return denied;
      const answers = Object.fromEntries(questions.map((q, i) => [q.question, result2["q" + i]]));
      return { behavior: "allow", updatedInput: { ...input, answers } };
    }
    return await this.allow(tool(id3, name, input), owner, cancel) ? { behavior: "allow", updatedInput: input } : denied;
  }
  control(m) {
    if (!identifier(m.request_id) || !isPacket(m.request) || this.requests.has(m.request_id)) throw failed();
    const request = new AbortController();
    this.requests.set(m.request_id, request);
    void this.permission(m.request, request.signal).then((response) => {
      if (this.requests.get(m.request_id) !== request) return;
      this.requests.delete(m.request_id);
      if ("behavior" in response && response.behavior === "deny" && identifier(m.request.tool_use_id))
        this.denied.add(m.request.tool_use_id);
      this.pipe.send({
        type: "control_response",
        response: { subtype: "success", request_id: m.request_id, response }
      });
    }).catch(() => this.close());
  }
  childResult(key, row2, status, text) {
    if (!row2.output && text) this.text(text, key, row2.id);
    this.child(
      row2.id,
      row2.title,
      row2.task,
      status === "completed" ? "end_turn" : ["cancelled", "stopped"].includes(status) ? "cancelled" : "error",
      false,
      row2.owner
    );
    this.children.delete(key);
  }
  system(m) {
    switch (m.subtype) {
      case "init":
        this.resources({
          agents: strings(m.agents),
          skills: strings(m.skills),
          mcp: items(m.mcp_servers).map(({ name, status }) => ({ name, status }))
        });
        break;
      case "hook_started":
        this.resources({ hookEvent: m.hook_event });
        break;
      case "status":
        if (m.status === "compacting") this.compact("in_progress");
        break;
      case "compact_boundary":
        this.compact("completed");
        break;
      case "task_started": {
        const child = this.children.get(m.tool_use_id);
        if (child && identifier(m.task_id)) {
          child.native = m.task_id;
          this.child(child.id, child.title, child.task, "running", true, child.owner);
        }
        break;
      }
      case "task_notification":
        for (const [key, child] of this.children)
          if (child.native && child.native === m.task_id) this.childResult(key, child, m.status, m.summary);
    }
  }
  output(owner, text, id3) {
    if (typeof text !== "string" || !text) return;
    if (owner === this.id) this.visible = true;
    else for (const row2 of this.children.values()) if (row2.id === owner) row2.output = true;
    this.text(text, id3, owner);
  }
  assistant(m, owner) {
    const message2 = m.message;
    if (!isPacket(message2) || m.error) return;
    const stream = this.streams.get(owner);
    const id3 = identifier(message2.id) ? message2.id : stream?.id ?? randomUUID3();
    if (owner === this.id && isPacket(message2.usage)) {
      const u = message2.usage;
      this.used = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0);
    }
    for (const block of items(message2.content)) {
      if (block.type === "text") {
        if (!stream?.streamed || stream.id !== id3) this.output(owner, block.text, id3);
        if (owner === this.id && uuid(m.uuid)) this.lastMessage = { id: id3, uuid: m.uuid };
      }
      if (block.type !== "tool_use" || !identifier(block.id) || !identifier(block.name)) continue;
      const previous = this.toolOwners.get(block.id);
      this.toolOwners.set(block.id, previous === void 0 || previous === owner ? owner : "");
      const input = isPacket(block.input) ? block.input : {};
      this.update(
        { sessionUpdate: "tool_call", ...tool(block.id, block.name, input), status: "in_progress" },
        owner
      );
      if ((block.name === "Agent" || block.name === "Task") && this.children.size < 64 && this.launch.children && !this.children.has(block.id)) {
        const row2 = {
          id: "agent:" + block.id,
          owner,
          title: identifier(input.description) ? input.description : "Agent",
          task: typeof input.prompt === "string" ? input.prompt : ""
        };
        this.child(row2.id, row2.title, row2.task, "running", false, owner);
        this.children.set(block.id, row2);
      }
    }
  }
  results(m, owner) {
    const receipts = items(m.message?.content).filter((block) => block.type === "tool_result");
    for (const block of receipts) {
      if (!identifier(block.tool_use_id)) continue;
      const key = block.tool_use_id;
      const rejected = this.denied.delete(key) && block.is_error && this.toolOwners.get(key) === owner;
      this.update(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: key,
          status: block.is_error ? "failed" : "completed",
          ...rejected && { _meta: { "dsh/outcome": "rejected" } },
          rawOutput: toolOutput(block.content, receipts.length === 1 ? m.tool_use_result : void 0)
        },
        owner
      );
      const row2 = this.children.get(key);
      if (!row2 || row2.owner !== owner) continue;
      const status = m.tool_use_result?.status;
      if (status === "async_launched" || status === "remote_launched") continue;
      const output = typeof block.content === "string" ? block.content : items(block.content).filter((b) => b.type === "text").map((b) => b.text).join("\n");
      this.childResult(key, row2, block.is_error ? "failed" : status ?? "completed", output);
    }
  }
  event(m) {
    if (m.type === "control_request") return this.control(m);
    if (m.type === "control_cancel_request") {
      this.requests.get(m.request_id)?.abort();
      this.requests.delete(m.request_id);
      return;
    }
    if (m.session_id && m.session_id !== this.id) throw failed();
    if (m.type === "system") return this.system(m);
    if (m.isReplay || m.is_replay) return;
    const owner = m.parent_tool_use_id ? this.children.get(m.parent_tool_use_id)?.id : this.id;
    if (!owner) return;
    if (m.type === "result" && !this.turn) throw failed();
    if (!this.turn && owner === this.id) return;
    if (m.type === "stream_event") {
      const event = m.event;
      if (event?.type === "message_start" && identifier(event.message?.id))
        this.streams.set(owner, { id: event.message.id, streamed: false });
      const stream = this.streams.get(owner);
      if (stream && event?.type === "content_block_delta" && event.delta?.type === "text_delta") {
        stream.streamed = true;
        this.output(owner, event.delta.text, stream.id);
      }
    } else if (m.type === "assistant") this.assistant(m, owner);
    else if (m.type === "user") this.results(m, owner);
    else if (m.type === "result" && owner === this.id) {
      if (this.turn?.controller.signal.aborted) return this.finish({ stopReason: "cancelled" });
      if (m.subtype === "error_max_turns") return this.finish({ stopReason: "max_turn_requests" });
      if (m.is_error || m.subtype !== "success") throw failed();
      if (!this.visible && typeof m.result === "string") this.text(m.result, randomUUID3());
      if (this.lastMessage) this.cursor(this.lastMessage.uuid, this.lastMessage.id);
      const modelUsage = Object.values(m.modelUsage ?? {});
      if (this.used !== void 0 && modelUsage.length === 1 && isPacket(modelUsage[0]))
        this.usage(this.used, modelUsage[0].contextWindow);
      this.finish({ stopReason: m.stop_reason === "max_tokens" ? "max_tokens" : "end_turn" });
    }
  }
};

// src/host/native/codex.ts
import { isDeepStrictEqual } from "node:util";
function tool2(item) {
  const id3 = item.id;
  if (!identifier(id3)) return;
  switch (item.type) {
    case "commandExecution":
      return {
        toolCallId: id3,
        kind: "execute",
        name: "shell",
        title: "Shell",
        rawInput: { command: item.command, cwd: item.cwd }
      };
    case "fileChange":
      return {
        toolCallId: id3,
        kind: "edit",
        name: "apply_patch",
        title: "Apply patch",
        locations: items(item.changes).filter((c) => identifier(c.path)).map((c) => ({ path: c.path })),
        rawInput: { changes: item.changes }
      };
    case "mcpToolCall":
      if (!identifier(item.server) || !identifier(item.tool)) return;
      return {
        toolCallId: id3,
        kind: "other",
        title: item.tool,
        name: item.tool,
        rawInput: { server: item.server, tool: item.tool, arguments: item.arguments },
        _meta: { is_mcp_tool_call: true }
      };
    case "collabAgentToolCall":
      return {
        toolCallId: id3,
        kind: "other",
        name: item.tool,
        title: item.tool,
        rawInput: { prompt: item.prompt }
      };
    case "webSearch":
      return {
        toolCallId: id3,
        kind: "search",
        name: "web_search",
        title: "Search",
        rawInput: { query: item.query }
      };
    case "imageView":
      return {
        toolCallId: id3,
        kind: "read",
        name: "view_image",
        title: "View image",
        rawInput: { path: item.path }
      };
  }
}
var CodexSession = class extends NativeSession {
  turns = /* @__PURE__ */ new Map();
  interrupted = /* @__PURE__ */ new Set();
  streamed = /* @__PURE__ */ new Set();
  tools = /* @__PURE__ */ new Map();
  lastMessage;
  manualCompact = false;
  async ready() {
    const { cwd, source, fork, cursor, servers, replay } = this.launch;
    if (source && !uuid(source) || cursor && !identifier(cursor)) throw invalid3();
    this.pipe = new NativeProcess(
      this.launch.spawn(["app-server", "--listen", "stdio://"]),
      (p) => this.event(p),
      () => this.fail()
    );
    await this.pipe.rpc("initialize", {
      clientInfo: { name: "dsh_agent_bridge", title: "DSH Agent Bridge", version: "1.0.0" },
      capabilities: { experimentalApi: true }
    });
    this.pipe.send({ method: "initialized" });
    const options = { cwd };
    if (servers.length)
      options.config = {
        mcp_servers: Object.fromEntries(
          httpServers(servers).map(({ name, url }) => [name, { url, enabled: true }])
        )
      };
    if (source) options.threadId = source;
    if (cursor) options.lastTurnId = cursor;
    if (fork) options.deferGoalContinuation = true;
    const response = await this.pipe.rpc(
      fork ? "thread/fork" : source ? "thread/resume" : "thread/start",
      options
    );
    const thread = response.thread;
    if (!uuid(thread?.id) || !identifier(response.model)) throw failed();
    this.id = thread.id;
    if (source && !fork && this.id !== source) throw failed();
    if (fork && (this.id === source || thread.forkedFromId && thread.forkedFromId !== source))
      throw failed();
    const history = items(thread.turns);
    if (history.some((t) => t.status === "inProgress")) throw failed();
    if (cursor && history.at(-1)?.id !== cursor) throw failed();
    this.model = response.model;
    const list = await this.pipe.rpc("model/list", {}).catch(() => ({}));
    this.models = items(list.data).filter((m) => identifier(m.model) && !m.hidden).map((m) => ({
      value: m.model,
      name: identifier(m.displayName) ? m.displayName : m.model,
      defaultEffort: m.defaultReasoningEffort,
      efforts: items(m.supportedReasoningEfforts).map((e) => e.reasoningEffort).filter(identifier)
    }));
    if (!this.models.some((m) => m.value === this.model))
      this.models.unshift({ value: this.model, name: this.model });
    const model = this.models.find((m) => m.value === this.model);
    this.effort = model.efforts?.includes(response.reasoningEffort) ? response.reasoningEffort : model.defaultEffort;
    if (replay) this.replay(history);
    this.catalog(cwd);
  }
  replay(history) {
    for (const turn of history) {
      let last;
      for (const item of items(turn.items)) {
        if (item.type === "userMessage") {
          for (const block of items(item.content))
            if (block.type === "text") this.text(block.text, item.id, this.id, true);
        } else if (item.type === "agentMessage" && identifier(item.id)) {
          this.text(item.text, item.id);
          last = item.id;
        }
      }
      if (last && turn.status === "completed") this.cursor(turn.id, last);
    }
  }
  catalog(cwd) {
    const compact = { name: "compact", description: "Compact this thread" };
    this.commands([compact]);
    void this.pipe.rpc("skills/list", { cwds: [cwd] }).then((data) => {
      const skills = items(data.data?.[0]?.skills).filter((s) => identifier(s.name) && s.enabled !== false);
      this.commands([
        compact,
        ...skills.map((s) => ({
          name: "$" + s.name,
          description: typeof s.description === "string" ? s.description : s.name
        }))
      ]);
    }).catch(() => {
    });
    void this.pipe.rpc("mcpServerStatus/list", { threadId: this.id }).then(
      (data) => this.resources({
        mcp: items(data.data).map((s) => ({ name: s.name, status: s.runtimeStatus ?? "unknown" }))
      })
    ).catch(() => {
    });
    void this.pipe.rpc("hooks/list", { cwds: [cwd] }).then(
      (data) => this.resources({
        hooks: items(data.data?.[0]?.hooks).map((h) => h.eventName ?? h.event)
      })
    ).catch(() => {
    });
    void this.pipe.rpc("config/read", { includeLayers: false, cwd }).then((data) => {
      const roles = data.config?.agents;
      if (isPacket(roles)) this.resources({ agents: Object.keys(roles).filter((k) => isPacket(roles[k])) });
    }).catch(() => {
    });
  }
  async start(blocks) {
    const threadId = this.id;
    this.lastMessage = void 0;
    this.streamed.clear();
    this.tools.clear();
    this.interrupted.clear();
    this.manualCompact = blocks.length === 1 && blocks[0]?.type === "text" && blocks[0].text.trim() === "/compact";
    if (this.manualCompact) {
      this.compact("in_progress");
      await this.pipe.rpc("thread/compact/start", { threadId });
      return;
    }
    const input = blocks.map(content).map(
      (block) => typeof block === "string" ? { type: "text", text: block, text_elements: [] } : { type: "image", url: "data:" + block.mimeType + ";base64," + block.data }
    );
    const turn = this.turn;
    const response = await this.pipe.rpc("turn/start", {
      threadId,
      input,
      model: this.model,
      effort: this.effort
    });
    if (turn === this.turn) this.started(threadId, response.turn?.id);
  }
  started(thread, id3) {
    const previous = this.turns.get(thread);
    if (!identifier(id3) || previous && previous !== id3) throw failed();
    this.turns.set(thread, id3);
    if (thread === this.id && this.turn?.controller.signal.aborted)
      void this.cancel(thread).catch(() => this.close());
  }
  async cancel(threadId) {
    if (threadId === this.id) this.turn?.controller.abort();
    const turnId = this.turns.get(threadId);
    if (!turnId || this.interrupted.has(turnId)) return;
    this.interrupted.add(turnId);
    await this.pipe.rpc("turn/interrupt", { threadId, turnId });
  }
  current(p) {
    return this.owns(p.threadId) && identifier(p.turnId) && this.turns.get(p.threadId) === p.turnId;
  }
  async approval(method, p) {
    const current = this.current(p) && !!this.turn;
    const id3 = p.itemId;
    if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    if (method === "item/tool/requestUserInput") {
      const qs = items(p.questions);
      if (!current || !qs.length || qs.some((q) => !identifier(q.id) || q.isSecret)) return { answers: {} };
      const properties = Object.fromEntries(
        qs.map((q, i) => [
          "q" + i,
          {
            type: "string",
            title: q.question,
            description: items(q.options).map((o) => o.label).join(" / ")
          }
        ])
      );
      const result2 = await this.ask(p.threadId, id3, "Codex", {
        type: "object",
        properties,
        required: Object.keys(properties)
      });
      return {
        answers: result2 && this.current(p) ? Object.fromEntries(
          qs.map((q, i) => [
            q.id,
            { answers: typeof result2["q" + i] === "string" ? [result2["q" + i]] : [] }
          ])
        ) : {}
      };
    }
    if (method === "mcpServer/elicitation/request") {
      if (p._meta?.codex_approval_kind === "mcp_tool_call") {
        const name = p._meta.tool_name;
        const matches = [...this.tools.values()].filter((call2) => {
          const raw = call2.rawInput;
          return this.tools.get(JSON.stringify([p.threadId, call2.toolCallId])) === call2 && call2._meta?.is_mcp_tool_call === true && isPacket(raw) && raw.server === p.serverName && raw.tool === name && isDeepStrictEqual(raw.arguments, p._meta.tool_params);
        });
        const call = matches.length === 1 ? matches[0] : void 0;
        if (current && call && p.mode === "form" && p.message === "Allow the " + p.serverName + ' MCP server to run tool "' + name + '"?' && isDeepStrictEqual(p.requestedSchema, { type: "object", properties: {} }) && await this.allow(call, p.threadId) && this.current(p) && this.tools.get(JSON.stringify([p.threadId, call.toolCallId])) === call)
          return { action: "accept", content: {}, _meta: null };
        return { action: "decline", content: null, _meta: null };
      }
      const result2 = current && p.mode === "form" && isPacket(p.requestedSchema) ? await this.ask(p.threadId, void 0, p.message, p.requestedSchema) : void 0;
      return result2 && this.current(p) ? { action: "accept", content: result2, _meta: null } : { action: "decline", content: null, _meta: null };
    }
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      if (!current || !identifier(id3) || Array.isArray(p.availableDecisions) && !p.availableDecisions.includes("accept"))
        return { decision: "decline" };
      const call = this.tools.get(JSON.stringify([p.threadId, id3]));
      const shell = method === "item/commandExecution/requestApproval";
      if (!call && !(shell && identifier(p.command)) || call && call.kind !== (shell ? "execute" : "edit"))
        return { decision: "decline" };
      const toolCall = {
        ...call ?? { toolCallId: id3, kind: "execute", name: "shell", title: "Shell" },
        rawInput: {
          ...isPacket(call?.rawInput) ? call.rawInput : {},
          ...p.command && { command: p.command },
          ...p.cwd && { cwd: p.cwd },
          reason: p.reason,
          grantRoot: p.grantRoot,
          additionalPermissions: p.additionalPermissions,
          networkApprovalContext: p.networkApprovalContext
        }
      };
      const ok = await this.allow(toolCall, p.threadId);
      return { decision: ok && this.current(p) ? "accept" : "decline" };
    }
    return void 0;
  }
  childStatus(owner, item) {
    if (item.type === "subAgentActivity" && identifier(item.agentThreadId)) {
      const id3 = item.agentThreadId;
      this.child(
        id3,
        item.agentPath ?? "Agent",
        void 0,
        item.kind === "completed" ? "end_turn" : item.kind === "interrupted" ? "cancelled" : "running",
        this.turns.has(id3),
        owner
      );
    }
    if (item.type !== "collabAgentToolCall" || item.senderThreadId !== owner) return;
    for (const id3 of Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []) {
      if (!uuid(id3) || id3 === owner || id3 === this.id) continue;
      const state = item.agentsStates?.[id3];
      if (!this.childIds.has(id3)) this.child(id3, item.tool, item.prompt, "running", false, owner);
      if (!this.childIds.has(id3)) continue;
      if (state?.message && !this.streamed.has(id3)) this.text(state.message, item.id, id3);
      const status = state?.status;
      this.child(
        id3,
        item.tool,
        item.prompt,
        status === "completed" ? "end_turn" : ["errored", "notFound"].includes(status) ? "error" : ["interrupted", "shutdown"].includes(status) ? "cancelled" : "running",
        this.turns.has(id3),
        owner
      );
    }
  }
  item(owner, item, complete) {
    if (!identifier(item.id)) return;
    this.childStatus(owner, item);
    const key = JSON.stringify([owner, item.id]);
    if (item.type === "agentMessage" && complete) {
      if (!this.streamed.has(key)) this.text(item.text, item.id, owner);
      if (owner === this.id) this.lastMessage = item.id;
      else this.streamed.add(owner);
    }
    if (item.type === "contextCompaction" && owner === this.id)
      this.compact(complete ? "completed" : "in_progress");
    const call = tool2(item);
    if (!call) return;
    if (!this.tools.has(key)) {
      this.update({ sessionUpdate: "tool_call", ...call, status: "in_progress" }, owner);
      this.tools.set(key, call);
    }
    if (complete) {
      const outcome = item.status === "declined" ? "rejected" : ["cancelled", "interrupted"].includes(item.status) ? "cancelled" : item.status != null && !["failed", "completed"].includes(item.status) ? "unknown" : void 0;
      const error = outcome || item.status === "failed" || !!item.error;
      this.update(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: item.id,
          status: error ? "failed" : "completed",
          ...outcome && { _meta: { "dsh/outcome": outcome } },
          rawOutput: item.type === "commandExecution" ? { output: item.aggregatedOutput, exitCode: item.exitCode, durationMs: item.durationMs } : toolOutput(item.result?.content, item.type === "mcpToolCall" ? item.result : void 0)
        },
        owner
      );
      this.tools.delete(key);
    }
  }
  event(m) {
    if (!identifier(m.method) || !isPacket(m.params)) return;
    const p = m.params, id3 = p.threadId;
    if (m.id !== void 0) {
      void this.approval(m.method, p).then(
        (result2) => this.pipe.send(
          result2 ? { id: m.id, result: result2 } : { id: m.id, error: { code: -32601, message: "Unsupported request" } }
        )
      ).catch(() => this.close());
      return;
    }
    if (!this.owns(id3) || !this.turn && id3 === this.id) return;
    if (m.method === "turn/started") {
      this.started(id3, p.turn?.id);
      if (id3 !== this.id) this.child(id3, "Agent", void 0, "running", true);
      return;
    }
    if (m.method === "turn/completed") {
      const turn = p.turn;
      if (!identifier(turn?.id) || this.turns.get(id3) !== turn.id) return;
      this.turns.delete(id3);
      const state = turn.status === "completed" ? "end_turn" : turn.status === "interrupted" ? "cancelled" : "error";
      if (id3 !== this.id) {
        this.child(id3, "Agent", void 0, state);
        return;
      }
      if (state === "error") throw failed();
      if (state === "end_turn" && this.lastMessage) this.cursor(turn.id, this.lastMessage);
      if (this.manualCompact && state === "end_turn" && this.turn?.compact) this.compact("completed");
      this.finish({ stopReason: state });
      return;
    }
    if (!this.current(p)) return;
    switch (m.method) {
      case "item/agentMessage/delta":
        if (!identifier(p.itemId) || typeof p.delta !== "string") break;
        this.streamed.add(JSON.stringify([id3, p.itemId]));
        this.text(p.delta, p.itemId, id3);
        if (id3 === this.id) this.lastMessage = p.itemId;
        else this.streamed.add(id3);
        break;
      case "item/started":
      case "item/completed":
        if (isPacket(p.item)) this.item(id3, p.item, m.method === "item/completed");
        break;
      case "thread/tokenUsage/updated":
        if (id3 === this.id) this.usage(p.tokenUsage?.last?.totalTokens, p.tokenUsage?.modelContextWindow);
        break;
      case "thread/compacted":
        if (id3 === this.id && this.turn?.compact) this.compact("completed");
        break;
    }
  }
};

// src/host/native/index.ts
var nativeDriver = (kernel, launch, overrides) => {
  const Driver = kernel === "claude" ? ClaudeSession : CodexSession;
  const { DSH_BRIDGE_ACCOUNT_OPTIONS: metadata, ...explicit } = overrides;
  const env = explicit;
  if (metadata) {
    const record = account.parse(JSON.parse(metadata));
    if (record.id !== "default") {
      const runtime = kernelRuntime(kernel, void 0, record.id, {
        route: "native",
        active: record.id,
        accounts: [record]
      });
      if (runtime.keyEnv) env[runtime.keyEnv] = process.env[runtime.keyEnv];
      applyKernelEnvironment(kernel, runtime, env);
      for (const name of Object.keys(process.env)) {
        if (providerEnvironment.test(name) && !Object.hasOwn(env, name)) env[name] = void 0;
      }
    }
  }
  return new Driver({ ...launch, spawn: (args) => launch.spawn(args, env) });
};
export {
  nativeDriver
};
