// Loaded only by the isolated Web runner. Exercise DSH's public slot election
// without relying on private renderer state or modifying the host.
window.__ModuleLoader__.load({
  id: 'bridge-web-observer',
  factory(require) {
    const h = require('react').createElement
    return {
      name: 'bridge-web-observer',
      inject: ['slots'],
      apply(ctx) {
        ctx.inject(['locale'], (scope) =>
          scope.effect(() => {
            const change = (event) => {
              if (!event.altKey) return
              const next = { KeyE: 'en', KeyZ: 'zh', KeyF: 'fr' }[event.code]
              if (next) scope.locale.setLocale(next)
            }
            window.addEventListener('keydown', change)
            return () => window.removeEventListener('keydown', change)
          }),
        )
        for (const seat of ['model', 'permission']) {
          const name = 'conversation.input.' + seat
          ctx.slots.inject(name, () => {
            const install = () =>
              ctx.slots.register({ name, priority: -2 }, () =>
                h(
                  'span',
                  { 'data-session-panel': '' },
                  h('span', {}, 'Independent ' + seat),
                  seat === 'model' && h('span', { 'data-session-panel-section': 'dsh-context' }),
                  seat === 'model' &&
                    h(
                      'span',
                      { 'data-session-panel-section': 'claude-style-context' },
                      'Third-party context',
                      h('span', { className: 'dsh-claude-panel-context', 'aria-hidden': 'true' }),
                    ),
                ),
              )
            let release = install()
            const toggle = (event) => {
              if (!event.altKey || event.code !== 'KeyJ') return
              if (release) {
                release()
                release = null
              } else release = install()
            }
            window.addEventListener('keydown', toggle)
            return () => {
              window.removeEventListener('keydown', toggle)
              release?.()
            }
          })
        }
      },
    }
  },
})
