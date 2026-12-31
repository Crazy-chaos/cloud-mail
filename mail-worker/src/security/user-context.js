import JwtUtils from '../utils/jwt-utils';
import { sessionToken } from '../site/session';

const userContext = {
	getUserId(c) {
		return c.get('user').userId;
	},

	getUser(c) {
		return c.get('user');
	},

	async getToken(c) {
		const jwt = sessionToken(c.req.raw.headers);
		const result = await JwtUtils.verifyToken(c,jwt);
		return result?.token;
	},
};

export default userContext;
