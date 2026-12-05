/**
 * Browser client for the owner-suggested Hugging Face Space
 * `devmiles/Youtube_video_downloader`.
 *
 * The Space is a Streamlit 1.28 app. It has no REST download endpoint, so this
 * module speaks the small part of Streamlit's WebSocket protocol that is
 * needed to type a public YouTube URL into its text box, press its Download
 * button, and read either the resulting media URL or the Space's own error.
 * Nothing is invented here: if the Space's pytube backend fails, that exact
 * failure is returned to the caller and the importer tries its next route.
 *
 * Only protobuf wire-format helpers for these messages are included:
 * BackMsg (rerun_script), ClientState, WidgetStates/WidgetState, and the
 * ForwardMsg/Delta/Element fields for text input, button, video and exception.
 */

export const HF_SPACE_ID = 'devmiles/Youtube_video_downloader'
export const HF_SPACE_ORIGIN = 'https://devmiles-youtube-video-downloader.hf.space'
export const HF_SPACE_STREAM = 'wss://devmiles-youtube-video-downloader.hf.space/_stcore/stream'

const INITIAL_TIMEOUT_MS = 20_000
const CLICK_TIMEOUT_MS = 150_000

type PbField = { field: number; wire: number; number: number; bytes: Uint8Array }

type SpaceForward = {
  textIds: string[]
  buttonIds: string[]
  mediaUrls: string[]
  exceptions: string[]
  finished: boolean
}

/** Reads a protobuf varint; values here are small enough for JavaScript numbers. */
function readVarint(bytes: Uint8Array, offset: number): [number, number] {
  let value = 0
  let shift = 0
  let position = offset
  while (position < bytes.length && shift < 56) {
    const byte = bytes[position] ?? 0
    position += 1
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return [value, position]
    shift += 7
  }
  return [value, position]
}

function pbFields(bytes: Uint8Array): PbField[] {
  const fields: PbField[] = []
  let position = 0
  try {
    while (position < bytes.length) {
      const [key, keyEnd] = readVarint(bytes, position)
      position = keyEnd
      const field = Math.floor(key / 8)
      const wire = key % 8
      if (wire === 0) {
        const [value, end] = readVarint(bytes, position)
        position = end
        fields.push({ field, wire, number: value, bytes: new Uint8Array(0) })
      } else if (wire === 2) {
        const [length, start] = readVarint(bytes, position)
        position = start
        if (length < 0 || position + length > bytes.length) break
        fields.push({ field, wire, number: 0, bytes: bytes.slice(position, position + length) })
        position += length
      } else if (wire === 5) {
        fields.push({ field, wire, number: 0, bytes: bytes.slice(position, position + 4) })
        position += 4
      } else if (wire === 1) {
        fields.push({ field, wire, number: 0, bytes: bytes.slice(position, position + 8) })
        position += 8
      } else {
        break
      }
    }
  } catch {
    // A partial frame is ignored; the caller still sees the valid fields.
  }
  return fields
}

function firstString(bytes: Uint8Array, field: number): string {
  const found = pbFields(bytes).find(item => item.field === field && item.wire === 2)
  return found ? new TextDecoder().decode(found.bytes) : ''
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

function encodeVarint(value: number): Uint8Array {
  const bytes: number[] = []
  let remaining = Math.max(0, Math.floor(value))
  do {
    let byte = remaining % 128
    remaining = Math.floor(remaining / 128)
    if (remaining) byte |= 0x80
    bytes.push(byte)
  } while (remaining)
  return new Uint8Array(bytes)
}

function encodeTag(field: number, wire: number): Uint8Array {
  return encodeVarint(field * 8 + wire)
}

function encodeLength(field: number, payload: Uint8Array): Uint8Array {
  return concat(encodeTag(field, 2), encodeVarint(payload.length), payload)
}

function encodeText(field: number, value: string): Uint8Array {
  return encodeLength(field, new TextEncoder().encode(value))
}

function encodeBool(field: number, value: boolean): Uint8Array {
  return concat(encodeTag(field, 0), new Uint8Array([value ? 1 : 0]))
}

function widgetString(id: string, value: string): Uint8Array {
  return encodeLength(1, concat(encodeText(1, id), encodeText(6, value)))
}

function widgetTrigger(id: string): Uint8Array {
  return encodeLength(1, concat(encodeText(1, id), encodeBool(2, true)))
}

/** The first rerun starts the Space script without setting any widget. */
export function encodeHfSpaceInitialRerun(): Uint8Array {
  return encodeLength(11, encodeLength(2, new Uint8Array(0)))
}

/** Encodes a Streamlit BackMsg that reruns the Space with the given widgets. */
export function encodeHfSpaceRerun(textId: string, url: string, buttonId = ''): Uint8Array {
  const widgets = buttonId
    ? concat(widgetString(textId, url), widgetTrigger(buttonId))
    : widgetString(textId, url)
  const clientState = concat(encodeLength(2, widgets), encodeText(4, ''))
  return encodeLength(11, clientState)
}

/** Exported for tests: reads the Streamlit frames without touching the network. */
export function decodeSpaceForward(data: Uint8Array): SpaceForward {
  const result: SpaceForward = { textIds: [], buttonIds: [], mediaUrls: [], exceptions: [], finished: false }
  for (const message of pbFields(data)) {
    if (message.field === 6 && message.wire === 0) result.finished = true
    if (message.field !== 5 || message.wire !== 2) continue
    for (const delta of pbFields(message.bytes)) {
      if (delta.field !== 3 || delta.wire !== 2) continue
      for (const element of pbFields(delta.bytes)) {
        if (element.wire !== 2) continue
        if (element.field === 24 || element.field === 19) {
          const id = firstString(element.bytes, 1)
          if (!id) continue
          if (element.field === 24) result.textIds.push(id)
          else result.buttonIds.push(id)
        } else if (element.field === 14) {
          const url = firstString(element.bytes, 6)
          if (url) result.mediaUrls.push(url)
        } else if (element.field === 8) {
          const type = firstString(element.bytes, 1)
          const text = firstString(element.bytes, 2)
          result.exceptions.push([type, text].filter(Boolean).join(': ') || 'unknown Space error')
        }
      }
    }
  }
  return result
}

/** The Space first shows a YouTube embed preview; only a file URL is usable. */
export function isSpaceMediaUrl(url: string): boolean {
  if (!url || /youtube\.com\/embed|youtu\.be\//i.test(url)) return false
  return url.startsWith('/_stcore/media/') || /^https?:\/\//i.test(url) || /^data:video\//i.test(url)
}

export type HfSpaceOptions = {
  signal?: AbortSignal
  onStatus?: (message: string) => void
}

function abortReason(signal?: AbortSignal): Error {
  const reason = signal?.reason
  return reason instanceof Error ? reason : new DOMException('Import cancelled.', 'AbortError')
}

/** WebSocket's typed-array type requires a plain ArrayBuffer, not SharedArrayBuffer. */
function sendBytes(socket: WebSocket, bytes: Uint8Array): void {
  const copy = new Uint8Array(bytes.length)
  copy.set(bytes)
  socket.send(copy)
}

function frameBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    // Callers set binaryType to arraybuffer; this is a fallback for other runtimes.
    return null
  }
  return null
}

