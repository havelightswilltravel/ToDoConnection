import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchAllTasks } from '../src/lib/batch.ts'
import { graphResult, retryGraph } from '../src/lib/graphResponse.ts'

test('accepted mail and no-content replies need no JSON', async () => {
  assert.equal(await graphResult('/me/sendMail', new Response(null, { status: 202 })), undefined)
  assert.equal(await graphResult('/me/tasks/1', new Response(null, { status: 204 })), undefined)
  assert.deepEqual(await graphResult('/me', Response.json({ id: 1 })), { id: 1 })
})

test('service failures retry reads, without duplicating creates or mail', () => {
  assert.equal(retryGraph('/me/sendMail', 'POST', 503), false)
  assert.equal(retryGraph('/me/events', 'POST', 503), false)
  assert.equal(retryGraph('/me', 'GET', 503), true)
  assert.equal(retryGraph('/$batch', 'POST', 504), true)
  assert.equal(retryGraph('/me/events', 'POST', 429), true)
})

const lists = [{ id: 'a' }, { id: 'b' }]
const ok = { id: '0', status: 200, body: { value: ['task'] } }
test('rejects missing, repeated and unknown batch IDs', async () => {
  for (const responses of [[ok], [ok, ok], [ok, { ...ok, id: '2' }]]) {
    await assert.rejects(fetchAllTasks(async () => ({ responses }), lists, () => null), /incomplete/)
  }
})

test('only throttled lists retry, even when responses arrive out of order', async () => {
  const delays = []
  const requests = []
  const call = async (_, init) => {
    requests.push(JSON.parse(init.body).requests.map((r) => r.url))
    return { responses: requests.length === 1 ? [{ id: '1', status: 429, headers: { 'retry-after': '3' } }, ok] : [ok] }
  }
  const tasks = await fetchAllTasks(call, lists, (id) => id, async (ms) => delays.push(ms))
  assert.deepEqual(tasks, ['a', 'b'])
  assert.deepEqual(delays, [3000])
  assert.deepEqual(requests[1], ['/me/todo/lists/b/tasks?$top=100'])
})
