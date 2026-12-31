// Run with pnpm exec vitest run --config test/offline.config.mjs from mail-worker.
// Do not load Wrangler, Cloudflare credentials or the Workers test pool.
export default {
  test: {
    environment: 'node',
    include: ['test/offline/*.test.js'],
  },
}
