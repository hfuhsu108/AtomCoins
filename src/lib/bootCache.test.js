import { test } from 'node:test'
import assert from 'node:assert/strict'
import { usableSnapshot } from './bootCache.js'

const record = { uid: 'a', data: { accounts: [{ id: '1' }] } }

test('快照屬於上次登入的帳號才可顯示', () => {
  assert.equal(usableSnapshot(record, 'a'), record)
  assert.equal(usableSnapshot(record, 'b'), null)
})

test('沒有帳號紀錄、沒有快照、快照缺資料時都不顯示', () => {
  assert.equal(usableSnapshot(record, null), null)
  assert.equal(usableSnapshot(undefined, 'a'), null)
  assert.equal(usableSnapshot({ uid: 'a' }, 'a'), null)
  assert.equal(usableSnapshot({ data: {} }, undefined), null)
})
