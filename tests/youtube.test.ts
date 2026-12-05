import assert from 'node:assert/strict'
import test from 'node:test'
import { checkYouTubeHelper, fetchYouTubeVideo, parseYouTubeUrl } from '../src/engine/media/youtube'

test('parseYouTubeUrl accepts real YouTube link shapes and rejects other sites', () => {
  assert.deepEqual(parseYouTubeUrl('https://www.youtube.com/watch?v=abc123XYZ_-'), {
    id: 'abc123XYZ_-',
    canonical: 'https://www.youtube.com/watch?v=abc123XYZ_-',
  })
  assert.equal(parseYouTubeUrl('https://youtu.be/abc123XYZ_-').id, 'abc123XYZ_-')
  assert.equal(parseYouTubeUrl('https://www.youtube.com/shorts/abc123XYZ_-').id, 'abc123XYZ_-')
  assert.throws(() => parseYouTubeUrl('https://example.com/watch?v=abc123XYZ_-'), /not from YouTube/)
  assert.throws(() => parseYouTubeUrl('not a link'), /Paste a full YouTube link/)
})

test('fetchYouTubeVideo turns helper bytes into a real local File', async () => {
  const originalFetch = globalThis.fetch
  const seen: Array<{ url: string; init?: RequestInit }> = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init })
    if (String(input).endsWith('/fetch')) {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'Content-Type': 'video/mp4', 'X-Video-Id': 'abc123XYZ_-' },
      })
    }
    return new Response(JSON.stringify({ ok: true, version: '2026.01.01' }), { status: 200 })
  }) as typeof fetch

  try {
    const health = await checkYouTubeHelper('http://127.0.0.1:8787/')
    assert.equal(health.ok, true)
    assert.equal(health.version, '2026.01.01')

    const statuses: string[] = []
    const result = await fetchYouTubeVideo(
      'https://youtu.be/abc123XYZ_-',
      'http://127.0.0.1:8787',
      undefined,
      message => statuses.push(message),
    )
    assert.equal(result.file.name, 'youtube-abc123XYZ_-.mp4')
    assert.equal(result.file.size, 4)
    assert.equal(result.file.type, 'video/mp4')
    assert.ok(statuses.length > 0)
    assert.equal(seen[1]?.url, 'http://127.0.0.1:8787/fetch')
    assert.equal(JSON.parse(String(seen[1]?.init?.body)).url, 'https://www.youtube.com/watch?v=abc123XYZ_-')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('fetchYouTubeVideo surfaces helper errors instead of returning a fake video', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response(
    JSON.stringify({ error: 'The video is private.' }),
    { status: 400, headers: { 'Content-Type': 'application/json' } },
  )) as typeof fetch

  try {
    await assert.rejects(
      fetchYouTubeVideo('https://www.youtube.com/watch?v=abc123XYZ_-', 'http://127.0.0.1:8787'),
      /The video is private/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
