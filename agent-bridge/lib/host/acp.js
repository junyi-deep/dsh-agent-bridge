// src/host/managed-profiles.ts
import { join as join5 } from "node:path";

// src/shared/manager.ts
import { z } from "zod";
var kernelId = z.enum(["claude", "codex", "opencode", "pi", "agy"]);
var accountKernel = z.enum(["claude", "codex"]);
var provider = z.enum(["isolated", "kimi", "kimi-global", "cc-switch"]);
var route = z.enum(["acp", "native"]);
var action = z.enum(["install", "update", "uninstall", "login", "diagnose", "status"]);
var id = z.union([z.literal("default"), z.uuid()]);
var revision = z.union([z.literal("initial"), z.uuid()]);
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
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({
    action: z.union([action, z.literal("cancel")]),
    kernel: kernelId,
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
  z.strictObject({ action: z.literal("select"), kernel: accountKernel, id, ...expectedManagerState })
]);
var account = z.strictObject({ id, provider: z.union([z.literal("default"), provider]), ...profile });
var row = z.strictObject({
  kernel: kernelId,
  installation: z.enum(["managed", "external", "missing"]),
  version: z.string().max(48).optional(),
  route,
  auth: z.enum(["unknown", "signed-in", "signed-out", "configured"]),
  network: z.enum(["unknown", "ok", "failed"]),
  detail: z.string().max(300).optional(),
  busy: action.optional(),
  accounts: z.array(account).max(32),
  active: id,
  revision
});
var managerView = z.strictObject({
  rows: z.array(row).max(5),
  error: z.string().max(300).optional()
});

// src/host/manager-accounts.ts
import { mkdirSync as mkdirSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join2 } from "node:path";

