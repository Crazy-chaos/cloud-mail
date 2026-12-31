const fs = require('node:fs'),
	path = require('node:path'),
	{ createRequire } = require('node:module'),
	assert = require('node:assert/strict'),
	{ randomUUID } = require('node:crypto')
// Only use local sources. No Wrangler config, real bindings or remote requests.
const project = path.resolve(__dirname, '../..')
if (!process.argv[2])
	throw new Error('Usage: node test/offline/upgrade.cjs <legacy mail-worker> [legacy dependencies directory]')
const wrangler = createRequire(fs.realpathSync(path.join(project, 'node_modules/wrangler/package.json')))
const plugin = createRequire(
	fs.realpathSync(path.join(project, 'node_modules/@cloudflare/vite-plugin/package.json')),
)
const { Miniflare } = plugin('miniflare'),
	esbuild = wrangler('esbuild')
const WS = createRequire(plugin.resolve('miniflare'))('ws')
function bundle(root = project, modules = project) {
	// Miniflare 4 has no dispatchEmail method. The local wrapper feeds a synthetic
	// RFC 5322 stream to the same Worker email handler, without modifying its API.
	const entry =
		root === project
			? {
					stdin: {
						resolveDir: root,
						contents: `
 import app from './src/index.js'
 export {MailHub} from './src/index.js'
 export default {...app, async fetch(req,env,ctx) {
    if (new URL(req.url).pathname!=='/test-local-mail') return app.fetch(req,env,ctx)
    let reason
    await app.email({to: env.admin, from:'envelope@example.test',raw:req.body,setReject(message){reason=message}},env,ctx)
    return new Response(reason || 'delivered',{status:reason?400:200})
 }}
 `,
					},
				}
			: { entryPoints: [path.join(root, 'src/index.js')] }
	return esbuild.buildSync({
		...entry,
		nodePaths: [path.join(modules, 'node_modules')],
		bundle: true,
		write: false,
		platform: 'browser',
		conditions: ['workerd', 'worker', 'browser'],
		external: ['cloudflare:*', 'node:*'],
		format: 'esm',
		logLevel: 'silent',
	}).outputFiles[0].text
}
const admin = 'admin@example.test',
	password = randomUUID(),
	secret = randomUUID()
const config = {
	admin,
	password,
	jwt_secret: secret,
	domain: ['example.test'],
	turnstile_secret_key: 'local-only',
	turnstile_site_key: 'local',
	linuxdo_switch: 'true',
	linuxdo_client_id: 'test',
	linuxdo_client_secret: 'test',
}
const outbound = []
const legacy = bundle(path.resolve(process.argv[2]), path.resolve(process.argv[3] || process.argv[2]))
const updated = bundle()
const options = (script) => ({
	host: '127.0.0.1',
	port: 0,
	script,
	modules: true,
	compatibilityDate: '2025-06-04',
	bindings: config,
	d1Databases: ['db'],
	kvNamespaces: ['kv'],
	r2Buckets: ['r2'],
	durableObjects: { ws: 'MailHub' },
	outboundService: async (request) => {
		const url = new URL(request.url)
		outbound.push(url.hostname)
		if (url.hostname === 'challenges.cloudflare.com')
			return Response.json({
				success: new URLSearchParams(await request.text()).get('response') === 'test-only',
			})
		if (url.hostname === 'connect.linux.do' && url.pathname === '/oauth2/token')
			return Response.json({ access_token: 'local' })
		if (url.hostname === 'connect.linux.do' && url.pathname === '/api/user')
			return Response.json({ id: 42, username: 'legacy', name: 'legacy', active: true, trust_level: 1 })
		if (url.hostname === 'github.com') return Response.json({ access_token: 'local' })
		if (url.hostname === 'api.github.com') return Response.json({ id: 42, login: 'new', name: 'new' })
		if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'local' })
		if (url.hostname === 'openidconnect.googleapis.com')
			return Response.json({ sub: '42', email: 'oauth@example.test' })
		return new Response('offline', { status: 503 })
	},
})
const mf = new Miniflare(options(legacy))
const root = 'https://mail.example.test'
async function call(url, method = 'GET', payload, cookie, headers = {}) {
	const res = await mf.dispatchFetch(root + '/api' + url, {
		method,
		headers: {
			'user-agent': 'OfflineTest',
			'cf-connecting-ip': '127.0.0.1',
			'accept-language': 'zh',
			...(cookie ? { cookie } : {}),
			...headers,
		},
		body: payload ? JSON.stringify(payload) : undefined,
	})
	const raw = await res.text()
	let body
	try {
		body = JSON.parse(raw)
	} catch {
		body = { code: res.status, data: raw.slice(0, 80) }
	}
	return {
		...body,
		cookie: (
			res.headers.getSetCookie?.().find((v) => v.startsWith('token=')) || res.headers.get('set-cookie')
		)?.split(';')[0],
		status: res.status,
	}
}
async function ok(url, method, payload, cookie, headers) {
	const r = await call(url, method, payload, cookie, headers)
	assert.equal(r.code, 200, url.split('?')[0] + ' ' + String(r.message || '').slice(0, 128))
	return r.data
}

