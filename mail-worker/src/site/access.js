// Keep the main site's route prefixes separate from upstream mail permissions.
export const publicPaths = ['/blog/list', '/blog/detail', '/blog/rss', '/tools'];

const blog = ['/blog/post', '/blog/admin', '/blog/upload'];
const tools = ['/admin/tools', '/admin/categories', '/admin/tags'];
export const requiredPaths = [...blog, ...tools];

export const permissionPaths = {
	'blog:manage': blog,
	'blog:manage_group': blog,
	'blog:manage_own': blog,
	'tools:manage': tools,
	'tools:manage_own': ['/admin/tools']
};
