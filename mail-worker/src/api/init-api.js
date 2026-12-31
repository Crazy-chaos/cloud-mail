import app from '../hono/hono';
import settingService from '../service/setting-service';
import { t } from '../i18n/i18n';

const notice = c => c.text(t('autoInitNotice'));

// Support the existing deploy health check without replaying migrations on every deploy.
app.get('/init/:secret', async c => {
	if (!c.env.jwt_secret || c.req.param('secret') !== c.env.jwt_secret) return c.text('Forbidden', 403);
	await settingService.query(c);
	return c.text('success');
});
app.get('/init/*', notice);
app.get('/int/*', notice);
