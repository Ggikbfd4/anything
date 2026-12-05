import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const removedPaths = [
  'src/App.tsx',
  'src/App.css',
  'src/NovaClip.tsx',
  'src/state',
  'src/engine/pipeline',
  'src/engine/project',
  'src/engine/composition',
  'src/engine/ocr',
  'src/engine/gaming',
  'src/engine/ai/models.ts',
  'src/engine/aiManager.ts',
  'src/engine/audio/diarization.ts',
  'src/engine/audio/features.ts',
  'src/engine/audio/forcedAlignment.ts',
  'src/engine/audio/forcedAlignmentClient.ts',
  'src/engine/audio/sileroVad.ts',
  'src/engine/audio/vad.ts',
  'src/engine/clips/generator.ts',
  'src/engine/clips/semantic.ts',
  'src/engine/media/youtubeImport.ts',
  'src/engine/vision/clip.ts',
  'src/engine/vision/tracking.ts',
  'src/components/CaptionPreviewOverlay.tsx',
  'src/components/CaptionTrackEditor.tsx',
  'src/workers/alignment.worker.ts',
  'src/workers/semantic.worker.ts',
]

test('the separate NovaClip studio and its module graph are gone', () => {
  for (const path of removedPaths) {
    assert.equal(existsSync(join(root, path)), false, `${path} should not exist`)
  }
  const files = readdirSync(join(root, 'src', 'workers')).sort()
  assert.deepEqual(files, ['transcription.worker.ts', 'visual.worker.ts'])
})

test('the production entry mounts the original ClipAnything screen directly', () => {
  const main = read('src/main.tsx')
  assert.match(main, /import FirstStep from '\.\/FirstStep\.tsx'/)
  assert.match(main, /<FirstStep \/>/)
  assert.doesNotMatch(main, /NovaClip|\.\/App/)
})

test('the only interface has no full-studio handoff entry points', () => {
  const first = read('src/FirstStep.tsx')
  assert.doesNotMatch(first, /Open full studio|Open studio without transcript|onOpenStudio|StudioHandoff|canOpenStudio/i)
  // The visible studio is the simplified customer flow: source, format, length, captions, START.
  assert.match(first, /Drop your video here/)
  assert.match(first, /YouTube link/)
  assert.match(first, /Clip length/)
  assert.match(first, /Captions/)
  assert.match(first, /START/)
  assert.match(first, /import MyProjects from '\.\/components\/MyProjects'/)
  assert.match(first, /<MyProjects/)
  // The previous technical interface stays retired from the customer-facing path.
  assert.match(first, /const \[legacyMode\] = useState\(false\)/)
})

test('all retained ClipAnything tools are still wired into the only screen', () => {
  const first = read('src/FirstStep.tsx')
  for (const symbol of [
    'transcribeUploadedVideo',
    'detectHighlightsForUpload',
    'downloadClipSegment',
    'getCachedFaceAnalysis',
    'getCachedObjectAnalysis',
    'planSubjectCropPath',
    'importOnlineVideo',
    'generateCaptions',
    'FinalVideoStudio',
  ]) {
    assert.ok(first.includes(symbol), `${symbol} must remain reachable`)
  }
  assert.match(read('src/engine/vision/visualWorkerClient.ts'), /requestObjectDetection/)
  assert.match(read('src/workers/visual.worker.ts'), /Xenova\/yolos-tiny/)
  assert.match(read('src/engine/clips/scoring.ts'), /export type VisualFrameResult/)
})

test('studio-only direct dependencies are removed but Transformers.js ONNX stays', () => {
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(pkg.dependencies['onnxruntime-web'], undefined)
  assert.equal(pkg.dependencies['tesseract.js'], undefined)
  assert.equal(lock.packages[''].dependencies['onnxruntime-web'], undefined)
  assert.equal(lock.packages[''].dependencies['tesseract.js'], undefined)
  assert.equal(lock.packages['node_modules/tesseract.js'], undefined)
  assert.ok(lock.packages['node_modules/onnxruntime-web'])
})
