import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyVideoLink,
  DEFAULT_RESOLVER_ENDPOINT,
  importOnlineVideo,
  KNOWN_RESOLVERS,
  MAX_REMOTE_BYTES,
  parseResolverDirectory,
  resolverCandidates,
} from '../src/engine/media/onlineVideo'

type FetchCall = { url: string; init?: RequestInit }

function mockFetch(handler: (call: FetchCall) => Response | Promise<Response>) {
  const calls: FetchCall[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return { calls, restore: () => { globalThis.fetch = original } }
}

function videoResponse(contentType = 'video/mp4', length = 3) {
  return new Response(new Uint8Array(length), {
    status: 200,
    headers: { 'Content-Type': contentType, 'Content-Length': String(length) },
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function cobaltInfo(sitekey = '') {
  return jsonResponse({ cobalt: { turnstileSitekey: sitekey } })
}

test('classifyVideoLink accepts YouTube shapes and direct video links only', () => {
  assert.deepEqual(classifyVideoLink('https://youtu.be/abc123XYZ_-'), {
    kind: 'youtube', id: 'abc123XYZ_-', canonical: 'https://www.youtube.com/watch?v=abc123XYZ_-',
  })
  assert.equal(classifyVideoLink('https://www.youtube.com/shorts/abc123XYZ_-').kind, 'youtube')
  assert.equal(classifyVideoLink('https://cdn.example.com/files/clip.webm').kind, 'direct')
  assert.throws(() => classifyVideoLink('not a link'), /valid video link/)
  assert.throws(() => classifyVideoLink('file:///C:/video.mp4'), /http/)
  assert.throws(() => classifyVideoLink('https://cdn.example.com/live/stream.m3u8'), /HLS/)
})

test('automatic settings expand to every public resolver and retire old defaults', () => {
  const automatic = KNOWN_RESOLVERS.map(resolver => resolver.endpoint)
  assert.equal(DEFAULT_RESOLVER_ENDPOINT, 'auto')
  assert.equal(KNOWN_RESOLVERS[0]?.sitekey, '')
  assert.equal(KNOWN_RESOLVERS[1]?.sitekey, '')
  assert.deepEqual(resolverCandidates(DEFAULT_RESOLVER_ENDPOINT), automatic)
  assert.deepEqual(resolverCandidates(''), automatic)
  assert.deepEqual(resolverCandidates('https://api.cobalt.tools'), automatic)
  assert.deepEqual(resolverCandidates('https://cobalt.tools/'), automatic)
  assert.deepEqual(resolverCandidates('http://localhost:8787'), automatic)
  assert.deepEqual(resolverCandidates('https://resolver.example/'), ['https://resolver.example'])
})

test('YouTube import sends a Cobalt v11 body and downloads actual bytes', async () => {
  const { calls, restore } = mockFetch(call => call.init?.method === 'POST'
    ? jsonResponse({ url: 'https://cdn.example.com/media/clip.mp4' })
    : videoResponse())
  try {
    const statuses: string[] = []
    const result = await importOnlineVideo({
      url: 'https://www.youtube.com/watch?v=abc123XYZ_-',
      onStatus: message => statuses.push(message),
    })
    assert.equal(result.source, 'youtube')
    assert.equal(result.id, 'abc123XYZ_-')
    assert.equal(result.file.name, 'youtube-abc123XYZ_-.mp4')
    assert.equal(result.file.size, 3)
    assert.equal(result.file.type, 'video/mp4')
    assert.equal(calls[0]?.url, KNOWN_RESOLVERS[0]?.endpoint)
    assert.equal(calls[0]?.init?.method, 'POST')
    assert.equal((calls[0]?.init?.headers as Record<string, string>)?.Authorization, undefined)
    const body = JSON.parse(String(calls[0]?.init?.body))
    assert.equal(body.url, 'https://www.youtube.com/watch?v=abc123XYZ_-')
    assert.equal(body.videoQuality, '360')
    assert.equal(body.downloadMode, 'auto')
    assert.equal(body.youtubeVideoCodec, 'h264')
    assert.equal(body.youtubeVideoContainer, 'mp4')
    assert.equal(body.alwaysProxy, true)
    assert.equal(body.tunnel, undefined)
    assert.equal(calls[1]?.url, 'https://cdn.example.com/media/clip.mp4')
    assert.ok(statuses.some(message => /online video resolver/.test(message)))
    assert.ok(statuses.some(message => /Downloading video/.test(message)))
  } finally {
    restore()
  }
})

test('a Cobalt failure falls back to the next public resolver', async () => {
  let posts = 0
  const { calls, restore } = mockFetch(call => {
    if (call.init?.method === 'POST') {
      posts += 1
      return posts === 1
        ? jsonResponse({ status: 'error', error: { code: 'error.api.youtube.login' } }, 400)
        : jsonResponse({ url: 'https://cdn.example.com/media/fallback.mp4' })
    }
    return KNOWN_RESOLVERS.some(resolver => resolver.endpoint === call.url) ? cobaltInfo() : videoResponse()
  })
  try {
    const statuses: string[] = []
    const result = await importOnlineVideo({
      url: 'https://youtu.be/abc123XYZ_-',
      onStatus: message => statuses.push(message),
    })
    assert.equal(posts, 2)
    assert.equal(calls[0]?.url, KNOWN_RESOLVERS[0]?.endpoint)
    assert.equal(calls[1]?.url, KNOWN_RESOLVERS[1]?.endpoint)
    assert.equal(result.file.name, 'youtube-abc123XYZ_-.mp4')
    assert.equal(result.file.size, 3)
    assert.ok(statuses.some(message => /resolver 2 of 4/.test(message)))
  } finally {
    restore()
  }
})

test('a legacy resolver setting is migrated to the automatic list', async () => {
  const { calls, restore } = mockFetch(call => call.init?.method === 'POST'
    ? jsonResponse({ url: 'https://cdn.example.com/media/clip.mp4' })
    : videoResponse())
  try {
    await importOnlineVideo({
      url: 'https://youtu.be/abc123XYZ_-',
      settings: { resolverEndpoint: 'https://api.cobalt.tools' },
    })
    assert.equal(calls[0]?.url, KNOWN_RESOLVERS[0]?.endpoint)
  } finally {
    restore()
  }
})

test('a custom resolver address is discovered before the request and used as-is', async () => {
  const { calls, restore } = mockFetch(call => {
    if (call.init?.method === 'POST') return jsonResponse({ url: 'https://cdn.example.com/media/clip.mp4' })
    return call.url === 'https://resolver.example' ? cobaltInfo('0x4AAAAAAAAAAAAAAAAAAAAA') : videoResponse()
  })
  try {
    await importOnlineVideo({
      url: 'https://youtu.be/abc123XYZ_-',
      settings: { resolverEndpoint: 'https://resolver.example' },
    })
    assert.deepEqual(calls.map(call => call.url), [
      'https://resolver.example',
      'https://resolver.example',
      'https://cdn.example.com/media/clip.mp4',
    ])
    assert.deepEqual(calls.map(call => call.init?.method), [undefined, 'POST', undefined])
    const discoveryHeaders = calls[0]?.init?.headers as Record<string, string> | undefined
    assert.equal(discoveryHeaders?.Accept, 'application/json')
  } finally {
    restore()
  }
})

test('Cobalt error codes become clear messages instead of a bare status', async () => {
  const { restore } = mockFetch(call => call.init?.method === 'POST'
    ? jsonResponse({ status: 'error', error: { code: 'error.api.auth.jwt.missing' } }, 400)
    : cobaltInfo())
  try {
    await assert.rejects(
      importOnlineVideo({
        url: 'https://youtu.be/abc123XYZ_-',
        settings: { resolverEndpoint: 'https://resolver.example' },
      }),
      /browser check did not complete/,
    )
  } finally {
    restore()
  }
})

test('a resolver picker result and an API key are handled without a local helper', async () => {
  const { calls, restore } = mockFetch(call => call.init?.method === 'POST'
    ? jsonResponse({ picker: [{ url: 'https://cdn.example.com/choice.webm' }] })
    : videoResponse('video/webm'))
  try {
    const result = await importOnlineVideo({
      url: 'https://youtu.be/abc123XYZ_-',
      settings: { apiKey: 'test-key' },
    })
    assert.equal(result.file.name, 'youtube-abc123XYZ_-.webm')
    assert.equal(result.file.type, 'video/webm')
    const headers = calls[0]?.init?.headers as Record<string, string> | undefined
    assert.equal(headers?.Authorization, 'Api-Key test-key')
    assert.equal(calls[1]?.url, 'https://cdn.example.com/choice.webm')
  } finally {
    restore()
  }
})

test('direct video links are fetched by the browser without contacting a resolver', async () => {
  const { calls, restore } = mockFetch(() => videoResponse())
  try {
    const result = await importOnlineVideo({ url: 'https://cdn.example.com/clips/my%20clip.webm' })
    assert.equal(result.source, 'direct')
    assert.equal(result.file.name, 'my_clip.webm')
    assert.equal(result.file.size, 3)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.url, 'https://cdn.example.com/clips/my%20clip.webm')
  } finally {
    restore()
  }
})

test('a configured CORS proxy receives the encoded source URL', async () => {
  const { calls, restore } = mockFetch(() => videoResponse())
  try {
    await importOnlineVideo({
      url: 'https://cdn.example.com/clips/clip.mp4',
      settings: { proxyEndpoint: 'https://proxy.example/fetch?destination={url}' },
    })
    assert.equal(
      calls[0]?.url,
      `https://proxy.example/fetch?destination=${encodeURIComponent('https://cdn.example.com/clips/clip.mp4')}`,
    )
  } finally {
    restore()
  }
})

test('a webpage response is rejected instead of becoming a fake video', async () => {
  const { restore } = mockFetch(() => new Response('<html>not a video</html>', {
    status: 200, headers: { 'Content-Type': 'text/html' },
  }))
  try {
    await assert.rejects(
      importOnlineVideo({ url: 'https://example.com/video-page' }),
      /webpage, not a video/,
    )
  } finally {
    restore()
  }
})

test('a JSON proxy response is rejected instead of being saved as a fake MP4', async () => {
  const { restore } = mockFetch(() => new Response(JSON.stringify({ error: 'blocked' }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  }))
  try {
    await assert.rejects(
      importOnlineVideo({ url: 'https://cdn.example.com/clip.mp4' }),
      /document instead of video bytes|webpage, not a video/,
    )
  } finally {
    restore()
  }
})

test('oversized sources fail before bytes are buffered', async () => {
  const { restore } = mockFetch(() => new Response(null, {
    status: 200, headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(MAX_REMOTE_BYTES + 1) },
  }))
  try {
    await assert.rejects(
      importOnlineVideo({ url: 'https://cdn.example.com/huge.mp4' }),
      /larger than the 450 MB/,
    )
  } finally {
    restore()
  }
})

test('resolver errors and cancellation are reported honestly', async () => {
  const failure = mockFetch(() => jsonResponse({ error: 'That video is private.' }, 400))
  try {
    await assert.rejects(
      importOnlineVideo({ url: 'https://youtu.be/abc123XYZ_-' }),
      /That video is private/,
    )
  } finally {
    failure.restore()
  }

  const cancelled = new AbortController()
  cancelled.abort()
  const abortMock = mockFetch(() => jsonResponse({ url: 'https://cdn.example.com/clip.mp4' }))
  try {
    await assert.rejects(
      importOnlineVideo({ url: 'https://youtu.be/abc123XYZ_-', signal: cancelled.signal }),
      error => error instanceof DOMException && error.name === 'AbortError',
    )
    assert.equal(abortMock.calls.length, 0)
  } finally {
    abortMock.restore()
  }
})

test('the public resolver directory parser keeps only open, online YouTube instances', () => {
  const payload = {
    type: 'data',
    data: {
      instances: [
        { api: 'open-a.example', protocol: 'https', online: true, turnstile: false, scorePct: 70, tests: { youtube: { status: true } } },
        { api: 'open-b.example', protocol: 'https', online: true, turnstile: false, scorePct: 90, tests: { youtube: { status: true } } },
        { api: 'protected.example', protocol: 'https', online: true, turnstile: true, scorePct: 100, tests: { youtube: { status: true } } },
        { api: 'offline.example', protocol: 'https', online: false, turnstile: false, scorePct: 99, tests: { youtube: { status: true } } },
        { api: 'no-youtube.example', protocol: 'https', online: true, turnstile: false, scorePct: 99, tests: { youtube: { status: false } } },
        { api: 'open-b.example', protocol: 'https', online: true, turnstile: false, scorePct: 90, tests: { youtube: { status: true } } },
      ],
    },
  }
  const html = `<script>kit.start(app, element, { data: [null, ${JSON.stringify(payload)}, null] })</script>`
  assert.deepEqual(parseResolverDirectory(html), ['https://open-b.example', 'https://open-a.example'])
  assert.deepEqual(parseResolverDirectory('<html>no data</html>'), [])
  assert.deepEqual(parseResolverDirectory('data: [null, {broken'), [])
})

test('automatic imports try live open resolvers before protected ones', async () => {
  const payload = {
    type: 'data',
    data: {
      instances: [
        { api: 'open-b.example', protocol: 'https', online: true, turnstile: false, scorePct: 90, tests: { youtube: { status: true } } },
        { api: 'protected.example', protocol: 'https', online: true, turnstile: true, scorePct: 100, tests: { youtube: { status: true } } },
      ],
    },
  }
  const html = `<script>kit.start(app, element, { data: [null, ${JSON.stringify(payload)}, null] })</script>`
  const { calls, restore } = mockFetch(call => {
    if (call.url === 'https://cobalt.directory') {
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } })
    }
    if (call.init?.method === 'POST') {
      return call.url === 'https://open-b.example'
        ? jsonResponse({ url: 'https://cdn.example.com/discovered.mp4' })
        : jsonResponse({ status: 'error', error: { code: 'error.api.unreachable' } }, 400)
    }
    if (call.url === 'https://open-b.example') return cobaltInfo()
    return videoResponse()
  })
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true })
  try {
    const statuses: string[] = []
    const result = await importOnlineVideo({
      url: 'https://www.youtube.com/watch?v=abc123XYZ_-',
      onStatus: message => statuses.push(message),
    })
    assert.equal(result.file.size, 3)
    assert.equal(calls[0]?.url, 'https://cobalt.directory')
    assert.deepEqual(calls.filter(call => call.init?.method === 'POST').map(call => call.url), ['https://open-b.example'])
    assert.ok(statuses.some(message => /public resolver list/.test(message)))
  } finally {
    delete (globalThis as Record<string, unknown>).window
    restore()
  }
})

test('a tunnel with an empty stream falls back to the buffered file bytes', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const tunnel = {
    ok: true,
    status: 200,
    headers: new Headers({ 'Content-Type': 'video/mp4' }),
    body: {
      getReader: () => ({ read: async () => ({ done: true, value: undefined }), releaseLock: () => {} }),
    },
    arrayBuffer: async () => bytes.buffer,
  } as unknown as Response
  const { restore } = mockFetch(call => call.init?.method === 'POST'
    ? jsonResponse({ url: 'https://cdn.example.com/tunnel' })
    : tunnel)
  try {
    const result = await importOnlineVideo({ url: 'https://youtu.be/abc123XYZ_-' })
    assert.equal(result.file.size, 4)
    assert.equal(result.file.type, 'video/mp4')
  } finally {
    restore()
  }
})
