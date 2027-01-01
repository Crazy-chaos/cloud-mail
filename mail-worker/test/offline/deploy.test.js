import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

test('the production renderer includes the MailHub binding and SQLite migration', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'mail-render-'))
  const output = join(cwd, 'wrangler.generated.toml')
  try {
    // Run the real deploy renderer without loading the local .env or deploying a Worker.
    const renderer = fileURLToPath(new URL('../../scripts/render-wrangler.mjs', import.meta.url))
    execFileSync(process.execPath, [renderer], {
      cwd,
      env: {
        ADMIN: 'admin@example.test', JWT_SECRET: 'offline',
        D1_DATABASE_ID: 'offline', KV_NAMESPACE_ID: 'offline', R2_BUCKET_NAME: 'offline',
      },
    })
    const rendered = readFileSync(output, 'utf8')
    expect(rendered).toContain('[[durable_objects.bindings]]\nname = "ws"\nclass_name = "MailHub"')
    expect(rendered).toContain('[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["MailHub"]')
  } finally {
    if (existsSync(output)) unlinkSync(output)
    rmdirSync(cwd)
  }
})
