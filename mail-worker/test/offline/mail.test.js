import { DatabaseSync } from 'node:sqlite'
import { getTableColumns, getTableName } from 'drizzle-orm'
import user from '../../src/entity/user'
import setting from '../../src/entity/setting'
import account from '../../src/entity/account'
import email from '../../src/entity/email'
import { att } from '../../src/entity/att'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { dbInit } from '../../src/init/init'
import site from '../../src/site/migrations'
import emailService from '../../src/service/email-service'
import starService from '../../src/service/star-service'

vi.mock('../../src/service/setting-service', () => ({default: {refresh: async () => {}}}))
vi.mock('../../src/service/proxy-service', () => ({default: {rewriteList: async () => {}}}))
vi.mock('../../src/service/r2-service', () => ({default: {}}))
vi.mock('../../src/service/user-service', () => ({default: {}}))
vi.mock('../../src/service/account-service', () => ({default: {}}))
vi.mock('../../src/service/role-service', () => ({default: {}}))
vi.mock('../../src/service/telegram-service', () => ({default: {}}))
vi.mock('../../src/websocket/notify', () => ({notifyMailWsFromContext: vi.fn()}))

// Exercise the actual migrations and Drizzle D1 queries without a Worker binding.
const sqlite = new DatabaseSync(':memory:')
const db = {
  prepare(sql, params = []) {
    return {
      bind: (...values) => db.prepare(sql, values),
      async run() { return sqlite.prepare(sql).run(...params) },
      async first() { return sqlite.prepare(sql).get(...params) ?? null },
      async all() { return {results: sqlite.prepare(sql).all(...params)} },
      async raw() {
        const stmt = sqlite.prepare(sql)
        stmt.setReturnArrays(true)
        return stmt.all(...params)
      },
    }
  },
  async batch(statements) {
    sqlite.exec('BEGIN')
    try {
      const result = []
      for (const stmt of statements) result.push(await stmt.all())
      sqlite.exec('COMMIT')
      return result
    } catch (e) {
      sqlite.exec('ROLLBACK')
      throw e
    }
  },
}
const c = {env: {db, jwt_secret: 'offline'}, req: {param: () => 'offline'}, text: value => value}
const ids = result => result.list.map(item => item.emailId)
const inbox = params => emailService.list(c, {accountId: '1', allReceive: '0', type: '0', full: '0', ...params}, 1)

beforeAll(async () => {
  await dbInit.init(c)
  sqlite.exec(`
    INSERT INTO account(account_id,user_id,email,is_del) VALUES
      (1,1,'one@example.test',0),(2,1,'alias@example.test',0),(3,2,'two@example.test',0),(4,1,'gone@example.test',1);
    INSERT INTO email(email_id,user_id,account_id,subject,text,content,send_email,to_email,type,is_del,create_time) VALUES
      (1,1,1,'Alpha','test body','<p>Body</p>','alice@example.test','one@example.test',0,0,'2026-01-01'),
      (2,1,1,'Beta','second','<p>Second</p>','bob@example.test','one@example.test',0,0,'2026-02-02'),
      (3,1,1,'Alpha reply','sent','','one@example.test','alice@example.test',1,0,'2026-01-03'),
      (4,1,2,'Alpha alias','alias','','alias@example.test','alias@example.test',0,0,'2026-02-04'),
      (5,2,3,'Alpha private','private','','alice@example.test','two@example.test',0,0,'2026-02-05'),
      (6,1,1,'Alpha deleted','gone','','alice@example.test','one@example.test',0,1,'2026-02-06'),
      (7,1,4,'Disabled account','gone','','alice@example.test','gone@example.test',0,0,'2026-02-07');
    INSERT INTO star(user_id,email_id) VALUES (1,1),(1,5),(1,6),(2,5);
    INSERT INTO attachments(user_id,email_id,account_id,key,filename,type) VALUES (1,1,1,'demo','sample.txt',0);
  `)
})
afterAll(() => sqlite.close())

test('search, count, date, mailbox, cursor and sorting use the same filters', async () => {
  expect(ids(await inbox({}))).toEqual([2,1])
  expect(ids(await inbox({allReceive: '1'}))).toEqual([4,2,1])
  expect(ids(await inbox({searchType: 'subject', text: 'ALPHA'}))).toEqual([1])
  expect(ids(await inbox({searchType: 'content', text: 'second'}))).toEqual([2])
  expect(ids(await inbox({searchType: 'senderAddress', text: 'alice'}))).toEqual([1])
  expect(ids(await inbox({startDate: '2026-02-01', endDate: '2026-02-04'}))).toEqual([2])
  expect(ids(await inbox({type: '1', searchType: 'recipientAddress', text: 'alice'}))).toEqual([3])
  expect(ids(await inbox({timeSort: '1',size: '1'}))).toEqual([1])
  const page = await inbox({emailId: '2', size: '1'})
  expect(ids(page)).toEqual([1])
  expect((await inbox({})).total).toBe(2)
  expect(page).not.toHaveProperty('total')
})

