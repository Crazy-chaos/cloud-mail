import { canWatchAllEmail, getWsUser, hasValidWsOrigin } from './auth';
import { ALL_EMAIL_HUB, mailHub } from './notify';
import constant from '../const/constant';
import { sessionToken } from '../site/session';

// 鉴权失败用 WebSocket 关闭码 4401，前端可据此停止重连（浏览器读不到握手阶段的 HTTP 401）。
const CLOSE_UNAUTHORIZED = 4401;

// Worker 入口：先完成 Upgrade，再校验 Origin / 登录态 / 全部邮件权限。
// 失败则发错误信息并以 4401 关闭；成功则转到对应 Durable Object。
// scope=inbox（默认）→ 用户自己的 hub；scope=all-email → 全部邮件共享 hub。
export async function handleWsUpgrade(request, env) {
	if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
		return new Response('Expected WebSocket upgrade', { status: 426 });
	}

	if (!env.ws) {
		return new Response('WebSocket unavailable', { status: 503 });
	}

	const url = new URL(request.url);
	// Browsers attach cookies automatically. Require an exact origin for that path,
	// including scheme and port. Retain the upstream explicit-token clients.
	const explicit = url.searchParams.get('token') || request.headers.get(constant.TOKEN_HEADER);
	if (!hasValidWsOrigin(request) || (!explicit && request.headers.get('Origin') !== url.origin)) {
		return rejectUnauthorized();
	}
	const token = explicit || sessionToken(request.headers);
	const user = await getWsUser(env, token);
	const scope = url.searchParams.get('scope') || 'inbox';

	// Origin 不合法、未登录、无全部邮件权限，一律按 401 用 4401 关掉。
	if (!user?.userId) {
		return rejectUnauthorized();
	}
	if (scope === 'all-email' && !await canWatchAllEmail(env, user)) {
		return rejectUnauthorized();
	}

	const hubName = scope === 'all-email' ? ALL_EMAIL_HUB : String(user.userId);
	const stub = mailHub(env.ws, hubName);
	return stub.fetch(new Request('https://mail-ws/connect', request));
}

// 先 Upgrade 再告诉客户端失败，关闭码 4401。
function rejectUnauthorized() {
	const pair = new WebSocketPair();
	const client = pair[0];
	const server = pair[1];
	server.accept();
	try {
		server.send(JSON.stringify({ type: 'error', code: 401 }));
	} catch {
		// ignore
	}
	server.close(CLOSE_UNAUTHORIZED, 'Unauthorized');
	return new Response(null, { status: 101, webSocket: client });
}
