import type { ManagerRow } from './manager.ts'

// Each protocol and account pair owns an independent stable DSH provider.
// Existing ACP profiles keep their original names and launch fingerprints.
export function profileId({ kernel, active, route }: Pick<ManagerRow, 'kernel' | 'active' | 'route'>) {
  if (kernel !== 'claude' && kernel !== 'codex') return kernel
  return kernel + (route === 'native' ? '-native' : '') + (active === 'default' ? '' : '-account-' + active)
}
export function productFor(provider: string) {
  const match =
    /^acp-(claude|codex)(-native)?(?:-account-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}))?$/.exec(provider)
  if (!match) return
  return { kernel: match[1] as 'claude' | 'codex', native: !!match[2], account: match[3] }
}
