import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
import app from '../../src/hono/webs'

const actual = app.routes.map(route => route.method.toUpperCase() + ' ' + route.path)

test('the Worker still registers every existing method and path, including site extensions', () => {
  // Union of f313f7b (site) and 7b1db17 (mail). Additions are fine, removals require review.
  const baseline = readFileSync(new URL('./routes.txt', import.meta.url), 'utf8').trim().split(/\r?\n/)
  expect(baseline.filter(route => !actual.includes(route))).toEqual([])
})

test('static frontend requests have matching Worker routes', () => {
  const dir = new URL('../../../mail-vue/src/request/', import.meta.url)
  const requests = []
  for (const file of readdirSync(dir).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(new URL(file, dir), 'utf8')
    for (const [, method, path] of source.matchAll(/\bhttp\.(get|post|put|patch|delete)\(\s*['"]([^'"?]+)['"?]/g)) {
      requests.push(method.toUpperCase() + ' ' + path)
    }
  }
  // The message request chooses its endpoint in a ternary expression.
  requests.push('GET /email/message', 'GET /allEmail/message')
  expect(requests).toContain('GET /email/list')
  expect(requests.filter(route => !actual.includes(route))).toEqual([])
})