// src/host/manager-store.ts
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z as z2 } from "zod";
var ManagerError = class extends Error {
};
var invalid = "\u7BA1\u7406\u76EE\u5F55\u6216\u5B89\u88C5\u51ED\u636E\u5F02\u5E38\uFF0C\u5DF2\u505C\u6B62\u64CD\u4F5C\u5E76\u4FDD\u7559\u539F\u6587\u4EF6\u3002";
function managerRoot() {
  const local = process.platform === "win32" && process.env.LOCALAPPDATA;
  return join(local && isAbsolute(local) ? local : join(homedir(), ".local", "share"), "dsh-agent-bridge");
}
var stateSchema = z2.strictObject({
  revision: z2.uuid().optional(),
  installed: z2.strictObject({ id: z2.uuid(), version: z2.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,10}$/) }).optional(),
  route: z2.enum(["acp", "native"]),
  active: z2.union([z2.literal("default"), z2.uuid()]),
  accounts: z2.array(account).min(1).max(32)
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
  if (raw === false || raw === void 0)
    return {
      accounts: [{ id: "default", label: "\u672C\u673A\u9ED8\u8BA4", provider: "default" }],
      active: "default",
      route: kernel === "agy" ? "native" : "acp"
    };
  const state2 = stateSchema.parse(JSON.parse(raw));
  const ids = new Set(state2.accounts.map((a) => a.id));
  if (ids.size !== state2.accounts.length || !ids.has(state2.active) || !ids.has("default") || state2.accounts.some(
    (a) => a.id === "default" !== (a.provider === "default") || (a.provider === "kimi" || a.provider === "kimi-global" ? !a.model || !a.keyEnv : !!a.model || !!a.keyEnv)
  ))
    throw new ManagerError(invalid);
  return state2;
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
function resolveAccount(state2, id3) {
  const account2 = state2.accounts.find((a) => a.id === id3);
  if (!account2) throw new ManagerError("\u539F\u8D26\u6237\u4E0D\u53EF\u7528\uFF0C\u5DF2\u505C\u6B62\u5207\u6362\u4EE5\u4FDD\u62A4\u4F1A\u8BDD\u3002");
  return account2;
}
function accountRuntime(kernel, root, state2, id3 = state2.active) {
  const account2 = resolveAccount(state2, id3);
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
  return { active: id3, route: state2.route, env, provider: account2.provider, keyEnv: account2.keyEnv };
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
var bridges = /* @__PURE__ */ new Map([
  ["claude-agent-acp", { cli: "claude", variable: "CLAUDE_CODE_EXECUTABLE" }],
  ["codex-acp", { cli: "codex", variable: "CODEX_PATH" }],
  ["pi-acp", { cli: "pi", variable: "PI_ACP_PI_COMMAND" }]
]);
function value(env, name2, windows2 = process.platform === "win32") {
  if (!windows2) return env[name2];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name2);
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
function cliCandidates(cli, command, path, windows2 = process.platform === "win32") {
  const { delimiter: delimiter2, dirname, join: join7 } = windows2 ? win32 : posix;
  const isAbsolute5 = windows2 ? absoluteWindows : posix.isAbsolute;
  if (!isAbsolute5(command) && /[\/\\]/.test(command)) return [];
  const paths = isAbsolute5(command) ? [command] : path.split(delimiter2).map((s) => s.replace(/^"(.*)"$/, "$1")).filter(isAbsolute5).map((dir) => join7(dir, command));
  if (!windows2) return paths;
  return paths.flatMap((file) => {
    if (cli === "claude") {
      const native = /\.exe$/i.test(file) ? file : file + ".exe";
      if (command !== cli) return [native];
      return [
        native,
        join7(dirname(file), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe")
      ];
    }
    if (/\.(exe|cmd|bat|com)$/i.test(file)) return [file];
    return (cli === "opencode" ? [".exe", ".cmd"] : [".exe", ".cmd", ".bat", ".com"]).map((ext) => file + ext);
  });
}
async function findCli({ cli, variable, executable }, env, host = process.env) {
  const command = variable && (value(env, variable) ?? value(host, variable));
  const path = value(env, "PATH") ?? (process.platform === "win32" ? windowsPath(host) : host.PATH ?? "");
  const files = cliCandidates(cli, executable || command || cli, path);
  if (cli === "pi" && !command && !executable && value(env, "PATH") === void 0 && process.platform !== "win32" && host.HOME && posix.isAbsolute(host.HOME)) {
    files.push(posix.join(host.HOME, ".local/share/dsh-super-agent-team/tools/node_modules/.bin/pi"));
  }
  for (const file of files) {
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return file;
    } catch {
    }
  }
}
async function scanAgents(agents) {
  const checks = Object.entries(agents).flatMap(([id3, agent]) => {
    const native = agent.command === "opencode" || isAbsolute2(agent.command) && /^opencode(?:\.exe|\.cmd)?$/i.test(basename(agent.command));
    const bridge = native ? { cli: "opencode", executable: agent.command } : /^(?:agy|agy\.exe)$/i.test(basename(agent.command)) && (agent.command === "agy" || isAbsolute2(agent.command)) ? { cli: "agy", executable: agent.command } : bridges.get(agent.command);
    return bridge ? [findCli(bridge, agent.env).then((path) => ({ id: id3, cli: bridge.cli, found: !!path, path }))] : [];
  });
  return Promise.all(checks);
}
function profileEngine(id3, profile2) {
  const runtime = profile2.runtime ?? id3;
  if (runtime === "claude" || runtime === "codex") return runtime;
  if (profile2.runtime === "antigravity") return "agy";
  if (profile2.runtime) return "external";
  const cmd = win32.basename(profile2.command).replace(/\.(?:exe|cmd|bat)$/i, "");
  switch (cmd) {
    case "claude-agent-acp":
      return "claude";
    case "codex-acp":
      return "codex";
    case "pi-acp":
      return "pi";
    case "opencode":
      return "opencode";
    default:
      return "external";
  }
}

// src/host/manager-process.ts
import { accessSync, constants as constants2, statSync } from "node:fs";
import { access as access2, stat as stat2 } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, isAbsolute as isAbsolute3, join as join3 } from "node:path";
var spawn = createRequire(import.meta.url)("cross-spawn");
function candidates(kernel, host, explicitPath) {
  const win = process.platform === "win32";
  const env = win ? Object.fromEntries(Object.entries(host).map(([key, value2]) => [key.toUpperCase(), value2])) : host;
  const variable = [...bridges.values()].find((b) => b.cli === kernel)?.variable;
  const command = variable ? env[variable] : void 0;
  const path = env.PATH ?? "";
  const files = cliCandidates(kernel, command || kernel, path);
  if (explicitPath || command) return files;
  const home2 = win ? env.USERPROFILE : env.HOME;
  if (win) {
    const allowed = windowsPath({ ...env, PATH: "" }).split(delimiter).filter((dir) => {
      if (/[/\\]agy[/\\]bin$/i.test(dir)) return kernel === "agy";
      if (/[/\\]\.opencode[/\\]bin$/i.test(dir)) return kernel === "opencode";
      return true;
    });
    files.push(...cliCandidates(kernel, kernel, allowed.join(delimiter)));
  } else {
    if (home2 && isAbsolute3(home2)) {
      if (kernel === "pi")
        files.push(join3(home2, ".local/share/dsh-super-agent-team/tools/node_modules/.bin/pi"));
      files.push(join3(home2, ".local", "bin", kernel));
      if (kernel === "opencode") files.push(join3(home2, ".opencode", "bin", kernel));
    }
    if (host === process.env) files.push(join3("/opt/homebrew/bin", kernel), join3("/usr/local/bin", kernel));
  }
  return [...new Set(files)];
}
function externalCli(kernel, host = process.env, explicitPath = false) {
  for (const file of candidates(kernel, host, explicitPath)) {
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants2.X_OK);
      return file;
    } catch {
    }
  }
}
async function external(kernel, host, explicitPath = false) {
  for (const file of candidates(kernel, host, explicitPath)) {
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
var binary = (name2) => windows ? name2 + ".exe" : name2;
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
    return { pkg, entry: join4("node_modules", pkg, binary("claude")) };
  }
  if (kernel === "opencode") {
    const pkg = "opencode-" + (windows ? "windows" : os) + "-" + arch + (arch === "x64" ? "-baseline" : "") + musl;
    return { pkg, entry: join4("node_modules", pkg, "bin", binary("opencode")) };
  }
  if (kernel === "pi")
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
function versionDir(root, kernel, id3, create = false) {
  const dir = join4(root, "cli", kernel);
  for (const path of [root, join4(root, "cli"), dir])
    if (!directory(path, create)) throw new ManagerError(invalid2);
  const version = join4(dir, id3);
  if (create) mkdirSync3(version, { mode: 448 });
  if (!directory(version)) throw new ManagerError(invalid2);
  return version;
}
function verifyEntry(kernel, path) {
  const file = join4(path, platformPackage(kernel).entry);
  const rel = relative(realpathSync(path), realpathSync(file));
  if (!rel || rel.startsWith("..") || isAbsolute4(rel) || !lstatSync2(realpathSync(file)).isFile())
    throw new ManagerError(invalid2);
  accessSync2(file, constants3.X_OK);
  return file;
}
function ownedDir(root, kernel, id3) {
  const dir = versionDir(root, kernel, id3);
  if (ownedFile(join4(dir, marker), 128) !== kernel + "/" + id3) throw new ManagerError(invalid2);
  return dir;
}
function managedCli(root, kernel, state2) {
  return state2.installed && verifyEntry(kernel, ownedDir(root, kernel, state2.installed.id));
}

// src/host/manager.ts
function kernelRuntime(kernel, root = managerRoot(), accountId) {
  kernelId.parse(kernel);
  const state2 = stateFor(root, kernel);
  return { ...accountRuntime(kernel, root, state2, accountId), executable: managedCli(root, kernel, state2) };
}

// src/host/acp-defaults.ts
import { fileURLToPath } from "node:url";
function seedAgents(current) {
  if (Object.hasOwn(current, "agents")) return current;
  return { ...current, agents: defaultAgents() };
}
function defaultAgents() {
  return {
    claude: { name: "Claude Code", command: "claude-agent-acp", runtime: "claude" },
    codex: { name: "Codex", command: "codex-acp", runtime: "codex" },
    opencode: { name: "OpenCode", command: "opencode", args: ["acp"] },
    pi: { name: "Pi", command: "pi-acp" }
  };
}
function launchAgent(agent) {
  if (!bridges.has(agent.command) && agent.command !== "opencode") return agent;
  const hadPath = Object.keys(agent.env).some(
    (key) => process.platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH"
  );
  if (process.platform === "win32" && !hadPath) {
    agent = { ...agent, env: { ...agent.env, PATH: windowsPath(process.env) } };
  }
  if (agent.command === "opencode") return agent;
  const entry = fileURLToPath(new URL("./acp-run.js", import.meta.url));
  return {
    ...agent,
    command: process.execPath,
    args: [entry, agent.command, ...agent.args],
    env: {
      ...agent.env,
      ...process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
      ...hadPath ? { DSH_BRIDGE_EXPLICIT_PATH: "1" } : {}
    }
  };
}
function commandScope(id3, profile2, inherited = process.env) {
  const kernel = profileEngine(id3, profile2);
  const nativeDefault = (kernel === "claude" || kernel === "codex") && id3 === kernel + "-native" && profile2.args.length === 1 && profile2.args[0] === "--dsh-bridge=native:default";
  if (kernel === "external" || kernel === "agy" || Object.keys(profile2.env).length) return;
  const command = { claude: "claude-agent-acp", codex: "codex-acp", pi: "pi-acp", opencode: "opencode" }[kernel];
  if (profile2.command !== command || (kernel === "opencode" ? profile2.args.length !== 1 || profile2.args[0] !== "acp" : !nativeDefault && profile2.args.length !== 0))
    return;
  const redirects = {
    claude: ["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_EXECUTABLE", "CLAUDE_CODE_PATH"],
    codex: ["CODEX_HOME", "CODEX_PATH", "CODEX_BIN"],
    opencode: ["OPENCODE_CONFIG", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG_CONTENT", "XDG_CONFIG_HOME"],
    pi: ["PI_CODING_AGENT_DIR", "PI_CODING_AGENT_CONFIG_DIR", "PI_ACP_PI_COMMAND"]
  }[kernel];
  if (Object.keys(inherited).some((k) => redirects.includes(k.toUpperCase()))) return;
  if (id3 !== kernel && kernel !== "claude" && kernel !== "codex") return;
  return { kernel, projectOnly: id3 !== kernel && !nativeDefault };
}

// src/shared/profiles.ts
function profileId({ kernel, active, route: route2 }) {
  if (kernel !== "claude" && kernel !== "codex") return kernel;
  return kernel + (route2 === "native" ? "-native" : "") + (active === "default" ? "" : "-account-" + active);
}
function productFor(provider2) {
  const match = /^acp-(claude|codex)(-native)?(?:-account-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/.exec(provider2);
  if (!match) return;
  return { kernel: match[1], native: !!match[2], account: match[3] };
}

// src/shared/schema.ts
import { z as z3 } from "zod";
var engines = ["dsh", "claude", "codex", "opencode", "pi", "agy"];
var names = {
  dsh: "DSH",
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  agy: "Antigravity",
  external: "\u5916\u90E8\u5185\u6838"
};
var engineKinds = z3.enum([...engines, "external"]);
var id2 = z3.string().trim().min(1).max(256);
var limits = z3.object({
  parallel: z3.int().min(1).max(32),
  depth: z3.int().min(1).max(16),
  retries: z3.int().min(0).max(5),
  hops: z3.int().min(1).max(100),
  minutes: z3.int().min(1).max(1440),
  tokens: z3.int().min(0).max(1e8),
  members: z3.int().min(1).max(100)
});
var state = z3.object({
  revision: z3.int(),
  teams: z3.array(z3.never()),
  jobs: z3.array(z3.never()),
  limits,
  templates: z3.array(z3.never()),
  paused: z3.array(id2)
});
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
  data: state,
  pluginVersion: z3.string().optional(),
  planningSessions: z3.array(id2).optional()
});

// src/host/managed-profiles.ts
function profileFor(row2) {
  const { kernel, active, route: route2 } = row2;
  if (kernel === "agy") return { name: "Antigravity", ...agy };
  const base = defaultAgents()[kernel];
  if (profileId(row2) === kernel) return base;
  const account2 = row2.accounts.find((a) => a.id === active);
  if (!account2) throw Error("Missing account");
  return {
    name: [names[kernel], route2 === "native" ? "\u539F\u751F" : "ACP", active === "default" ? "" : account2.label].filter(Boolean).join(" \xB7 "),
    command: base.command,
    args: ["--dsh-bridge=" + route2 + ":" + active]
  };
}
function sameLaunch(a, b) {
  return a.command === b.command && a.runtime === b.runtime && Object.keys(a.env ?? {}).length === 0 && JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? []);
}
var agy = { command: "agy", args: ["acp", "--stdio"], runtime: "antigravity" };
function standard(id3, agent) {
  const identity = productFor("acp-" + id3);
  if (identity && (identity.native || identity.account)) {
    return sameLaunch(agent, {
      command: defaultAgents()[identity.kernel].command,
      args: ["--dsh-bridge=" + (identity.native ? "native" : "acp") + ":" + (identity.account ?? "default")]
    });
  }
  const profiles = { ...defaultAgents(), agy };
  return Object.hasOwn(profiles, id3) && sameLaunch(agent, profiles[id3]);
}
function attachProfile(current, row2) {
  const id3 = profileId(row2);
  const profile2 = profileFor(row2);
  const existing = current.agents;
  if (existing !== void 0 && (!existing || typeof existing !== "object" || Array.isArray(existing)))
    throw Error("Invalid ACP configuration");
  const agents = existing ?? defaultAgents();
  if (Object.hasOwn(agents, id3)) {
    const prev = agents[id3];
    if (!prev || !sameLaunch(prev, profile2)) throw Error("Occupied profile");
    return current;
  }
  if ("runtime" in profile2 && Object.entries(agents).some(([key, p]) => (p.runtime ?? key) === profile2.runtime))
    throw Error("Runtime already configured");
  return { ...current, agents: { ...agents, [id3]: profile2 } };
}
function resolvedProfile(id3, agent) {
  const command = agent.command;
  const identity = productFor("acp-" + id3);
  try {
    if (identity?.native || identity?.account || agent.args.some((arg) => arg.startsWith("--dsh-bridge="))) {
      if (!identity || !standard(id3, agent)) throw Error("Account mismatch");
      if (!identity.account) return agent;
      const account2 = kernelRuntime(identity.kernel, void 0, identity.account);
      const dir = identity.kernel === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
      return {
        ...agent,
        env: {
          DSH_BRIDGE_ACCOUNT: identity.account,
          ...account2.env[dir] ? { [dir]: account2.env[dir] } : {}
        }
      };
    }
    if (command !== "opencode" && command !== "agy" || Object.keys(agent.env).length) return agent;
    const executable = kernelRuntime(command, void 0, "default").executable;
    if (executable) return { ...agent, command: executable };
    if (externalCli(command, process.env, true)) return agent;
    const fallback = externalCli(command);
    if (fallback) return { ...agent, command: fallback };
  } catch {
    return { ...agent, command: join5(process.execPath, "invalid-bridge-profile"), args: [], env: {} };
  }
  return agent;
}
async function scanProfiles(agents) {
  const resolved = Object.fromEntries(Object.entries(agents).map(([id3, a]) => [id3, resolvedProfile(id3, a)]));
  const scanned = await scanAgents(resolved);
  for (const row2 of scanned) {
    const agent = agents[row2.id];
    const bridge = bridges.get(agent.command);
    if (!bridge || Object.keys(agent.env).some((k) => k.toUpperCase() === "PATH" || k.toUpperCase() === bridge.variable))
      continue;
    try {
      const kernel = row2.cli;
      const path = process.env[bridge.variable] ? row2.path : kernelRuntime(kernel, void 0, "default").executable ?? row2.path ?? await external(kernel, process.env);
      row2.path = path;
      row2.found = Boolean(path);
    } catch {
      row2.path = void 0;
      row2.found = false;
    }
  }
  for (const [id3, agent] of Object.entries(resolved)) {
    if (agent.command === join5(process.execPath, "invalid-bridge-profile"))
      scanned.push({ id: id3, cli: productFor("acp-" + id3)?.kernel ?? id3, path: void 0, found: false });
  }
  return scanned.map((row2) => ({ ...row2, standard: standard(row2.id, agents[row2.id]) }));
}

