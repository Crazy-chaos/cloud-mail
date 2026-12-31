import app from '../hono/hono';
import { authCookie } from '../site/session';
import result from "../model/result";
import oauthService from "../service/oauth-service";

function loginResponse(c, loginInfo) {
	if (loginInfo.token) c.header('Set-Cookie', authCookie(loginInfo.token), { append: true });
	return c.json(result.ok(loginInfo));
}

app.post('/oauth/linuxDo/login', async (c) => {
	const loginInfo = await oauthService.linuxDoLogin(c, await c.req.json());
	return loginResponse(c, loginInfo);
});

app.post('/oauth/github/login', async (c) => {
	const loginInfo = await oauthService.githubLogin(c, await c.req.json());
	return loginResponse(c, loginInfo);
});

app.post('/oauth/google/login', async (c) => {
	const loginInfo = await oauthService.googleLogin(c, await c.req.json());
	return loginResponse(c, loginInfo);
});

app.put('/oauth/bindUser', async (c) => {
	const loginInfo = await oauthService.bindUser(c, await c.req.json());
	return loginResponse(c, loginInfo);
})
