// These tables and role grants belong to the main site, independent of mail release numbers.
// A rolled-back deployment may already have some of the upstream columns.
// Check each before adding it, so one duplicate cannot roll back the entire batch.
export async function ensureColumns(c, table, definitions) {
	const db = c.env.db;
	const { results } = await db.prepare('PRAGMA table_info(' + table + ')').all();
	const names = new Set(results.map(row => row.name));
	const missing = Object.entries(definitions).filter(([name]) => !names.has(name));
	if (!missing.length) return;
	try {
		await db.batch(missing.map(([name, type]) =>
			db.prepare('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type)
		));
	} catch (error) {
		// Concurrent first requests may both have observed the previous schema.
		if (!/duplicate column name/i.test(error.cause?.message || error.message)) throw error;
		const columns = (await db.prepare('PRAGMA table_info(' + table + ')').all()).results;
		if (!missing.every(([name]) => columns.some(row => row.name === name))) throw error;
	}
}

const site = {
	async migrate(c) {
		await this.ensureNickname(c);
		await ensureColumns(c, 'setting', { login_darken_factor: 'INTEGER NOT NULL DEFAULT 0' });
		await ensureColumns(c, 'oauth', { platform: "TEXT NOT NULL DEFAULT 'linuxdo'" });
		// Before multiple providers were supported, every binding belonged to Linux DO.
		await c.env.db.prepare("UPDATE oauth SET platform = 'linuxdo' WHERE platform IS NULL OR platform IN ('', '0')").run();
		await this.createBlog(c);
		await this.addBlogComments(c);
		await this.createTools(c);
		await this.groupPermissions(c);
		await this.addGroupManagers(c);
	},

	// Older installs may already have applied sql/add-user-nickname.sql manually.
	async ensureNickname(c) {
		await ensureColumns(c, 'user', { nickname: "TEXT NOT NULL DEFAULT ''" });
	},

	async createBlog(c) {
		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS blog_post (
				post_id INTEGER PRIMARY KEY AUTOINCREMENT,
				slug TEXT NOT NULL UNIQUE,
				title TEXT NOT NULL,
				summary TEXT NOT NULL DEFAULT '',
				cover_key TEXT NOT NULL DEFAULT '',
				content_key TEXT NOT NULL DEFAULT '',
				category TEXT NOT NULL DEFAULT '',
				tags TEXT NOT NULL DEFAULT '[]',
				status TEXT NOT NULL DEFAULT 'draft',
				view_count INTEGER NOT NULL DEFAULT 0,
				created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
				updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
				published_at TEXT
			)
		`).run();
		await c.env.db.prepare('CREATE INDEX IF NOT EXISTS idx_blog_post_slug ON blog_post(slug)').run();
		await c.env.db.prepare('CREATE INDEX IF NOT EXISTS idx_blog_post_status_published ON blog_post(status, published_at)').run();
		await c.env.db.prepare(`
			INSERT INTO perm (name, perm_key, pid, type, sort)
			SELECT '博客管理', 'blog:manage', 17, 2, 8
			WHERE NOT EXISTS (SELECT 1 FROM perm WHERE perm_key = 'blog:manage')
		`).run();
	},

	async addBlogComments(c) {
		await ensureColumns(c, 'blog_post', {
			user_id: 'INTEGER DEFAULT 0',
			visibility: "TEXT NOT NULL DEFAULT 'public'"
		});
		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS blog_comments (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				slug TEXT NOT NULL,
				email TEXT NOT NULL DEFAULT '',
				nickname TEXT NOT NULL DEFAULT '',
				content TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
			)
		`).run();
		await c.env.db.prepare('CREATE INDEX IF NOT EXISTS idx_blog_comments_slug_created ON blog_comments(slug, created_at)').run();
		await c.env.db.prepare(`
			INSERT INTO perm (name, perm_key, pid, type, sort)
			SELECT '管理自己博客', 'blog:manage_own', 17, 2, 9
			WHERE NOT EXISTS (SELECT 1 FROM perm WHERE perm_key = 'blog:manage_own')
		`).run();
	},

	async createTools(c) {
		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS categories (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL,
				icon TEXT,
				sort_order INTEGER DEFAULT 0
			)
		`).run();
		await c.env.db.prepare(`
			INSERT INTO categories (id, name, icon, sort_order) VALUES
			('web-tools', '网页工具', '🌐', 1),
			('software', '软件资源', '💻', 2),
			('downloads', '下载资源', '📥', 3),
			('links', '外链资源', '🔗', 4),
			('course-files', '教程配套', '📚', 5)
			ON CONFLICT(id) DO NOTHING
		`).run();

		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS tags (
				id TEXT PRIMARY KEY,
				name TEXT NOT NULL UNIQUE
			)
		`).run();

		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS tools (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				slug TEXT NOT NULL UNIQUE,
				description TEXT DEFAULT '',
				type TEXT NOT NULL,
				cover_url TEXT DEFAULT '',
				content_url TEXT DEFAULT '',
				download_url TEXT DEFAULT '',
				version TEXT DEFAULT '',
				changelog TEXT DEFAULT '',
				category_id TEXT,
				visibility TEXT NOT NULL DEFAULT 'public',
				required_role TEXT DEFAULT '',
				is_featured INTEGER DEFAULT 0,
				is_pinned INTEGER DEFAULT 0,
				view_count INTEGER DEFAULT 0,
				download_count INTEGER DEFAULT 0,
				status TEXT NOT NULL DEFAULT 'published',
				created_by TEXT,
				created_at TEXT DEFAULT CURRENT_TIMESTAMP,
				updated_at TEXT DEFAULT CURRENT_TIMESTAMP
			)
		`).run();
		await c.env.db.prepare('CREATE INDEX IF NOT EXISTS idx_tools_slug ON tools(slug)').run();
		await c.env.db.prepare('CREATE INDEX IF NOT EXISTS idx_tools_category ON tools(category_id)').run();
		await c.env.db.prepare('CREATE INDEX IF NOT EXISTS idx_tools_status ON tools(status)').run();

		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS tool_tags (
				tool_id TEXT NOT NULL,
				tag_id TEXT NOT NULL,
				PRIMARY KEY (tool_id, tag_id)
			)
		`).run();

		await c.env.db.prepare(`
			CREATE TABLE IF NOT EXISTS tool_blog_links (
				tool_id TEXT NOT NULL,
				blog_id TEXT NOT NULL,
				PRIMARY KEY (tool_id, blog_id)
			)
		`).run();

		await c.env.db.prepare(`
			INSERT INTO perm (name, perm_key, pid, type, sort)
			SELECT '资源管理', 'tools:manage', 17, 2, 10
			WHERE NOT EXISTS (SELECT 1 FROM perm WHERE perm_key = 'tools:manage')
		`).run();
	},

	async groupPermissions(c) {
		await c.env.db.prepare(`
			INSERT INTO perm (name, perm_key, pid, type, sort)
			SELECT '博客资源管理', 'blog_tools:group', 0, 1, 7
			WHERE NOT EXISTS (SELECT 1 FROM perm WHERE name = '博客资源管理')
		`).run();

		await c.env.db.prepare(`
			INSERT INTO perm (name, perm_key, pid, type, sort)
			SELECT '管理自己资源', 'tools:manage_own', 0, 2, 11
			WHERE NOT EXISTS (SELECT 1 FROM perm WHERE perm_key = 'tools:manage_own')
		`).run();

		await c.env.db.prepare(`
			UPDATE perm
			SET pid = (SELECT perm_id FROM perm WHERE name = '博客资源管理' LIMIT 1)
			WHERE perm_key IN ('blog:manage', 'blog:manage_own', 'tools:manage', 'tools:manage_own');
		`).run();
		await c.env.db.prepare(`UPDATE perm SET sort = 1 WHERE perm_key = 'blog:manage'`).run();
		await c.env.db.prepare(`UPDATE perm SET sort = 2 WHERE perm_key = 'blog:manage_own'`).run();
		await c.env.db.prepare(`UPDATE perm SET sort = 3 WHERE perm_key = 'tools:manage'`).run();
		await c.env.db.prepare(`UPDATE perm SET sort = 4 WHERE perm_key = 'tools:manage_own'`).run();
	},

	async addGroupManagers(c) {
		await c.env.db.prepare(`
			INSERT INTO perm (name, perm_key, pid, type, sort)
			SELECT '管理本组博客', 'blog:manage_group',
				(SELECT perm_id FROM perm WHERE name = '博客资源管理' LIMIT 1),
				2, 1.5
			WHERE NOT EXISTS (SELECT 1 FROM perm WHERE perm_key = 'blog:manage_group')
		`).run();
		await c.env.db.prepare(`
			UPDATE perm
			SET pid = (SELECT perm_id FROM perm WHERE name = '博客资源管理' LIMIT 1)
			WHERE perm_key = 'blog:manage_group';
		`).run();
	},
};

export default site;
