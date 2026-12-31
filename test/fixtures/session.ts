import type { Context } from '@deepseek-ai/cordis'
import { checkSessionLog, SessionId, type SessionHeader } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import SessionStore, { Session } from '@deepseek-ai/dsh-session-store'
import type { TestContext } from 'node:test'

class MemoryData extends SessionDataService {
  protected async createData(header: SessionHeader) {
    const log = checkSessionLog(header.id, header, [], undefined, 'snapshot')
    return new ArraySessionData(log, this)
  }
  async open(): Promise<never> {
    throw Error('Fixture only supports new sessions')
  }
}

export async function freshSession(t: TestContext, ctx: Context, id: string) {
  const data = ctx.plugin(MemoryData)
  await data
  const store = ctx.plugin(SessionStore)
  await store
  const session = Session.fromData(await ctx.sessionData.create(SessionId(id)), { mode: 'create' })
  const detach = ctx.sessions.enter(session)
  t.after(async () => {
    detach()
    await store.dispose()
    await data.dispose()
  })
  ctx.sessions.announce(session)
  return session
}