test('summaries omit bodies and the separate detail query enforces ownership', async () => {
  for (const result of [await inbox({}), await starService.list(c, {}, 1)]) {
    const item = result.list.find(row => row.emailId === 1)
    expect(item.summary).toBe('Body')
    expect(item).not.toHaveProperty('content')
    expect(item).not.toHaveProperty('text')
  }
  const full = await emailService.message(c, 1, {userId: 1})
  expect(full.content).toBe('<p>Body</p>')
  expect(full.attList[0].filename).toBe('sample.txt')
  await expect(emailService.message(c, 1, {userId:2})).rejects.toMatchObject({code:404})
  expect(ids(await starService.list(c, {}, 1))).toEqual([1])
  expect(ids(await starService.list(c, {}, 2))).toEqual([5])
})

test('admin address search uses migrated indexes and deduplicates both sides', async () => {
  const data = await emailService.allList(c, {full:'0', searchType:'account', text:'ALIAS'})
  expect(ids(data)).toEqual([4])
  expect(data.total).toBe(1)
  expect(data.list[0]).not.toHaveProperty('content')
})

test('fresh database includes all columns needed for login and mail', () => {
  const missing = []
  for (const table of [user, setting, account, email, att]) {
    const name = getTableName(table)
    const actual = sqlite.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(row => row.name)
    for (const column of Object.values(getTableColumns(table))) {
      if (!actual.includes(column.name)) missing.push(name + '.' + column.name)
    }
  }
  expect(missing).toEqual([])
})

test('nickname migration preserves existing profiles', async () => {
  sqlite.exec("INSERT INTO user(user_id, email, nickname, password, salt) VALUES (1, 'one@example.test', 'Existing', '', '')")
  await site.ensureNickname(c)
  expect(sqlite.prepare('SELECT nickname FROM user WHERE user_id = 1').get().nickname).toBe('Existing')
})

test('site schema and permissions coexist with mail', () => {
  for (const table of ['blog_post', 'blog_comments', 'tools', 'email', 'account', 'star']) {
    expect(sqlite.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', table)?.name).toBe(table)
  }
  for (const key of ['blog:manage', 'tools:manage']) {
    expect(sqlite.prepare('SELECT count(*) n FROM perm WHERE perm_key = ?').get(key).n).toBe(1)
  }
})

test('deployment re-initialization preserves data, unread flags and disabled refresh', async () => {
  sqlite.exec(`
    UPDATE setting SET auto_refresh = 1;
    UPDATE email SET unread = 0 WHERE email_id IN (1, 3);
    ALTER TABLE setting DROP COLUMN webhook_retry;
    ALTER TABLE setting DROP COLUMN github_client_secret;
    ALTER TABLE setting DROP COLUMN ai_code_filter;
    INSERT INTO blog_post(slug, title) VALUES ('offline', 'Offline post');
  `)
  await dbInit.init(c)
  expect(sqlite.prepare("SELECT webhook_retry, github_client_secret, ai_code_filter FROM setting").get())
    .toEqual({webhook_retry: 0, github_client_secret: '', ai_code_filter: ''})
  expect(sqlite.prepare('SELECT unread FROM email WHERE email_id = 3').get().unread).toBe(0)
  expect(sqlite.prepare('SELECT count(*) n FROM email').get().n).toBe(7)
  expect(sqlite.prepare('SELECT unread FROM email WHERE email_id = 1').get().unread).toBe(0)
  expect(sqlite.prepare("SELECT title FROM blog_post WHERE slug = 'offline'").get().title).toBe('Offline post')
  expect(sqlite.prepare('SELECT auto_refresh FROM setting').get().auto_refresh).toBe(1)
})

test('default permissions use the actual folder IDs and schema errors reach the caller', async () => {
  const keys = sqlite.prepare("SELECT perm_key FROM perm JOIN role_perm USING(perm_id) WHERE role_id=1").all().map(row => row.perm_key)
  expect(keys).toContain('folder:add')
  expect(keys).not.toContain('blog:manage')
  const error = new Error('D1 unavailable')
  const failure = {env: {db: {prepare() { throw error }}}}
  await expect(site.createBlog(failure)).rejects.toBe(error)
})