// src/shared/probes.ts
async function probeQueue(items, run2, active = () => true) {
  const queue = items.values();
  async function worker() {
    while (active()) {
      const item = queue.next();
      if (item.done) return;
      await run2(item.value);
    }
  }
  await Promise.all([worker(), worker()]);
}

// src/host/bridge-migration.ts
import { existsSync, readFileSync as readFileSync2 } from "node:fs";
import { join as join6 } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isMap, isSeq, parseDocument } from "yaml";
var legacy = "dsh-super-agent-team/acp";
function unusedDefaults(db) {
  const profiles = db.prepare("SELECT profile_id, present, incarnation FROM profile_instances ORDER BY profile_id LIMIT 5").all();
  const defaults = Object.keys(defaultAgents()).sort();
  if (profiles.length !== defaults.length || profiles.some((row2, i) => row2.present !== 1 || row2.incarnation !== null || row2.profile_id !== defaults[i]))
    return false;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name));
  if (!["bindings", "dispatch_ledger", "recovery_states", "native_fork_scope"].every((t) => tables.includes(t)))
    return false;
  const scopes = db.prepare("SELECT singleton, scope_id FROM native_fork_scope LIMIT 2").all();
  if (scopes.length !== 1 || scopes[0]?.singleton !== 1 || !scopes[0].scope_id) return false;
  for (const table of tables) {
    if (table === "profile_instances" || table === "native_fork_scope") continue;
    if (!/^[a-z_]+$/.test(table) || db.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get()) return false;
  }
  return true;
}
function checkBridgeMigration(profile2, root, configured) {
  for (const path2 of [profile2?.patchPath, profile2?.home && join6(profile2.home, "cordis.patch.yml")]) {
    if (!path2 || !existsSync(path2)) continue;
    const doc = parseDocument(readFileSync2(path2, "utf8"), { logLevel: "silent" });
    if (doc.errors.length) throw Error("\u65E0\u6CD5\u6838\u5BF9 Agent Bridge \u914D\u7F6E\uFF0C\u8BF7\u68C0\u67E5 DSH \u914D\u7F6E\u6587\u4EF6\u3002");
    if (isSeq(doc.contents) && doc.contents.items.some(
      (row2) => isMap(row2) && String(row2.get("id")) === "sat-acp" && String(row2.get("name")) === legacy
    ))
      throw Error("\u8BF7\u5C06 sat-acp \u65E7\u914D\u7F6E\u7684\u6A21\u5757\u540D\u8FC1\u79FB\u81F3 dsh-agent-bridge/acp\uFF0C\u4FDD\u7559\u539F\u6709 agents \u540E\u91CD\u542F\u3002");
  }
  if (configured || !root) return;
  const path = join6(root, "sidecar.sqlite");
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("BEGIN");
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'profile_instances'").get();
    if (!has || !db.prepare("SELECT 1 FROM profile_instances WHERE present=1 LIMIT 1").get()) return;
    if (unusedDefaults(db)) return "unused-defaults";
    throw Error("\u53D1\u73B0\u65E7\u7248\u5916\u90E8\u4F1A\u8BDD\u914D\u7F6E\uFF0C\u8BF7\u5148\u6062\u590D sat-acp \u7684 agents\uFF0C\u907F\u514D\u4E22\u5931\u5DF2\u6709\u7ED1\u5B9A\u3002");
  } finally {
    db.close();
  }
}

