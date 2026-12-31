// Generate both sides of the private ACP service from one source. DSH's
// WorkspaceTypertGenerator expects a packages/ layout, so stage only the
// remote service closure and its protocol declarations under ignored lib/.
// Adapted from the upstream gen-typert script, see NOTICE.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator'

const PACKAGE_DIR = fileURLToPath(new URL('../vendor/acp/', import.meta.url))
const LIB_DIR = resolve('lib/acp/lib')
const SRC_DIR = join(PACKAGE_DIR, 'src')
const STAGE_DIR = resolve('lib/.typert')
const PROTOCOL_MANIFEST = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-typert-protocol/package.json'))
const PACKAGE_NAME = 'dsh-agent-bridge.protocol'
const ENTRY_POINTS = ['remote/service.ts']

const IMPORT_FROM_RE = /^\s*(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g

/**
 * Transitive relative-import closure of `entries` under src/. Imports
 * that leave src/ (../../lib/… in client/index.ts) and unresolved extensions
 * (./x.module.css, covered by the ambient d.ts) are skipped — except JSON
 * data imports (assets/registry snapshots), which resolve outside src/ but
 * inside the package and must be staged alongside their importer (collected
 * in `dataImports`).
 */
function relativeImportClosure(entries: readonly string[]) {
  const seen = new Set<string>()
  const dataImports = new Set<string>()
  const queue = [...entries]
  while (queue.length > 0) {
    const rel = queue.pop()!
    if (seen.has(rel)) continue
    seen.add(rel)
    const abs = join(SRC_DIR, rel)
    if (!existsSync(abs)) continue
    const text = readFileSync(abs, 'utf8')
    for (const re of [IMPORT_FROM_RE, DYNAMIC_IMPORT_RE]) {
      re.lastIndex = 0
      for (let match = re.exec(text); match !== null; match = re.exec(text)) {
        const spec = match[1]
        if (!spec.startsWith('.')) continue
        let target = join(dirname(rel), spec)
        if (target.startsWith('..')) {
          if (target.endsWith('.json')) dataImports.add(join('src', target))
          continue
        }
        if (!/\.[cm]?[tj]s$/.test(target)) target += '.ts'
        if (!seen.has(target)) queue.push(target)
      }
    }
  }
  return { sources: [...seen].filter((rel) => existsSync(join(SRC_DIR, rel))), dataImports: [...dataImports] }
}

/** Compiler options shared by the staged package and aggregate analysis. */
const TS_COMPILER_OPTIONS = {
  target: 'ES2024',
  module: 'NodeNext',
  moduleResolution: 'NodeNext',
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  skipLibCheck: true,
  types: [],
}

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function stage() {
  rmSync(STAGE_DIR, { recursive: true, force: true })

  // Bind all analyzer references to the same protocol declarations.
  const protocolRoot = join(STAGE_DIR, 'packages', 'typert-protocol')
  const protocolPackage = JSON.parse(readFileSync(PROTOCOL_MANIFEST, 'utf8'))
  const protocolTypes = resolve(dirname(PROTOCOL_MANIFEST), protocolPackage.types)
  cpSync(dirname(protocolTypes), join(protocolRoot, 'src'), { recursive: true })
  writeJson(join(protocolRoot, 'package.json'), {
    name: '@deepseek-ai/dsh-typert-protocol',
    version: protocolPackage.version,
    private: true,
    type: 'module',
  })
  writeJson(join(protocolRoot, 'tsconfig.json'), {
    compilerOptions: {
      ...TS_COMPILER_OPTIONS,
      composite: true,
      declaration: true,
      outDir: 'lib/types',
      emitDeclarationOnly: true,
    },
    include: ['src'],
  })

  // Exclude the root Host export from analysis. The staging-only ./service
  // export makes the decorated Remote service discoverable; ./client cannot
  // reach Host code and the analyzer skips ./typert and ./remote entry sources.
  // Generated descriptors bind ctx.get('bridgeAcp'), so ./service is not published.
  const staged = join(STAGE_DIR, 'packages', 'dsh-agent-bridge.protocol')
  mkdirSync(staged, { recursive: true })
  writeJson(join(staged, 'package.json'), {
    name: PACKAGE_NAME,
    version: '0.0.0',
    private: true,
    type: 'module',
    files: [
      'lib/typert.host.js',
      'lib/typert.host.d.ts',
      'lib/typert.remote-client.js',
      'lib/typert.remote-client.d.ts',
      'lib/typert.remote-client.d.ts.map',
    ],
    exports: {
      './client': { types: './lib/types/client/index.d.ts', default: './lib/types/client/index.js' },
      './service': {
        types: './lib/types/remote/service.d.ts',
        default: './lib/remote/service.js',
      },
      './typert': { types: './lib/typert.host.d.ts', default: './lib/typert.host.js' },
      './remote': { types: './lib/typert.remote-client.d.ts', default: './lib/typert.remote-client.js' },
      './package.json': './package.json',
    },
  })
  writeJson(join(staged, 'tsconfig.json'), {
    compilerOptions: {
      ...TS_COMPILER_OPTIONS,
      composite: true,
      declaration: true,
      rootDir: 'src',
      outDir: 'lib/types',
      allowImportingTsExtensions: true,
      emitDeclarationOnly: true,
      paths: {
        '@deepseek-ai/dsh-typert-protocol': ['../typert-protocol/src/index.d.ts'],
      },
    },
    include: ['src'],
  })
  const { sources, dataImports } = relativeImportClosure(ENTRY_POINTS)
  for (const rel of sources) {
    const dest = join(staged, 'src', rel.split('/').join(sep))
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(join(SRC_DIR, rel), dest)
  }
  // Package-relative JSON data imports (assets/registry snapshots): staged at
  // the same package-relative path so the analyzer's module resolution finds
  // them exactly where the importer expects.
  for (const rel of dataImports) {
    const source = resolve(PACKAGE_DIR, rel)
    if (!existsSync(source)) continue
    const dest = join(staged, rel.split('/').join(sep))
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(source, dest)
  }
  // Public payload type home, matching the real client's type re-export.
  mkdirSync(join(staged, 'src', 'client'), { recursive: true })
  writeFileSync(join(staged, 'src', 'client', 'index.ts'), "export type * from '../contract/remote.ts'\n")

  writeJson(join(STAGE_DIR, 'tsconfig.host.json'), {
    compilerOptions: {
      ...TS_COMPILER_OPTIONS,
      composite: false,
      noEmit: true,
      allowImportingTsExtensions: true,
      paths: {
        '@deepseek-ai/dsh-typert-protocol': ['packages/typert-protocol/src/index.d.ts'],
      },
    },
    files: [],
    references: [{ path: 'packages/dsh-agent-bridge.protocol' }, { path: 'packages/typert-protocol' }],
  })
}

function main() {
  stage()

  const generator = new WorkspaceTypertGenerator(STAGE_DIR)
  const artifacts = generator.generate([PACKAGE_NAME], ['host'])
  const artifact = artifacts.find((a) => a.package === PACKAGE_NAME && a.face === 'host')
  if (artifact === undefined || artifact.remote === undefined) {
    throw new Error(
      `typert generation produced no host+remote artifact for ${PACKAGE_NAME} (got: ${JSON.stringify(
        artifacts.map((a) => ({ package: a.package, face: a.face, remote: a.remote !== undefined })),
      )})`,
    )
  }

  const emitted = {
    'typert.host.js': artifact.js,
    'typert.host.d.ts': artifact.dts,
    'typert.remote-client.js': artifact.remote.js,
    'typert.remote-client.d.ts': artifact.remote.dts,
    'typert.remote-client.d.ts.map': artifact.remote.dtsMap,
  }

  mkdirSync(LIB_DIR, { recursive: true })
  for (const [name, content] of Object.entries(emitted)) writeFileSync(join(LIB_DIR, name), content)
}

try {
  rmSync(resolve('lib/acp'), { recursive: true, force: true })
  rmSync(resolve('lib/acp-types'), { recursive: true, force: true })
  main()
} finally {
  rmSync(STAGE_DIR, { recursive: true, force: true })
}
