// 13.12.2026: the review of the e-mail incident could not be posted - the workflow did not offer the service.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

test('every service on the page can be chosen in the "Status update" workflow', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/status-update.yml', import.meta.url), 'utf8')
  const options = yml.match(/slug:[\s\S]*?options: \[([^\]]*)\]/)[1].split(',').map((s) => s.trim())
  const cfg = JSON.parse(fs.readFileSync(new URL('../statuspage.json', import.meta.url), 'utf8'))
  assert.deepEqual(options.sort(), Object.keys(cfg.components).sort())
})
