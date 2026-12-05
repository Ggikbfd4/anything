#!/usr/bin/env node
/**
 * Local YouTube helper for ClipAnything.
 *
 * WebGPU is an inference API and cannot fetch videos: this small helper uses
 * yt-dlp, the real open-source downloader, to bring a public video to your own
 * machine. The browser app never sends your video anywhere; the video travels
 * from YouTube to this helper on localhost and then straight into the page.
 *
 * Only public, freely accessible videos you are allowed to download are
 * supported. No login, cookies, age-gate, paywall or DRM circumvention.
 */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const PORT = Number(process.env.PORT || 8787)
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp'
const MAX_BYTES = Number(process.env.MAX_BYTES || 450 * 1024 * 1024)
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 10 * 60 * 1000)
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || ''

const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/

function parseYouTubeUrl(input) {
  if (typeof input !== 'string') throw new Error('A YouTube link is required.')
  let url
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('Paste a full YouTube link, for example https://www.youtube.com/watch?v=…')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) links are supported.')
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  let id = ''
  if (host === 'youtu.be') id = url.pathname.split('/').filter(Boolean)[0] || ''
  else if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (url.pathname === '/watch') id = url.searchParams.get('v') || ''
    else id = url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1] || ''
  } else throw new Error('That link is not from YouTube.')
  if (!VIDEO_ID.test(id)) throw new Error('That YouTube link does not contain a valid video ID.')
  return { id, canonical: `https://www.youtube.com/watch?v=${id}` }
}

function corsHeaders(request) {
  const origin = request.headers.origin
  const host = origin ? safeHostname(origin) : ''
  const local = !origin || host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  const allowed = ALLOWED_ORIGIN && origin === ALLOWED_ORIGIN
  if (!local && !allowed) return null
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  }
}

function safeHostname(value) {
  try {
    return new URL(value).hostname
  } catch {
    return ''
  }
}

function sendJson(response, status, data, cors) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...cors })
  response.end(JSON.stringify(data))
}

function run(command, args, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let done = false
    const timer = setTimeout(() => {
      if (!done) child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', chunk => { stdout += chunk.toString().slice(0, 20000) })
    child.stderr.on('data', chunk => { stderr += chunk.toString().slice(-20000) })
    child.on('error', error => {
      done = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      done = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

async function downloadVideo(url, id) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'clipanything-yt-'))
  try {
    const output = path.join(tempDir, `${id}.%(ext)s`)
    const args = [
      '--no-playlist',
      '--no-progress',
      '--no-warnings',
      '--retries', '2',
      '--max-filesize', String(MAX_BYTES),
      '--format', 'bv*[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]/b[height<=1080]',
      '--merge-output-format', 'mp4',
      '--output', output,
      '--', url,
    ]
    const result = await run(YTDLP, args)
    if (result.code !== 0) {
      const detail = result.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400)
      throw new Error(detail || 'yt-dlp could not download that video.')
    }
    const files = (await fs.readdir(tempDir)).filter(name => name.startsWith(id))
    if (!files.length) throw new Error('The downloader did not produce a video file.')
    const filePath = path.join(tempDir, files[0])
    const stat = await fs.stat(filePath)
    if (!stat.size) throw new Error('The downloaded video was empty.')
    if (stat.size > MAX_BYTES) throw new Error('The video is too large for this app (450 MB limit).')
    return await fs.readFile(filePath)
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.on('data', chunk => {
      body += chunk.toString()
      if (body.length > 8192) {
        reject(new Error('Request too large.'))
        request.destroy()
      }
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

let version = ''
void run(YTDLP, ['--version'], 15000)
  .then(result => { version = result.code === 0 ? result.stdout.trim().slice(0, 60) : '' })
  .catch(() => { version = '' })

const server = http.createServer(async (request, response) => {
  const cors = corsHeaders(request)
  if (!cors) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('Origin not allowed. Set ALLOWED_ORIGIN when starting the helper for a hosted app.')
    return
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204, cors)
    response.end()
    return
  }
  if (request.method === 'GET' && request.url === '/health') {
    sendJson(response, 200, {
      ok: Boolean(version),
      version,
      message: version ? 'yt-dlp is ready.' : 'yt-dlp was not found; install it and restart the helper.',
    }, cors)
    return
  }
  if (request.method === 'POST' && request.url === '/fetch') {
    try {
      const body = await readBody(request)
      const data = JSON.parse(body)
      const { id, canonical } = parseYouTubeUrl(data.url)
      const bytes = await downloadVideo(canonical, id)
      const token = createHash('sha256').update(randomUUID()).digest('hex').slice(0, 12)
      response.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': bytes.length,
        'Content-Disposition': `attachment; filename="${id}.mp4"`,
        'X-Video-Id': `${id}-${token}`,
        'Cache-Control': 'no-store',
        ...cors,
      })
      response.end(bytes)
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : 'Download failed.' }, cors)
    }
    return
  }
  sendJson(response, 404, { error: 'Not found.' }, cors)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`ClipAnything YouTube helper listening on http://127.0.0.1:${PORT}`)
  console.log('Public videos only. Press Ctrl+C to stop; downloads are deleted after they are sent.')
  if (ALLOWED_ORIGIN) console.log(`Also allowing browser origin: ${ALLOWED_ORIGIN}`)
})
