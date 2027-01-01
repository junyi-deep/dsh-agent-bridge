// src/shared/profiles.ts
function parseLaunch(args) {
  if (!args[0]?.startsWith("--dsh-bridge=")) return;
  const match = /^--dsh-bridge=(acp|native):(default|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(
    args[0]
  );
  if (!match || args.length !== 1) throw Error("Invalid Agent Bridge launch profile");
  return { route: match[1], account: match[2] };
}

// src/shared/manager.ts
import { z } from "zod";
var kernelId = z.enum(["claude", "codex", "opencode", "pi", "agy"]);
var accountKernel = z.enum(["claude", "codex"]);
var provider = z.enum(["isolated", "kimi", "kimi-global", "cc-switch"]);
var route = z.enum(["acp", "native"]);
var profileID = z.string().regex(/^p-[0-9a-f-]{36}$/);
var action = z.enum(["install", "update", "rollback", "uninstall", "login", "diagnose", "status"]);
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
    accountId: id.optional(),
    selectAfter: z.boolean().optional(),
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
    purpose: z.enum(["login", "loginAndSelect"]).optional(),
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
  z.strictObject({
    action: z.literal("editSource"),
    kernel: accountKernel,
    id: z.uuid(),
    model: profile.model.unwrap(),
    keyEnv: profile.keyEnv.unwrap(),
    ...expectedManagerState
  }),
  z.strictObject({
    action: z.literal("changedIdentity"),
    kernel: accountKernel,
    id,
    ...expectedManagerState
  }),
  z.strictObject({ action: z.literal("select"), kernel: accountKernel, id, ...expectedManagerState })
]);
var account = z.strictObject({ id, provider: z.union([z.literal("default"), provider]), ...profile });
var auth = z.enum(["unknown", "signed-in", "signed-out", "configured"]);
var quotaReport = z.strictObject({
  at: z.int().positive(),
  windows: z.array(
    z.strictObject({
      remaining: z.number().min(0).max(100),
      minutes: z.int().positive(),
      reset: z.int().positive().optional()
    })
  ).max(8)
});
var row = z.strictObject({
  checked: z.strictObject({ id, auth }).optional(),
  quota: quotaReport.optional(),
  profileId: profileID.optional(),
  profiles: z.array(z.strictObject({ id: profileID, account: id, route, disabled: z.boolean() })).optional(),
  kernel: kernelId,
  installation: z.enum(["managed", "external", "missing"]),
  version: z.string().max(48).optional(),
  route,
  auth,
  network: z.enum(["unknown", "ok", "failed"]),
  detail: z.string().max(300).optional(),
  busy: action.optional(),
  disabled: z.boolean().optional(),
  rollback: z.string().optional(),
  repair: z.boolean().optional(),
  ownershipUnknown: z.boolean().optional(),
  externalPending: z.boolean().optional(),
  identityKnown: z.boolean().optional(),
  discovering: z.boolean().optional(),
  catalog: z.boolean().optional(),
  permissions: z.enum(["unknown", "readable"]).optional(),
  elapsedMs: z.number().nonnegative().optional(),
  checkingAccount: z.boolean().optional(),
  accounts: z.array(account).max(32),
  active: id,
  revision
});
var managerView = z.strictObject({
  activity: z.strictObject({
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    running: z.int().nonnegative(),
    queued: z.int().nonnegative(),
    jobs: z.int().nonnegative(),
    members: z.int().nonnegative()
  }).optional(),
  disabledCustom: z.array(z.strictObject({ id: z.string(), name: z.string() })).optional(),
  discovering: z.boolean().optional(),
  rows: z.array(row).max(5),
  error: z.string().max(300).optional()
});

// src/host/kernel-config.ts
import { z as z4 } from "zod";