// src/host/acp.ts
import { Context } from "@deepseek-ai/cordis";
import * as adapter from "#sat-acp";
import { TYPERT } from "#sat-acp-typert";
import { Config } from "#sat-acp";
var name = "sat-acp";
var inject2 = [...adapter.inject, "typert"];
async function apply2(ctx, config) {
  const entry = ctx.fiber.entry;
  const configured = Object.hasOwn(entry?.options.config ?? {}, "agents");
  const profile2 = ctx.get("profileContext", false);
  const home2 = ctx.get("dshHomePath", false);
  if (ctx.get("dshAcp", false)) throw Error("\u68C0\u6D4B\u5230\u8FD0\u884C\u4E2D\u7684 ACP \u9002\u914D\u5668\uFF0C\u5DF2\u505C\u6B62\u91CD\u590D\u6CE8\u518C\u3002");
  let bootstrap = checkBridgeMigration(profile2, home2?.("dsh-acp"), configured) === "unused-defaults";
  const initial = config.agents.get();
  if (configured) {
    const raw = entry?.options.config?.agents;
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== Object.keys(initial).length || Object.keys(raw).some((id3) => !Object.hasOwn(initial, id3)))
      throw Error("Agent Bridge \u672A\u80FD\u5B8C\u6574\u8BFB\u53D6\u5DF2\u6709\u914D\u7F6E\uFF0C\u8BF7\u6838\u5BF9 sat-acp \u7684 agents\u3002");
  }
  ctx.provide("satLocalAgents", {
    async activate(row2) {
      const editor = ctx.get("configEditor", false);
      if (!entry || !editor) throw Error("DSH configuration editor unavailable");
      await editor.edit(entry, (current) => attachProfile(current, row2));
      ctx.get("agentBridgeReload", false)?.refresh();
    },
    scan: () => scanProfiles(config.agents.get()),
    commandScope: (id3) => {
      const profiles = config.agents.get();
      return Object.hasOwn(profiles, id3) ? commandScope(id3, profiles[id3]) : void 0;
    },
    kind: (id3) => {
      const profiles = config.agents.get();
      return Object.hasOwn(profiles, id3) ? profileEngine(id3, profiles[id3]) : void 0;
    }
  });
  ctx.effect(() => ctx.typert.register(TYPERT));
  await adapter.apply(ctx, {
    ...config,
    agents: {
      get: () => {
        const agents = config.agents.get();
        if (Object.hasOwn(entry?.options.config ?? {}, "agents") || Object.keys(agents).length)
          bootstrap = false;
        if (bootstrap)
          return Object.fromEntries(
            Object.entries(defaultAgents()).map(([id3, agent]) => [
              id3,
              launchAgent({ args: [], env: {}, ...agent })
            ])
          );
        return Object.fromEntries(
          Object.entries(agents).map(([id3, agent]) => [id3, launchAgent(resolvedProfile(id3, agent))])
        );
      }
    }
  });
  let active = true;
  ctx.effect(() => () => {
    active = false;
  });
  async function warmup() {
    if (!active) return;
    const local = await scanProfiles(config.agents.get());
    await probeQueue(
      local.filter((row2) => row2.found),
      async ({ id: id3 }) => {
        const provider2 = "acp-" + id3;
        if (!ctx.llm.listProviders().some((item) => item.id === provider2)) return;
        await ctx.llm.listModels(provider2).catch(() => void 0);
      },
      () => active
    );
  }
  const ready = ctx[Context.root].loader.await();
  if (entry && !configured) {
    ctx.inject(["configEditor"], (scope) => {
      let editing = true;
      scope.effect(() => () => {
        editing = false;
      });
      void ready.then(async () => {
        if (!editing) return;
        await scope.configEditor.edit(entry, seedAgents);
        await warmup();
      }).catch(() => {
        if (editing) scope.logger.warn("\u65E0\u6CD5\u521D\u59CB\u5316\u5916\u90E8\u5185\u6838\u3002\u8BF7\u68C0\u67E5 DSH \u914D\u7F6E\u662F\u5426\u53EF\u5199\u3002");
      });
    });
  } else {
    void ready.then(warmup).catch(() => {
      if (active) ctx.logger.warn("\u5916\u90E8\u5185\u6838\u81EA\u52A8\u68C0\u67E5\u5931\u8D25\uFF0C\u53EF\u5728\u8BBE\u7F6E\u4E2D\u91CD\u65B0\u626B\u63CF\u3002");
    });
  }
}
export {
  Config,
  apply2 as apply,
  inject2 as inject,
  name
};
