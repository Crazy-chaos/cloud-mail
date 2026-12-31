import { errorDetails } from '../error/error-details';
import { Hono } from 'hono';
const app = new Hono();

import result from '../model/result';
import { cors } from 'hono/cors';

const allowedOrigins = new Set([
	'https://www.crazychaos.top',
	'https://crazychaos.top',
	'https://game.crazychaos.top',
	'https://newapp.crazychaos.top',
	'https://learn.crazychaos.top',
	// 桌面 / 手机壳（Tauri、Capacitor）的本地 origin。
	// 壳里页面从本地加载，后端仍在这台 Worker 上，属于跨域请求。
	'tauri://localhost',
	'http://tauri.localhost',
	'https://tauri.localhost',
	'capacitor://localhost',
	'https://localhost',
	'http://localhost:5555',
	'http://127.0.0.1:5555',
	'http://localhost:5173',
	'http://127.0.0.1:5173'
]);

app.use('*', async (c, next) => {
	if (c.env) {
		c.env = new Proxy(c.env, {
			get(target, prop, receiver) {
				if (typeof prop === 'string') {
					if (prop in target) {
						return Reflect.get(target, prop, receiver);
					}
					const upper = prop.toUpperCase();
					if (upper in target) {
						return Reflect.get(target, upper, receiver);
					}
					const lower = prop.toLowerCase();
					if (lower in target) {
						return Reflect.get(target, lower, receiver);
					}
				}
				return Reflect.get(target, prop, receiver);
			}
		});
	}
	await next();
});

app.use('*', cors({
	origin: (origin) => allowedOrigins.has(origin) ? origin : 'https://www.crazychaos.top',
	credentials: true,
	allowHeaders: ['Content-Type', 'Authorization', 'accept-language'],
	allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
	maxAge: 86400
}));

app.onError((err, c) => {
	if (err.name === 'BizError') {
		console.log({
			message: err.message,
			method: c.req.method,
			path: c.req.routePath
		});
	} else {
		const details = errorDetails(err);
		console.error({
			...details,
			method: c.req.method,
			path: c.req.routePath
		});

		// Drizzle 外层消息包含 SQL 和参数，前端只显示脱敏后的第一层原因。
		if (details.name === 'DrizzleQueryError' || /^Failed query:/i.test(details.message)) {
			const cause = details.cause?.trim();
			const message = cause && !/^Failed query:/i.test(cause)
				? cause
				: 'Database operation failed. Please try again later.';
			return c.json(result.fail(message, err.code));
		}
	}

	if (err.message === `Cannot read properties of undefined (reading 'get')`) {
		return c.json(result.fail('KV数据库未绑定<br/>KV database not bound',502));
	}

	if (err.message === `Cannot read properties of undefined (reading 'put')`) {
		return c.json(result.fail('KV数据库未绑定<br/>KV database not bound',502));
	}

	if (err.message === `Cannot read properties of undefined (reading 'prepare')`) {
		return c.json(result.fail('D1数据库未绑定<br/>D1 database not bound',502));
	}

	if (err.message?.includes('D1_ERROR: no such column')) {
		return c.json(result.fail('请按照文档更新数据库<br/>Please update the database as documented',502));
	}

	return c.json(result.fail(err.message, err.code));
});

export default app;