// src/shared/schema.ts
import { z as z2 } from "zod";
var engines = ["dsh", "claude", "codex", "opencode", "pi", "agy"];
var engineKinds = z2.enum([...engines, "external"]);
var id2 = z2.string().trim().min(1).max(256);
var session = z2.object({
  id: id2,
  wid: z2.string(),
  title: z2.string(),
  provider: z2.string(),
  model: z2.string(),
  running: z2.boolean(),
  blank: z2.boolean().optional(),
  engine: engineKinds.optional(),
  unavailable: z2.string().optional(),
  archived: z2.boolean(),
  pending: z2.number(),
  child: z2.boolean()
});
var workspace = z2.object({ id: id2, title: z2.string(), path: z2.string() });
var catalog = z2.object({
  sessions: z2.array(session),
  workspaces: z2.array(workspace),
  providers: z2.array(
    z2.object({ id: id2, name: z2.string(), engine: engineKinds.optional(), unavailable: z2.string().optional() })
  )
});
var result = z2.object({
  ok: z2.boolean(),
  note: z2.string()
});
var snapshot = catalog.extend({
  pluginVersion: z2.string().optional()
});

// src/host/manager-store.ts
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z as z3 } from "zod";
var ManagerError = class extends Error {
};
var invalid = "\u7BA1\u7406\u76EE\u5F55\u6216\u5B89\u88C5\u51ED\u636E\u5F02\u5E38\uFF0C\u5DF2\u505C\u6B62\u64CD\u4F5C\u5E76\u4FDD\u7559\u539F\u6587\u4EF6\u3002";
function managerRoot() {
  const local = process.platform === "win32" && process.env.LOCALAPPDATA;
  return join(local && isAbsolute(local) ? local : join(homedir(), ".local", "share"), "dsh-agent-bridge");
}
var generation = z3.strictObject({ id: z3.uuid(), version: z3.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,10}$/) }).optional();
var stateSchema = z3.strictObject({
  revision: z3.uuid().optional(),
  installed: generation,
  rollback: generation,
  externalPending: z3.boolean().optional()
});
function directory(path, create = false) {
  if (!isAbsolute(path)) throw new ManagerError(invalid);
  if (create) mkdirSync(path, { recursive: true, mode: 448 });
  const entry2 = lstatSync(path, { throwIfNoEntry: false });
  if (!entry2) return false;
  if (!entry2.isDirectory() || process.getuid && (entry2.uid !== process.getuid() || entry2.mode & 18))
    throw new ManagerError(invalid);
  return true;
}
function ownedFile(file, limit, privateOnly = false) {
  const entry2 = lstatSync(file, { throwIfNoEntry: false });
  if (!entry2) return;
  if (!entry2.isFile() || entry2.size > limit || entry2.nlink !== 1 || process.getuid && (entry2.uid !== process.getuid() || entry2.mode & (privateOnly ? 63 : 18)))
    throw new ManagerError(invalid);
  return readFileSync(file, "utf8");
}
function stateFor(root, kernel2) {
  const raw = directory(root) && ownedFile(join(root, kernel2 + ".json"), 64 * 1024);
  if (raw === false || raw === void 0) return {};
  return stateSchema.parse(JSON.parse(raw));
}

// src/host/kernel-config.ts
function initialChoice(kernel2) {
  return {
    kernel: kernel2,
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
  disabled: z4.boolean().optional(),
  recipients: z4.record(z4.string(), z4.string().regex(/^[a-f0-9]{64}$/)).optional(),
  excluded: z4.array(
    z4.strictObject({
      account: z4.union([z4.literal("default"), z4.uuid()]),
      route: z4.enum(["native", "acp"])
    })
  ).max(64).optional()
});

