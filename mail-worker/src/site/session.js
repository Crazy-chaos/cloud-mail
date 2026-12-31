import constant from '../const/constant';
import KvConst from '../const/kv-const';
import jwtUtils from '../utils/jwt-utils';

// Only use the shared cookie when the client did not supply a credential.
export function sessionToken(headers) {
	const value = headers.get(constant.TOKEN_HEADER);
	if (value && value !== 'null' && value !== 'undefined') return value;

	const prefix = constant.TOKEN_COOKIE + '=';
	const item = (headers.get('Cookie') || '').split(';')
		.map(part => part.trim()).find(part => part.startsWith(prefix));
	if (!item) return '';
	try {
		return decodeURIComponent(item.slice(prefix.length));
	} catch {
		return '';
	}
}

export async function currentUserOptional(c) {
	const cached = c.get('user');
	if (cached) return cached;
	const jwt = sessionToken(c.req.raw.headers);
	if (!jwt) return null;
	const result = await jwtUtils.verifyToken(c, jwt);
	if (!result?.userId || !result.token || result.gen !== constant.AUTH_GEN) return null;
	const info = await sessionStore(c).get(KvConst.AUTH_INFO + result.userId, { type: 'json' });
	return info?.tokens?.includes(result.token) ? info.user : null;
}

// Keep a single session store across Worker versions and the main site.
export const sessionStore = c => c.env.kv;

export function authCookie(token, maxAge = constant.TOKEN_EXPIRE) {
	return `token=${encodeURIComponent(token)}; Domain=.crazychaos.top; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
