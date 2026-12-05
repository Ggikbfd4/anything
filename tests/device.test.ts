import assert from 'node:assert/strict'
import test from 'node:test'
import { detectDevice, describeBackend, resolveInferenceDevice } from '../src/engine/ai/device'
import type { DeviceReport } from '../src/engine/ai/device'

const report = (overrides: Partial<DeviceReport> = {}): DeviceReport => ({
  hasGpuApi: true,
  adapterFound: true,
  deviceCreated: true,
  backend: 'webgpu',
  preference: 'auto',
  adapterInfo: { vendor: 'Example GPU' },
  reason: 'WebGPU adapter and device are available.',
  checkedAt: 1,
  ...overrides,
})

test('auto preference uses the probed backend', () => {
  assert.equal(resolveInferenceDevice(null), 'wasm')
  assert.equal(resolveInferenceDevice(report()), 'webgpu')
  assert.equal(resolveInferenceDevice(report({ backend: 'wasm', deviceCreated: false })), 'wasm')
})

test('explicit backend choices override the probe result', () => {
  assert.equal(resolveInferenceDevice(report({ preference: 'wasm' })), 'wasm')
  assert.equal(resolveInferenceDevice(report({ backend: 'wasm', preference: 'webgpu' })), 'webgpu')
})

test('backend description reports what was actually detected', () => {
  assert.equal(describeBackend(null), 'Detecting…')
  assert.equal(describeBackend(report()), 'WebGPU · Example GPU')
  assert.match(describeBackend(report({ backend: 'wasm', adapterInfo: null, reason: 'No adapter.' })), /^WASM \/ CPU · No adapter\.$/)
})

function withFakeNavigator<T>(gpu: unknown, run: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { gpu }, configurable: true })
  return run().finally(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })
}

test('destroying the probe device does not invalidate the cached backend', async () => {
  let probes = 0
  let resolveLost = (_info: unknown) => {}
  await withFakeNavigator({
    requestAdapter: async () => {
      probes += 1
      return {
        requestDevice: async () => ({
          // Real GPUDevice.destroy() resolves `lost`; that is cleanup, not a failure.
          lost: new Promise<unknown>(resolve => { resolveLost = resolve }),
          destroy: () => resolveLost({ reason: 'destroyed' }),
        }),
      }
    },
  }, async () => {
    const first = await detectDevice(true)
    await Promise.resolve()
    await Promise.resolve()
    const second = await detectDevice()
    assert.equal(probes, 1, 'the cached probe should be reused')
    assert.equal(second, first)
    assert.equal(first.backend, 'webgpu')
  })
})

test('a genuine device loss invalidates the cached backend', async () => {
  let probes = 0
  let resolveLost = (_info: unknown) => {}
  await withFakeNavigator({
    requestAdapter: async () => {
      probes += 1
      return {
        requestDevice: async () => ({
          lost: new Promise<unknown>(resolve => { resolveLost = resolve }),
          destroy: () => {},
        }),
      }
    },
  }, async () => {
    const first = await detectDevice(true)
    assert.equal(first.backend, 'webgpu')
    resolveLost({ reason: 'unknown' })
    await Promise.resolve()
    await Promise.resolve()
    const second = await detectDevice()
    assert.equal(probes, 2, 'a real loss must trigger a new probe')
    assert.notEqual(second, first)
  })
})