// src/host/manager-accounts.ts
import { mkdirSync as mkdirSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join2 } from "node:path";
function kimiBase(account2) {
  if (account2.provider === "kimi") return "https://api.kimi.com/coding/";
  if (account2.provider === "kimi-global") return "https://api.kimi.ai/coding/";
}
function home(root, kernel2, id3, create = false) {
  const parent = join2(root, "accounts");
  const path = join2(parent, kernel2 + "-" + id3);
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
function accountRuntime(kernel2, root, state, id3 = state.active) {
  const account2 = resolveAccount(state, id3);
  const env = {};
  if (account2.provider !== "default" && account2.provider !== "cc-switch") {
    const path = home(root, kernel2, account2.id);
    if (kernel2 === "codex") env.CODEX_HOME = path;
    else if (kernel2 === "claude") {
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
function applyKernelEnvironment(kernel2, runtime2, env = process.env) {
  if (runtime2.provider === "default") return;
  const keyName = runtime2.keyEnv;
  const token = keyName && env[keyName];
  for (const key of Object.keys(env)) if (providerEnvironment.test(key)) delete env[key];
  Object.assign(env, runtime2.env);
  if (runtime2.provider === "kimi" || runtime2.provider === "kimi-global") {
    const path = runtime2.env.CLAUDE_CONFIG_DIR ?? runtime2.env.CODEX_HOME;
    const key = token?.trim() || path && ownedFile(join2(path, "kimi.key"), 4096, true)?.trim();
    if (!key || /\s/.test(key))
      throw new ManagerError("\u672A\u627E\u5230\u6709\u6548\u7684 Kimi \u5BC6\u94A5\uFF0C\u8BF7\u68C0\u67E5\u73AF\u5883\u53D8\u91CF\u6216\u8D26\u6237\u76EE\u5F55\u4E2D\u7684 kimi.key\u3002");
    env[kernel2 === "codex" ? "KIMI_API_KEY" : "ANTHROPIC_API_KEY"] = key;
  }
}

// src/host/manager-install.ts
import {
  accessSync as accessSync2,
  constants as constants3,
  createWriteStream,
  lstatSync as lstatSync2,
  mkdirSync as mkdirSync3,
  realpathSync,
  writeFileSync as writeFileSync3
} from "node:fs";
import { isAbsolute as isAbsolute4, join as join4, relative } from "node:path";

// src/host/local-agents.ts
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { basename, isAbsolute as isAbsolute2, posix, win32 } from "node:path";

// src/shared/kernel-engine.ts
var bundledCommands = {
  "claude-agent-acp": { cli: "claude", variable: "CLAUDE_CODE_EXECUTABLE" },
  "codex-acp": { cli: "codex", variable: "CODEX_PATH" },
  "pi-acp": { cli: "pi", variable: "PI_ACP_PI_COMMAND" }
};

// src/host/local-agents.ts
var bridges = new Map(Object.entries(bundledCommands));
function value(env, name, windows2 = process.platform === "win32") {
  if (!windows2) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key ? env[key] : void 0;
}
function absoluteWindows(path) {
  return /^[a-z]:[\\/]/i.test(path) || /^\\\\[^\\]+\\[^\\]+/.test(path);
}
function windowsPath(host) {
  const get = (key) => value(host, key, true);
  const paths = (get("PATH") ?? "").split(";").map((s) => s.replace(/^"(.*)"$/, "$1"));
  function add(key, ...parts) {
    const root = get(key);
    if (root && absoluteWindows(root)) paths.push(win32.join(root, ...parts));
  }
  add("USERPROFILE", ".local", "bin");
  add("APPDATA", "npm");
  add("NPM_CONFIG_PREFIX");
  add("PNPM_HOME");
  add("LOCALAPPDATA", "pnpm");
  add("LOCALAPPDATA", "agy", "bin");
  add("SCOOP", "shims");
  add("USERPROFILE", "scoop", "shims");
  add("LOCALAPPDATA", "Microsoft", "WinGet", "Links");
  add("LOCALAPPDATA", "Microsoft", "WindowsApps");
  add("USERPROFILE", ".bun", "bin");
  add("USERPROFILE", ".opencode", "bin");
  add("VOLTA_HOME", "bin");
  add("LOCALAPPDATA", "Volta", "bin");
  add("PROGRAMFILES", "nodejs");
  return [...new Set(paths.filter(absoluteWindows))].join(";");
}
function cliCandidates(cli2, command2, path, windows2 = process.platform === "win32") {
  const { delimiter: delimiter2, dirname, join: join5 } = windows2 ? win32 : posix;
  const isAbsolute5 = windows2 ? absoluteWindows : posix.isAbsolute;
  if (!isAbsolute5(command2) && /[\/\\]/.test(command2)) return [];
  const paths = isAbsolute5(command2) ? [command2] : path.split(delimiter2).map((s) => s.replace(/^"(.*)"$/, "$1")).filter(isAbsolute5).map((dir) => join5(dir, command2));
  if (!windows2) return paths;
  return paths.flatMap((file) => {
    if (cli2 === "claude") {
      const native = /\.exe$/i.test(file) ? file : file + ".exe";
      if (command2 !== cli2) return [native];
      return [
        native,
        join5(dirname(file), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")
      ];
    }
    if (/\.(exe|cmd|bat|com)$/i.test(file)) return [file];
    return (cli2 === "opencode" ? [".exe", ".cmd"] : [".exe", ".cmd", ".bat", ".com"]).map((ext) => file + ext);
  });
}
async function findCli({ cli: cli2, variable, executable }, env, host = process.env) {
  const command2 = variable && (value(env, variable) ?? value(host, variable));
  const path = value(env, "PATH") ?? (process.platform === "win32" ? windowsPath(host) : host.PATH ?? "");
  const files = cliCandidates(cli2, executable || command2 || cli2, path);
  for (const file of files) {
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return file;
    } catch {
    }
  }
}

// src/host/manager-process.ts
import { accessSync, constants as constants2, statSync } from "node:fs";
import { access as access2, stat as stat2 } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, isAbsolute as isAbsolute3, join as join3 } from "node:path";
var spawn = createRequire(import.meta.url)("cross-spawn");
function candidates(kernel2, host, explicitPath) {
  const win = process.platform === "win32";
  const env = win ? Object.fromEntries(Object.entries(host).map(([key, value2]) => [key.toUpperCase(), value2])) : host;
  const variable = [...bridges.values()].find((b) => b.cli === kernel2)?.variable;
  const command2 = variable ? env[variable] : void 0;
  const path = env.PATH ?? "";
  const files = cliCandidates(kernel2, command2 || kernel2, path);
  if (explicitPath || command2) return files;
  const home2 = win ? env.USERPROFILE : env.HOME;
  if (win) {
    const allowed = windowsPath({ ...env, PATH: "" }).split(delimiter).filter((dir) => {
      if (/[/\\]agy[/\\]bin$/i.test(dir)) return kernel2 === "agy";
      if (/[/\\]\.opencode[/\\]bin$/i.test(dir)) return kernel2 === "opencode";
      return true;
    });
    files.push(...cliCandidates(kernel2, kernel2, allowed.join(delimiter)));
  } else {
    if (home2 && isAbsolute3(home2)) {
      files.push(join3(home2, ".local", "bin", kernel2));
      if (kernel2 === "opencode") files.push(join3(home2, ".opencode", "bin", kernel2));
    }
    if (host === process.env) files.push(join3("/opt/homebrew/bin", kernel2), join3("/usr/local/bin", kernel2));
  }
  return [...new Set(files)];
}
async function external(kernel2, host, explicitPath = false) {
  for (const file of candidates(kernel2, host, explicitPath)) {
    try {
      if (!(await stat2(file)).isFile()) continue;
      await access2(file, constants2.X_OK);
      return file;
    } catch {
    }
  }
}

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
function platformPackage(kernel2) {
  const os = process.platform;
  const arch = process.arch;
  if (!["linux", "darwin", "win32"].includes(os) || !["arm64", "x64"].includes(arch))
    throw new ManagerError(unsupported);
  if (kernel2 === "agy") {
    if (muslLinux()) throw new ManagerError("Antigravity CLI \u9700\u8981 glibc \u7248\u672C\u7684 Linux\u3002");
    return { entry: binary("agy") };
  }
  const musl = muslLinux() ? "-musl" : "";
  if (kernel2 === "claude") {
    const pkg = "@anthropic-ai/claude-code-" + os + "-" + arch + musl;
    return { pkg, entry: join4("node_modules", pkg, binary("claude")) };
  }
  if (kernel2 === "opencode") {
    const pkg = "opencode-" + (windows ? "windows" : os) + "-" + arch + (arch === "x64" ? "-baseline" : "") + musl;
    return { pkg, entry: join4("node_modules", pkg, "bin", binary("opencode")) };
  }
  if (kernel2 === "pi")
    return {
      pkg: "@earendil-works/pi-coding-agent",
      entry: join4("node_modules", ".bin", windows ? "pi.cmd" : "pi")
    };
  const target = (arch === "arm64" ? "aarch64" : "x86_64") + "-" + (windows ? "pc-windows-msvc" : os === "darwin" ? "apple-darwin" : "unknown-linux-musl");
  return {
    pkg: "@openai/codex",
    entry: join4(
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
function versionDir(root, kernel2, id3, create = false) {
  const dir = join4(root, "cli", kernel2);
  for (const path of [root, join4(root, "cli"), dir])
    if (!directory(path, create)) throw new ManagerError(invalid2);
  const version = join4(dir, id3);
  if (create) mkdirSync3(version, { mode: 448 });
  if (!directory(version)) throw new ManagerError(invalid2);
  return version;
}
function verifyEntry(kernel2, path) {
  const file = join4(path, platformPackage(kernel2).entry);
  const rel = relative(realpathSync(path), realpathSync(file));
  if (!rel || rel.startsWith("..") || isAbsolute4(rel) || !lstatSync2(realpathSync(file)).isFile())
    throw new ManagerError(invalid2);
  accessSync2(file, constants3.X_OK);
  return file;
}
function ownedDir(root, kernel2, id3) {
  const dir = versionDir(root, kernel2, id3);
  if (ownedFile(join4(dir, marker), 128) !== kernel2 + "/" + id3) throw new ManagerError(invalid2);
  return dir;
}
function managedCli(root, kernel2, state) {
  return state.installed && verifyEntry(kernel2, ownedDir(root, kernel2, state.installed.id));
}

// src/host/manager.ts
function kernelRuntime(kernel2, root = managerRoot(), accountId, selection3 = initialChoice(kernel2)) {
  kernelId.parse(kernel2);
  const state = stateFor(root, kernel2);
  return {
    ...accountRuntime(kernel2, root, selection3, accountId),
    executable: managedCli(root, kernel2, state)
  };
}

// src/host/acp-run.ts
import { fileURLToPath } from "node:url";
var command = process.argv[2] ?? "";
var bridge = bridges.get(command);
if (!bridge) throw new Error("Unknown ACP bridge");
var explicit = process.env.DSH_BRIDGE_EXPLICIT_PATH === "1";
delete process.env.DSH_BRIDGE_EXPLICIT_PATH;
var mode = parseLaunch(process.argv.slice(3));
var kernel = bridge.cli;
if (mode?.route === "native") throw Error("Native profiles require the host driver");
if (mode && kernel === "pi") throw Error("Invalid Pi profile");
var override = explicit || !!process.env[bridge.variable];
var metadata = process.env.DSH_BRIDGE_ACCOUNT_OPTIONS;
delete process.env.DSH_BRIDGE_ACCOUNT_OPTIONS;
var selection2 = mode && mode.account !== "default" ? {
  active: mode.account,
  route: mode.route,
  accounts: [account.parse(JSON.parse(metadata ?? "null"))]
} : void 0;
var runtime = !override ? kernelRuntime(kernel, void 0, mode?.account ?? "default", selection2) : mode ? {
  ...accountRuntime(kernel, managerRoot(), selection2 ?? initialChoice(kernel), mode.account),
  executable: void 0
} : void 0;
var cli = override ? await findCli(bridge, process.env) : runtime?.executable ?? await external(kernel, process.env);
if (!cli) throw new Error("Local CLI not found: " + bridge.cli);
if (mode && runtime) {
  applyKernelEnvironment(kernel, runtime);
  process.argv.splice(3, 1);
}
if (runtime?.executable === cli) process.env.DISABLE_AUTOUPDATER = "1";
process.env[bridge.variable] = cli;
var entry = command === "pi-acp" ? import.meta.resolve("pi-acp") : new URL("../bridges/" + command + ".js", import.meta.url).href;
process.argv.splice(1, 2, fileURLToPath(entry));
await import(entry);
