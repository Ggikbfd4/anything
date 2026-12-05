import assert from 'node:assert/strict'
import test from 'node:test'
import { oauthStartUrl, readOAuthCallback } from '../src/engine/auth/oauth'

test('oauth callback reads the token and provider from the fragment', () => {
  assert.deepEqual(readOAuthCallback('#oauth_token=abc123&oauth_provider=google'), {
    status: 'token',
    token: 'abc123',
    provider: 'google',
  })
  // A retired provider is no longer recognised; the token is still usable.
  assert.deepEqual(readOAuthCallback('oauth_token=xyz&oauth_provider=retired'), {
    status: 'token',
    token: 'xyz',
    provider: null,
  })
})

test('oauth callback decodes provider errors', () => {
  assert.deepEqual(readOAuthCallback('#oauth_error=Sign-in%20was%20cancelled.'), {
    status: 'error',
    message: 'Sign-in was cancelled.',
  })
})

test('oauth callback ignores unrelated or empty fragments', () => {
  assert.deepEqual(readOAuthCallback(''), { status: 'none' })
  assert.deepEqual(readOAuthCallback('#section-2'), { status: 'none' })
})

test('oauth start URL points at the configured API', () => {
  assert.equal(oauthStartUrl('google', 'http://localhost:8000/'), 'http://localhost:8000/api/auth/oauth/google/start')
})
