import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatCountdown,
  isProjectExpired,
  remainingSeconds,
} from '../src/projectExpiry.ts'

test('the countdown starts from the completion deadline, not from upload time', () => {
  const expiresAt = 1_800_000_000
  assert.equal(remainingSeconds(expiresAt, (expiresAt - 1800) * 1000), 1800)
  assert.equal(remainingSeconds(expiresAt, (expiresAt - 59) * 1000), 59)
})

test('the countdown never goes below zero and a passed deadline is expired', () => {
  const expiresAt = 1000
  assert.equal(remainingSeconds(expiresAt, 2_000_000), 0)
  assert.equal(isProjectExpired(expiresAt, 1_001_000), true)
  assert.equal(isProjectExpired(expiresAt, 999_000), false)
})

test('projects without a deadline are not treated as expired', () => {
  assert.equal(remainingSeconds(undefined), null)
  assert.equal(remainingSeconds(null), null)
  assert.equal(isProjectExpired(undefined), false)
})

test('the countdown is formatted as minutes and seconds', () => {
  assert.equal(formatCountdown(1800), '30:00')
  assert.equal(formatCountdown(59), '00:59')
  assert.equal(formatCountdown(5), '00:05')
  assert.equal(formatCountdown(0), '00:00')
  assert.equal(formatCountdown(-4), '00:00')
})