;(async () => {
	await mf.ready
	let db = await mf.getD1Database('db')
	const stmt = (q, ...args) => db.prepare(q).bind(...args)
	const run = async (q, ...args) => stmt(q, ...args).run(),
		all = async (q, ...args) => (await stmt(q, ...args).all()).results
	const seed = await call('/init/' + secret)
	assert.equal(seed.data, 'success')
	let userCols = (await all('PRAGMA table_info(user)')).map((m) => m.name)
	if (!userCols.includes('nickname'))
		await run("ALTER TABLE user ADD COLUMN nickname TEXT NOT NULL DEFAULT ''")
	const cryptoUtils = (await import('../../src/utils/crypto-utils.js')).default
	for (const email of [admin, 'member@example.test']) {
		const { salt, hash } = await cryptoUtils.hashPassword(password)
		if (!(await all('select * from user where email=?', email)).length) {
			await run(
				'insert into user(email,password,salt,nickname) values (?,?,?,?)',
				email,
				hash,
				salt,
				'旧用户',
			)
			await run(
				'insert into account(user_id,email,name) select user_id,email,? from user where email=?',
				email.split('@')[0],
				email,
			)
		}
	}
	await run('update setting set auto_refresh=1')
	await run("INSERT INTO oauth(oauth_user_id, user_id) VALUES('42',2)")
	await run(
		"INSERT INTO email(user_id,account_id,subject,send_email,to_email,content,text,type) VALUES(1,1,'旧版测试邮件','from@example.test',?,'<b>原有邮件正文</b>','原有邮件正文',0)",
		admin,
	)
	await run('INSERT INTO star(user_id,email_id) VALUES(1,1)')
	const before = await all('select perm_id,perm_key from perm where perm_id>=37 order by perm_id')
	await run(
		"insert into role_perm(role_id,perm_id) select 1,perm_id from perm where perm_key='blog:manage_own'",
	)
	const keys = () =>
		all(
			'select role_id,p.perm_id,perm_key from perm p inner join role_perm rp on p.perm_id=rp.perm_id order by role_id,p.perm_id',
		)
	const beforeGrants = await keys()
	const login = async (email) => {
		const r = await call('/login', 'POST', { email, password, token: 'test-only' })
		assert.equal(r.code, 200, 'login ' + r.message)
		assert(r.cookie)
		return r.cookie
	}
	const a = await login(admin),
		m = await login('member@example.test')
	const me = async (cookie) => ok('/my/loginUserInfo', 'GET', null, cookie)
	const beforeUser = await me(a)
	console.log('legacy active', beforeUser.userId, before.length, 'private permissions')
	await ok(
		'/blog/post',
		'POST',
		{ title: '测试博客', slug: 'sample', content: '旧版正文', status: 'published' },
		a,
	)
	await ok(
		'/admin/tools',
		'POST',
		{
			title: '测试工具',
			slug: 'sample-tool',
			type: 'link',
			contentUrl: 'https://example.test/',
			status: 'published',
		},
		a,
	)
	await ok('/setting/saveProfile', 'POST', { title: '旧版名片' }, a)
	const conv = await ok(
		'/chat/conversations',
		'POST',
		{ name: '本地演练群', visibility: 'public', joinMode: 'open' },
		a,
	)
	assert(conv.id)
	const messages = '/chat/conversations/' + conv.id + '/messages'
	await ok(messages, 'POST', { kind: 'text', body: { text: '旧版消息' } }, a)
	console.log('legacy records ready')
	await mf.setOptions(options(updated))
	db = await mf.getD1Database('db')
	console.log('new schema start')
	const cfg = await ok('/setting/websiteConfig')
	assert.equal(cfg.profileData.title, '旧版名片')
	assert.equal(cfg.autoRefresh, 1)
	assert.deepEqual(await keys(), beforeGrants)
	assert.deepEqual(
		(await all('select perm_id,perm_key from perm where perm_id>=37 order by perm_id')).filter((x) =>
			before.some((o) => o.perm_id === x.perm_id),
		),
		before,
	)
	assert.equal((await all("select count(*) as n from perm where perm_key='folder:add'"))[0].n, 1)
	assert.equal((await me(a)).userId, beforeUser.userId)
	assert((await me(m)).permKeys.includes('blog:manage_own'))
	assert(!(await me(m)).permKeys.includes('folder:add'))
	assert.equal((await call('/folder/add', 'POST', { name: 'test' }, m)).code, 403)
	assert.equal((await call('/setting/saveProfile', 'POST', { title: 'change' }, m)).code, 403)
	assert.equal((await call('/login', 'POST', { email: admin, password })).code, 400)
	console.log('migration + permissions + auth OK')
	const withAuth = (url, method = 'GET', body, cookie = a) => ok(url, method, body, cookie)
	const get = (url, cookie = a) => withAuth(url, 'GET', null, cookie)
	const data = await get('/email/list?accountId=1&allReceive=0&type=0&size=10')
	assert.equal(data.list[0].subject, '旧版测试邮件')
	assert.equal(data.list[0].isStar, 1)
	assert((await get('/email/message?emailId=1')).content.includes('原有邮件正文'))
	assert.equal((await call('/email/message?emailId=1', 'GET', null, m)).code, 404)
	const folder = await withAuth('/folder/add', 'POST', { name: '演练' })
	await withAuth('/email/move', 'PUT', { emailIds: [1], folderId: folder })
	assert.equal((await get('/email/list?folderId=' + folder)).list[0].emailId, 1)
	await withAuth('/email/delete?emailIds=1', 'DELETE')
	assert.equal((await get('/email/list?folder=trash')).list[0].emailId, 1)
	await withAuth('/email/restore', 'PUT', { emailIds: [1] })
	await withAuth('/email/move', 'PUT', { emailIds: [1], folderId: 0 })
	assert.equal((await get('/email/list?accountId=1&allReceive=0')).list.length, 1)
	console.log('detail, folder, trash, restore OK')
	const blog = await ok('/blog/detail/sample')
	assert(JSON.stringify(blog).includes('旧版正文'))
	assert(JSON.stringify(await ok('/blog/list')).includes('测试博客'))
	assert.equal((await call('/blog/comment/sample', 'POST', { content: '匿名' })).code, 401)
	await withAuth('/blog/comment/sample', 'POST', { content: '升级后评论' }, m)
	assert.equal((await ok('/blog/comment/sample'))[0].content, '升级后评论')
	const rss = await mf.dispatchFetch(root + '/api/blog/rss')
	assert.match(await rss.text(), /测试博客/)
	assert(JSON.stringify(await ok('/tools/sample-tool')).includes('测试工具'))
	assert(JSON.stringify(await ok('/tools')).includes('测试工具'))
	assert((await ok('/tools/meta')).categories.length > 0)
	const permissions = JSON.stringify(await get('/role/tree'))
	for (const key of ['folder:add', 'blog:manage_group', 'tools:manage_own']) assert(permissions.includes(key))
	assert(!permissions.includes('perms.'))
	assert(JSON.stringify(await get('/chat/conversations')).includes('本地演练群'))
	await withAuth('/my/profile', 'PUT', { nickname: '升级后' })
	assert.equal((await me(a)).nickname, '升级后')
	assert(JSON.stringify(await get(messages)).includes('旧版消息'))
	await withAuth('/chat/conversations/' + conv.id + '/join', 'POST', {}, m)
	await withAuth(messages, 'POST', { kind: 'text', body: { text: '新版消息' } }, m)
	assert(JSON.stringify(await get(messages)).includes('新版消息'))
	await withAuth('/setting/saveProfile', 'POST', { title: '升级后名片' })
	assert.equal((await ok('/setting/websiteConfig')).profileData.title, '升级后名片')
	await withAuth('/blog/post', 'POST', {
		title: '新文章',
		slug: 'sample2',
		status: 'published',
		content: '新正文',
	})
	assert(JSON.stringify(await ok('/blog/detail/sample2')).includes('新正文'))
	await withAuth('/admin/tools', 'POST', {
		title: '新工具',
		slug: 'new-tool',
		type: 'link',
		contentUrl: 'https://example.test/',
	})
	assert(JSON.stringify(await ok('/tools/new-tool')).includes('新工具'))
	for (const type of ['file', 'html']) {
		const text = type === 'file' ? 'download demo' : '<p>preview demo</p>'
		const resource = await withAuth('/admin/tools/upload', 'POST', {
			filename: type === 'file' ? 'demo.txt' : 'demo.html',
			contentType: type === 'file' ? 'text/plain' : 'text/html',
			content: 'data:;base64,' + Buffer.from(text).toString('base64'),
		})
		const tool = await withAuth('/admin/tools', 'POST', {
			title: 'fixture-' + type,
			type,
			slug: 'fixture-' + type,
			contentUrl: resource.key,
			visibility: 'login',
		})
		const url = '/tools/' + tool.id + '/download'
		assert.equal((await call(url)).code, 401)
		const response = await mf.dispatchFetch(root + '/api' + url, { headers: { cookie: m } })
		assert.equal(await response.text(), text)
		assert(response.headers.get('content-disposition').startsWith(type === 'file' ? 'attachment' : 'inline'))
	}
	console.log('site permission tree, blog comments, RSS, uploads, protected downloads and HTML previews OK')

	await run('UPDATE setting SET send=0,receive=0')
	const localKV = await mf.getKVNamespace('kv')
	await localKV.delete('setting:')
	await ok('/setting/websiteConfig')
	const local = await mf.ready
	const socket = new WS(local.origin.replace('http:', 'ws:') + '/realtime', {
		headers: { Origin: local.origin, Cookie: m },
	})

	const notice = new Promise((resolve, reject) => {
		socket.once('error', reject)
		socket.on('message', (data) => {
			if (data.toString().includes('new_message')) resolve()
		})
	})
	const timeout = (ms) =>
		new Promise((_, reject) => setTimeout(() => reject(new Error('Websocket timeout')), ms).unref())
	try {
		await Promise.race([
			new Promise((resolve, reject) => {
				socket.once('open', resolve)
				socket.once('error', reject)
			}),
			timeout(5000),
		])
		await withAuth('/email/send', 'POST', {
			accountId: 1,
			sendType: 'normal',
			receiveEmail: ['member@example.test'],
			subject: '站内联调',
			text: 'hello',
			content: '<p>hello</p>',
			attachments: [{ filename: 'test.txt', contentType: 'text/plain', content: 'aGVsbG8=' }],
		})
		const sent = await get('/email/list?accountId=1&type=1&allReceive=0')
		const memberList = await get('/email/list?accountId=2&type=0&allReceive=0', m)
		assert.equal(sent.list[0].subject, '站内联调')
		assert.equal(memberList.list[0].subject, '站内联调')
		const detail = await get('/email/message?emailId=' + memberList.list[0].emailId, m)
		assert.equal(detail.attList[0].filename, 'test.txt')
		const att = await mf.dispatchFetch(root + '/' + detail.attList[0].key)
		assert.equal(att.status, 200)
		assert.match(att.headers.get('content-type') || '', /^text\/plain/)
		const bytes = await att.text()
		assert.equal(bytes, 'hello')
		await Promise.race([notice, timeout(5000)])
	} finally {
		socket.terminate()
	}
	console.log('internal delivery, attachment storage/read, realtime notification OK')

	const raw = [
		'From: Fixture <sender@example.test>',
		'To: ' + admin,
		'Subject: MIME fixture',
		'MIME-Version: 1.0',
		'Content-Type: text/plain; charset=utf-8',
		'',
		'inbound data',
		'',
	].join('\r\n')
	const inbound = await mf.dispatchFetch(root + '/test-local-mail', { method: 'POST', body: raw })
	assert.equal(await inbound.text(), 'delivered')
	const received = (
		await all("SELECT sender_email,send_email,text FROM email WHERE subject='MIME fixture'")
	)[0]
	assert.equal(received.sender_email, 'envelope@example.test')
	assert.equal(received.send_email, 'sender@example.test')
	assert.equal(received.text.trim(), 'inbound data')
	console.log('incoming MIME + separate envelope and sender OK')

	const token = (await ok('/public/genToken', 'POST', { email: admin, password })).token
	const access = { Authorization: token }
	assert.equal((await call('/public/emailList', 'POST', {})).code, 401)
	await ok(
		'/public/addUser',
		'POST',
		{ list: [{ email: 'api@example.test', password: 'local-password' }] },
		null,
		access,
	)
	assert(
		(await ok('/public/emailList', 'POST', { subject: 'MIME fixture' }, null, access)).some(
			(row) => row.text.trim() === 'inbound data',
		),
	)
	assert.equal((await all("SELECT count(*) AS n FROM account WHERE email='api@example.test'"))[0].n, 1)
	console.log('legacy automation endpoints OK')

	await run('update setting set github_switch=0,google_switch=0')
	await localKV.delete('setting:')
	await ok('/setting/websiteConfig')
	const callback = { code: 'local', redirectUri: root + '/login' }
	const linux = await call('/oauth/linuxDo/login', 'POST', callback)
	assert.equal(linux.code, 200)
	assert.equal((await me(linux.cookie)).userId, 2)
	const git = await call('/oauth/github/login', 'POST', callback)
	assert.equal(git.code, 200)
	assert.equal(git.data.token, null)
	assert(git.cookie.startsWith('mail_oauth_bind='))
	const binding = { email: 'bound@example.test', oauthUserId: '42' }
	assert.notEqual((await call('/oauth/bindUser', 'PUT', binding)).code, 200)
	const bound = await call('/oauth/bindUser', 'PUT', binding, git.cookie)
	assert.equal(bound.code, 200, bound.message)
	assert.equal((await me(bound.cookie)).email, binding.email)
	assert.notEqual((await call('/oauth/bindUser', 'PUT', binding, git.cookie)).code, 200)
	const google = await ok('/oauth/google/login', 'POST', callback)
	assert.equal(google.token, null)
	assert.equal((await me((await call('/oauth/github/login', 'POST', callback)).cookie)).email, binding.email)
	assert.equal((await me((await call('/oauth/linuxDo/login', 'POST', callback)).cookie)).userId, 2)
	assert.equal((await all("SELECT count(*) AS n FROM oauth WHERE oauth_user_id='42'"))[0].n, 3)
	console.log('mocked Linux DO, GitHub and Google identities + new binding OK')

	console.log('main site data + nickname + chat two users + writes OK')
	assert.equal((await call('/init/' + secret)).data, 'success')
	await withAuth('/logout', 'DELETE')
	assert.equal((await call('/my/loginUserInfo', 'GET', null, a)).code, 401)
	assert.equal((await me(m)).userId, 2)
	console.log('logout OK')
	await mf.setOptions(options(legacy))
	db = await mf.getD1Database('db')
	assert((await me(m)).permKeys.includes('blog:manage_own'))
	assert(JSON.stringify(await get(messages, m)).includes('新版消息'))
	assert(JSON.stringify(await ok('/tools/new-tool')).includes('新工具'))
	assert(JSON.stringify(await ok('/blog/detail/sample2')).includes('新正文'))
	console.log('old Worker can read the upgraded site records')
	await mf.setOptions(options(updated))
	db = await mf.getD1Database('db')
	await (await mf.getKVNamespace('kv')).delete('setting:')
	assert.equal((await ok('/setting/websiteConfig')).autoRefresh, 1)
	assert.deepEqual(await keys(), beforeGrants)
	assert.equal((await me(m)).userId, 2)
	const allowed = new Set([
		'challenges.cloudflare.com',
		'connect.linux.do',
		'github.com',
		'api.github.com',
		'oauth2.googleapis.com',
		'openidconnect.googleapis.com',
	])
	assert.deepEqual(
		outbound.filter((name) => !allowed.has(name)),
		[],
	)
	console.log('all checks passed')
})()
	.catch((e) => {
		console.error(e.stack.slice(0, 900))
		process.exitCode = 1
	})
	.finally(() => mf.dispose())
