import assert from 'node:assert/strict'
import test from 'node:test'
import { postFormWithProgress, UploadError } from '../src/engine/server/upload'

type ProgressEventLike = { lengthComputable: boolean; loaded: number; total: number }

class FakeXHR {
  static last: FakeXHR | null = null
  upload: { onprogress?: (event: ProgressEventLike) => void } = {}
  status = 0
  responseText = ''
  method = ''
  url = ''
  headers: Record<string, string> = {}
  sentBody: unknown = null
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  ontimeout?: () => void

  constructor() {
    FakeXHR.last = this
  }

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }

  send(body: unknown) {
    this.sentBody = body
  }

  abort() {
    this.onabort?.()
  }
}

function withFakeXhr(run: () => Promise<void>): () => Promise<void> {
  return async () => {
    const original = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest
    ;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR
    try {
      await run()
    } finally {
      ;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = original
      FakeXHR.last = null
    }
  }
}

test('upload reports real byte progress and resolves the JSON response', withFakeXhr(async () => {
  const seen: number[] = []
  const promise = postFormWithProgress<{ id: string }>('http://api/jobs', new FormData(), 'token-1', {
    onProgress: progress => seen.push(progress.fraction),
  })
  const xhr = FakeXHR.last
  assert.ok(xhr)
  assert.equal(xhr.method, 'POST')
  assert.equal(xhr.url, 'http://api/jobs')
  assert.equal(xhr.headers.Authorization, 'Bearer token-1')

  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 })
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 80, total: 100 })
  // Events without a total size must not invent a fraction.
  xhr.upload.onprogress?.({ lengthComputable: false, loaded: 90, total: 0 })

  xhr.status = 200
  xhr.responseText = '{"id":"job-1"}'
  xhr.onload?.()

  assert.deepEqual(await promise, { id: 'job-1' })
  assert.deepEqual(seen, [0.25, 0.8])
}))

test('upload surfaces the server detail message with its status', withFakeXhr(async () => {
  const promise = postFormWithProgress('http://api/jobs', new FormData(), 'token-2')
  const xhr = FakeXHR.last
  assert.ok(xhr)
  xhr.status = 429
  xhr.responseText = '{"detail":"The processing queue is full."}'
  xhr.onload?.()

  await assert.rejects(promise, (reason: unknown) => {
    assert.ok(reason instanceof UploadError)
    assert.equal(reason.status, 429)
    assert.equal(reason.message, 'The processing queue is full.')
    return true
  })
}))

test('aborting the signal cancels the upload', withFakeXhr(async () => {
  const controller = new AbortController()
  const promise = postFormWithProgress('http://api/jobs', new FormData(), 'token-3', { signal: controller.signal })
  controller.abort()
  await assert.rejects(promise, (reason: unknown) => {
    assert.ok(reason instanceof Error)
    assert.equal(reason.name, 'AbortError')
    return true
  })
}))

test('an already-aborted signal never opens a request', withFakeXhr(async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    postFormWithProgress('http://api/jobs', new FormData(), 'token-4', { signal: controller.signal }),
    (reason: unknown) => reason instanceof Error && reason.name === 'AbortError',
  )
  assert.equal(FakeXHR.last, null)
}))
