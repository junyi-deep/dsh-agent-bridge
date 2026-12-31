// Keep generated files out of the source history. Create the next immutable
// distribution commit without checking out a branch or touching the real index.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const root = resolve(git('rev-parse', '--git-dir'))
const dir = mkdtempSync(join(tmpdir(), 'bridge-dist-'))
try {
  const out = join(dir, 'release')
  const { version } = JSON.parse(readFileSync('plugins/agent-bridge/package.json', 'utf8'))
  execFileSync(process.execPath, ['scripts/export-dist.mjs', out])
  const stage = (...args) =>
    execFileSync('git', args, {
      cwd: out,
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: root, GIT_WORK_TREE: out, GIT_INDEX_FILE: join(dir, 'index') },
    }).trim()
  stage('read-tree', '--empty')
  stage('-c', 'core.autocrlf=false', 'add', '--force', '--all', '--', '.')
  const tree = stage('write-tree')
  const previous = git('branch', '-r', '--list', 'origin/dist') ? ['-p', 'origin/dist'] : []
  const sha = git(
    'commit-tree',
    tree,
    ...previous,
    '-m',
    'Prebuild dsh-agent-bridge ' + version + ' from ' + git('rev-parse', 'HEAD'),
  )
  execFileSync(process.execPath, ['scripts/update-market.mjs', sha], { stdio: 'inherit' })
  git('update-ref', 'refs/heads/dist', sha)
  console.log('Prepared dist', sha)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
