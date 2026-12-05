import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HF_SPACE_ENDPOINT,
  importOnlineVideo,
  isHfSpaceEndpoint,
  resolverCandidates,
} from '../src/engine/media/onlineVideo'
import {
  decodeSpaceForward,
  encodeHfSpaceRerun,
  encodeHfSpaceInitialRerun,
  isSpaceMediaUrl,
} from '../src/engine/media/hfSpace'

const TEXT_ID = '$$WIDGET_ID-test-text-None'
const BUTTON_ID = '$$WIDGET_ID-test-button-None'
const MEDIA_PATH = '/_stcore/media/space-download.mp4'

function varint(value: number): number[] {
  const bytes: number[] = []
  let rest = value
  do {
    let byte = rest % 128
    rest = Math.floor(rest / 128)
    if (rest) byte |= 128
    bytes.push(byte)
  } while (rest)
  return bytes
}

function lengthField(field: number, payload: number[] | Uint8Array): number[] {
  const bytes = payload instanceof Uint8Array ? [...payload] : payload
  return [...varint(field * 8 + 2), ...varint(bytes.length), ...bytes]
}

function textField(field: number, value: string): number[] {
  return lengthField(field, [...new TextEncoder().encode(value)])
}

function concat(...parts: Array<number[] | Uint8Array>): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function textInputFrame(id = TEXT_ID): Uint8Array {
  return concat(lengthField(5, lengthField(3, lengthField(24, textField(1, id)))))
}

function buttonFrame(id = BUTTON_ID): Uint8Array {
  return concat(lengthField(5, lengthField(3, lengthField(19, textField(1, id)))))
}

function videoFrame(url: string): Uint8Array {
  return concat(lengthField(5, lengthField(3, lengthField(14, textField(6, url)))))
}

function exceptionFrame(type: string, message: string): Uint8Array {
  return concat(lengthField(5, lengthField(3, lengthField(8, [...textField(1, type), ...textField(2, message)]))))
}

type Listener = (event: unknown) => void

class FakeSpaceSocket {
  static readonly OPEN = 1
  static instances: FakeSpaceSocket[] = []
  binaryType = 'arraybuffer'
  readyState = 0
  sent: Uint8Array[] = []
  private listeners = new Map<string, Listener[]>()
  private action: (socket: FakeSpaceSocket) => void

  constructor(_url: string, action?: (socket: FakeSpaceSocket) => void) {
    this.action = action ?? (socket => {
      if (socket.sent.length === 1) socket.emit(textInputFrame(), videoFrame('https://www.youtube.com/embed/abc123XYZ_-'))
      else if (socket.sent.length === 2) socket.emit(buttonFrame())
      else if (socket.sent.length === 3) socket.emit(videoFrame(MEDIA_PATH))
    })
    FakeSpaceSocket.instances.push(this)
    setTimeout(() => {
      this.readyState = FakeSpaceSocket.OPEN
      this.emitEvent('open', {})
    }, 0)
  }

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  send(data: Uint8Array): void {
    this.sent.push(data)
    this.action(this)
  }

  emit(...frames: Uint8Array[]): void {
    for (const frame of frames) this.emitEvent('message', { data: frame })
  }

  emitEvent(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  close(): void {
    this.readyState = 3
  }
}

function installSpaceSocket(action?: (socket: FakeSpaceSocket) => void) {
  const original = globalThis.WebSocket
  FakeSpaceSocket.instances = []
  Object.defineProperty(globalThis, 'WebSocket', {
    value: class extends FakeSpaceSocket {
      constructor(url: string) { super(url, action) }
    },
    configurable: true,
    writable: true,
  })
  return () => {
    Object.defineProperty(globalThis, 'WebSocket', { value: original, configurable: true, writable: true })
  }
}

function mockFetch(handler: (call: { url: string; init?: RequestInit }) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return { calls, restore: () => { globalThis.fetch = original } }
}

function videoResponse(bytes = 7) {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(bytes) },
  })
}

test('the Hugging Face Space address is a first-class import route', () => {
  assert.equal(isHfSpaceEndpoint(HF_SPACE_ENDPOINT), true)
  assert.equal(isHfSpaceEndpoint(' https://huggingface.co/spaces/devmiles/Youtube_video_downloader/ '), true)
  assert.equal(isHfSpaceEndpoint('https://resolver.example'), false)
  assert.deepEqual(resolverCandidates(HF_SPACE_ENDPOINT), [])
})

