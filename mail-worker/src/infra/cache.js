import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import orm from '../entity/orm';
import table from '../entity/cache';

const now = () => Math.floor(Date.now() / 1000);
const active = (key) => and(eq(table.key, key), or(isNull(table.expireTime), gt(table.expireTime, now())));

// WebSocket 和定时任务可能早于首次 HTTP 请求触发建表。
function missingTable(error) {
	return error instanceof Error && /no such table: cache\b/.test(error.message + ' ' + error.cause);
}

export function cacheQuery(db, key) {
	return db.select({ value: table.value }).from(table).where(active(key));
}

export default function cache(c) {
	const db = orm(c);

	return {
		async get(key, options) {
			try {
				const row = await cacheQuery(db, key).get();
				if (row) {
					return options?.type === 'json' ? JSON.parse(row.value) : row.value;
				}
			} catch (error) {
				if (!missingTable(error)) throw error;
			}
			// 定制：上游把登录缓存从 KV 迁到 D1，旧会话还在 KV。
			// D1 未命中时回退读 KV，命中后回写 D1，避免合并后 cookie/token 全部失效。
			if (c.env.kv) {
				try {
					const legacy = await c.env.kv.get(key, options?.type === 'json' ? { type: 'json' } : undefined);
					if (legacy != null) {
						const value = typeof legacy === 'string' ? legacy : JSON.stringify(legacy);
						await this.put(key, value, { expirationTtl: 60 * 60 * 24 * 30 }).catch(() => {});
						return legacy;
					}
				} catch (error) {
					console.warn('legacy KV cache fallback failed', error?.message);
				}
			}
			return null;
		},

		async put(key, value, { expirationTtl } = {}) {
			const expireTime = expirationTtl == null ? null : now() + expirationTtl;
			await db.insert(table).values({ key, value, expireTime })
				.onConflictDoUpdate({ target: table.key, set: { value, expireTime } }).run();
		},

		async delete(key) {
			await db.delete(table).where(eq(table.key, key)).run();
		},

		async clearExpired() {
			try {
				await db.delete(table).where(lte(table.expireTime, now())).run();
			} catch (error) {
				if (!missingTable(error)) throw error;
			}
		}
	};
}
