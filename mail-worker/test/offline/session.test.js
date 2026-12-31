import { afterEach, expect, test, vi } from 'vitest'
import app from '../../src/hono/hono'
import '../../src/security/security'
import { currentUserOptional, sessionToken } from '../../src/site/session'
import { handleWsUpgrade } from '../../src/websocket/connect'
import constant from '../../src/const/constant'

vi.mock('../../src/service/setting-service', () => ({default: {query: async () => ({})}}))
vi.mock('../../src/service/user-service', () => ({default: {}}))
vi.mock('../../src/i18n/i18n', () => ({t: key => key}))
vi.mock('../../src/service/perm-service', () => ({
  default: {userPermKeys: async c => c.env.grants},
}))
vi.mock('../../src/utils/jwt-utils', () => ({
  default: {
    verifyToken: async (c, jwt) => jwt === 'demo' ? {userId: 1, token: 'active', gen: constant.AUTH_GEN} : null,
  },
}))

const user = {userId: 1, email: 'demo@example.test'}
const env = {
  grants: [],
  kv: {get: async () => ({tokens: ['active'], user, refreshTime: new Date().toISOString()})},
}
const cookie = {Cookie: 'other=1; token=demo'}
const origin = 'https://mail.example.test'
const routes = ['/blog/list', '/blog/comment', '/tools', '/chat/groups', '/blog/admin', '/admin/tools', '/admin/tags', '/email/list', '/allEmail/list']
for (const route of routes) {
  app.get(route, async c => c.json({code: 200, id: (await currentUserOptional(c))?.userId ?? null}))
}
async function request(path, headers = {}, grants = []) {
  return (await app.request(path, {headers}, {...env, grants})).json()
}
afterEach(() => vi.unstubAllGlobals())

test('the explicit credential takes precedence and a malformed cookie is ignored', async () => {
  expect(sessionToken(new Headers({...cookie, Authorization:'preferred'}))).toBe('preferred')
  expect(sessionToken(new Headers({Cookie:'token=%'}))).toBe('')
  expect((await request('/email/list', {...cookie, Authorization:'expired'})).code).toBe(401)
  expect((await request('/email/list', cookie)).id).toBe(1)
  expect((await request('/email/list')).code).toBe(401)
})

test('site public reads, optional identity and independent role grants', async () => {
  for (const path of ['/blog/list','/blog/comment','/tools','/chat/groups']) {
    expect(await request(path)).toEqual({code: 200, id: null})
    expect(await request(path, cookie)).toEqual({code: 200, id: 1})
  }
  expect((await request('/blog/admin', cookie)).code).toBe(403)
  expect((await request('/blog/admin', cookie, ['blog:manage'])).code).toBe(200)
  expect((await request('/admin/tools', cookie, ['tools:manage_own'])).code).toBe(200)
  expect((await request('/admin/tags', cookie, ['tools:manage_own'])).code).toBe(403)
  expect((await request('/allEmail/list', cookie, ['blog:manage'])).code).toBe(403)
})

test('only same-origin cookies can open a socket and all-mail needs a separate grant', async () => {
  // Node does not implement Workers' upgrade response or WebSocketPair.
  const closed = vi.fn()
  vi.stubGlobal('WebSocketPair', class {
    0 = {}
    1 = {accept() {}, send() {}, close: closed}
  })
  vi.stubGlobal('Response', class { constructor(body, init) { this.status = init.status } })
  const ws = {idFromName: name => name, get: name => ({fetch: async () => name})}
  const connect = (from, query = '', grants = []) => {
    const headers = {Upgrade:'websocket', ...cookie}
    if (from) headers.Origin = from
    return handleWsUpgrade(new Request(origin+'/realtime'+query, {headers}), {...env, ws, grants})
  }
  expect(await connect(origin)).toBe('1')
  expect(await connect(origin,'?token=demo')).toBe('1')
  expect(await connect(origin,'?scope=all-email',['all-email:query'])).toBe('all-email')
  await connect(origin, '?scope=all-email')
  await connect(origin, '?token=expired')
  await connect('https://other.example.test')
  await connect(origin+':8443')
  await connect(null)
  expect(closed).toHaveBeenCalledTimes(5)
  expect(closed).toHaveBeenCalledWith(4401, 'Unauthorized')
})