test('the minimal Streamlit message encoder and decoder round-trip the needed fields', () => {
  const initial = encodeHfSpaceInitialRerun()
  const rerun = encodeHfSpaceRerun(TEXT_ID, 'https://www.youtube.com/watch?v=abc123XYZ_-', BUTTON_ID)
  assert.equal(initial.length > 0, true)
  assert.match(Buffer.from(rerun).toString('utf8'), /WIDGET_ID-test-text/)
  assert.match(Buffer.from(rerun).toString('utf8'), /watch\?v=abc123XYZ_-/)
  assert.match(Buffer.from(rerun).toString('utf8'), /WIDGET_ID-test-button/)

  const decoded = decodeSpaceForward(concat(
    textInputFrame(),
    buttonFrame(),
    videoFrame('https://www.youtube.com/embed/abc123XYZ_-'),
    videoFrame(MEDIA_PATH),
    exceptionFrame('URLError', 'SSL failure'),
    new Uint8Array([48, 0]),
  ))
  assert.deepEqual(decoded.textIds, [TEXT_ID])
  assert.deepEqual(decoded.buttonIds, [BUTTON_ID])
  assert.deepEqual(decoded.mediaUrls, ['https://www.youtube.com/embed/abc123XYZ_-', MEDIA_PATH])
  assert.deepEqual(decoded.exceptions, ['URLError: SSL failure'])
  assert.equal(decoded.finished, true)
  assert.equal(isSpaceMediaUrl(MEDIA_PATH), true)
  assert.equal(isSpaceMediaUrl('https://www.youtube.com/embed/abc123XYZ_-'), false)
})

test('selecting the Space downloads real bytes without contacting Cobalt', async () => {
  const restoreSocket = installSpaceSocket()
  const spaceBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7])
  const { calls, restore } = mockFetch(() => new Response(spaceBytes, {
    status: 200, headers: { 'Content-Type': 'video/mp4' },
  }))
  try {
    const statuses: string[] = []
    const result = await importOnlineVideo({
      url: 'https://www.youtube.com/watch?v=abc123XYZ_-',
      settings: { resolverEndpoint: HF_SPACE_ENDPOINT },
      onStatus: message => statuses.push(message),
    })
    assert.equal(result.file.size, spaceBytes.length)
    assert.equal(result.file.type, 'video/mp4')
    assert.equal(result.source, 'youtube')
    assert.equal(calls.some(call => call.init?.method === 'POST'), false)
    assert.equal(calls[0]?.url, `https://devmiles-youtube-video-downloader.hf.space${MEDIA_PATH}`)
    assert.ok(statuses.some(message => /Hugging Face Space/.test(message)))
    assert.equal(FakeSpaceSocket.instances[0]?.sent.length, 3)
  } finally {
    restore()
    restoreSocket()
  }
})

test('automatic import falls back to the Space when every resolver reports a long video', async () => {
  const restoreSocket = installSpaceSocket()
  const { calls, restore } = mockFetch(call => {
    if (call.init?.method === 'POST') {
      return new Response(JSON.stringify({
        status: 'error',
        error: { code: 'error.api.content.video.too.long', context: { limit: 3600 } },
      }), { status: 400, headers: { 'Content-Type': 'application/json' } })
    }
    return videoResponse(9)
  })
  try {
    const statuses: string[] = []
    const result = await importOnlineVideo({
      url: 'https://youtu.be/abc123XYZ_-',
      onStatus: message => statuses.push(message),
    })
    assert.equal(result.file.size, 9)
    assert.ok(statuses.some(message => /too long/.test(message) && /60 minutes/.test(message)))
    assert.ok(statuses.some(message => /trying the Hugging Face Space/i.test(message)))
    assert.equal(calls.filter(call => call.init?.method === 'POST').length, 4)
  } finally {
    restore()
    restoreSocket()
  }
})

test('Space-side failures are reported instead of becoming a fake video', async () => {
  const restoreSocket = installSpaceSocket(socket => {
    if (socket.sent.length === 1) socket.emit(textInputFrame())
    else if (socket.sent.length === 2) socket.emit(buttonFrame())
    else if (socket.sent.length === 3) socket.emit(exceptionFrame('URLError', 'SSL EOF'))
  })
  const { calls, restore } = mockFetch(() => videoResponse())
  try {
    await assert.rejects(
      importOnlineVideo({
        url: 'https://youtu.be/abc123XYZ_-',
        settings: { resolverEndpoint: HF_SPACE_ENDPOINT },
      }),
      /Hugging Face Space could not download that video: URLError: SSL EOF/,
    )
    assert.equal(calls.length, 0)
  } finally {
    restore()
    restoreSocket()
  }
})
