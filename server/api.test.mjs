// node --test server/api.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, openDb, MAX_BODY } from './api.mjs'

test('stores a take once, rejects bad and oversized ones, exposes no reads', async () => {
  const db = openDb(':memory:')
  const server = createServer(db, ':memory:').listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const post = (body) => fetch(`${url}/api/takes`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
  const take = { id: 'take-0001', device: 'device-01', createdAt: 1, pieceId: 'p', mode: 'wait', notes: [], events: [], judgements: [] }
  try {
    assert.equal((await post(take)).status, 204)
    assert.equal((await post(take)).status, 204)
    assert.equal(db.prepare('SELECT count(*) AS n FROM takes').get().n, 1)
    assert.equal((await post({ ...take, id: 'x' })).status, 400)
    assert.equal((await post({ ...take, id: 'take-0002', events: null })).status, 400)
    assert.equal((await post('{nope')).status, 400)
    assert.equal((await post('x'.repeat(MAX_BODY + 1))).status, 413)
    assert.equal((await fetch(`${url}/api/takes`)).status, 404)
    assert.equal((await fetch(`${url}/api/health`)).status, 200)
  } finally {
    server.close()
  }
})