/**
 * Drives the live Space and returns a real media URL. A Space-side exception
 * rejects with its own message; no fake video or simulated progress is used.
 */
export function resolveWithHfSpace(canonicalUrl: string, options: HfSpaceOptions = {}): Promise<{ url: string }> {
  const { signal, onStatus } = options
  if (signal?.aborted) return Promise.reject(abortReason(signal))
  if (typeof WebSocket === 'undefined') {
    return Promise.reject(new Error('This browser cannot open the Hugging Face Space connection.'))
  }

  return new Promise<{ url: string }>((resolve, reject) => {
    let socket: WebSocket | null = null
    let settled = false
    let textId = ''
    let buttonId = ''
    let sentUrl = false
    let sentClick = false
    let mediaUrl = ''
    let spaceError = ''
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (action: () => void) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      try { socket?.close() } catch { /* already closed */ }
      action()
    }
    const fail = (error: Error) => finish(() => reject(error))
    const succeed = (url: string) => {
      onStatus?.('The Space returned a video file; downloading it into this browser…')
      finish(() => resolve({ url }))
    }
    const onAbort = () => fail(abortReason(signal))

    const armTimer = (milliseconds: number) => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => fail(new Error(
        sentClick
          ? 'The Hugging Face Space took too long to convert that video.'
          : 'The Hugging Face Space did not open in time.',
      )), milliseconds)
    }

    try {
      socket = new WebSocket(HF_SPACE_STREAM)
      socket.binaryType = 'arraybuffer'
    } catch {
      fail(new Error('The Hugging Face Space connection could not be opened.'))
      return
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    armTimer(INITIAL_TIMEOUT_MS)

    socket.addEventListener('open', () => {
      if (settled) return
      onStatus?.('Opening the Hugging Face Space converter…')
      if (socket) sendBytes(socket, encodeHfSpaceInitialRerun())
    })

    socket.addEventListener('message', async (event: MessageEvent<unknown>) => {
      if (settled || socket?.readyState !== WebSocket.OPEN) return
      let bytes = frameBytes(event.data)
      if (!bytes && typeof Blob !== 'undefined' && event.data instanceof Blob) {
        try { bytes = new Uint8Array(await event.data.arrayBuffer()) } catch { return }
      }
      if (!bytes?.length) return

      const forward = decodeSpaceForward(bytes)
      if (forward.textIds.length) textId = forward.textIds[0] ?? textId
      if (forward.buttonIds.length) buttonId = forward.buttonIds[0] ?? buttonId
      if (forward.mediaUrls.length) {
        const usable = forward.mediaUrls.find(isSpaceMediaUrl)
        if (usable) mediaUrl = usable
      }
      if (forward.exceptions.length) spaceError = forward.exceptions[0] ?? spaceError

      if (textId && !sentUrl) {
        sentUrl = true
        onStatus?.('Sending the link to the Hugging Face Space…')
        if (socket) sendBytes(socket, encodeHfSpaceRerun(textId, canonicalUrl))
        armTimer(INITIAL_TIMEOUT_MS)
        return
      }
      if (sentUrl && buttonId && !sentClick && !mediaUrl && !spaceError) {
        sentClick = true
        onStatus?.('The Hugging Face Space is converting the video…')
        if (socket) sendBytes(socket, encodeHfSpaceRerun(textId, canonicalUrl, buttonId))
        armTimer(CLICK_TIMEOUT_MS)
        return
      }
      if (sentClick && mediaUrl) {
        succeed(mediaUrl.startsWith('/') ? new URL(mediaUrl, HF_SPACE_ORIGIN).toString() : mediaUrl)
        return
      }
      if (sentClick && spaceError) {
        fail(new Error(`The Hugging Face Space could not download that video: ${spaceError}.`))
      }
    })

    socket.addEventListener('error', () => {
      fail(new Error('The Hugging Face Space connection failed.'))
    })
    socket.addEventListener('close', () => {
      fail(new Error('The Hugging Face Space closed before a video was ready.'))
    })
  })
}
