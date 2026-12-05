import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

test('the production app shell has a valid web app manifest', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  assert.equal(manifest.short_name, 'ClipAnything')
  assert.equal(manifest.start_url, './')
  assert.equal(manifest.scope, './')
  assert.equal(manifest.display, 'standalone')
  assert.ok(manifest.icons.length > 0)
  assert.ok(manifest.icons.every((icon: { src: string }) => existsSync(join(root, 'public', icon.src))))
})

test('the service worker caches the shell but never claims to cache models or WASM', () => {
  const worker = read('public/sw.js')
  assert.match(worker, /clipanything-shell-/)
  assert.match(worker, /request\.mode === 'navigate'/)
  assert.match(worker, /if \(path\.endsWith\('\.wasm'\)\) return false/)
  assert.match(worker, /url\.origin !== self\.location\.origin\) return/)
  assert.doesNotMatch(worker, /huggingface|ffmpeg-core|onnxruntime|tesseract/i)
  for (const asset of ['index.html', 'favicon.svg', 'manifest.webmanifest', 'fonts/NotoSansArabic.ttf']) {
    assert.ok(worker.includes(asset), `${asset} should be part of the offline shell`)
  }
  assert.ok(existsSync(join(root, 'index.html')))
  for (const asset of ['favicon.svg', 'manifest.webmanifest', 'fonts/NotoSansArabic.ttf']) {
    assert.ok(existsSync(join(root, 'public', asset)), `${asset} must exist`)
  }
})

test('service worker registration is production-only and failure-safe', () => {
  const main = read('src/main.tsx')
  assert.match(main, /import\.meta\.env\.PROD && 'serviceWorker' in navigator/)
  assert.match(main, /\.register\(/)
  assert.match(main, /\.catch\(\(\) => \{\}\)/)
  assert.match(read('index.html'), /rel="manifest"/)
})
