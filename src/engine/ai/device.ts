/**
 * Real compute-backend detection for local AI inference.
 *
 * `'gpu' in navigator` only proves that a WebGPU entry point exists. This module
 * asks the browser for an actual adapter and device, records why a request failed,
 * and exposes a cached answer that all workers can share via postMessage.
 */

export type InferenceBackend = 'webgpu' | 'wasm'
export type DevicePreference = 'auto' | 'webgpu' | 'wasm'

export type AdapterInfo = {
  vendor?: string
  architecture?: string
  device?: string
  description?: string
}

export type DeviceReport = {
  hasGpuApi: boolean
  adapterFound: boolean
  deviceCreated: boolean
  backend: InferenceBackend
  preference: DevicePreference
  adapterInfo: AdapterInfo | null
  reason: string
  checkedAt: number
}

// Keep the pre-rebrand localStorage key so an existing device choice survives.
const PREF_KEY = 'novaclip.devicePreference'
let cached: Promise<DeviceReport> | null = null
// Generation token so a stale device-loss callback cannot invalidate a newer probe.
let probeGeneration = 0

export function getDevicePreference(): DevicePreference {
  try {
    const value = localStorage.getItem(PREF_KEY)
    return value === 'webgpu' || value === 'wasm' ? value : 'auto'
  } catch {
    return 'auto'
  }
}

export function setDevicePreference(preference: DevicePreference) {
  try { localStorage.setItem(PREF_KEY, preference) } catch { /* storage may be disabled */ }
  probeGeneration += 1
  cached = null
}

function readAdapterInfo(adapter: GPUAdapter): AdapterInfo | null {
  try {
    const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info
    if (info) return { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description }
  } catch { /* older browsers expose nothing */ }
  return null
}

async function probe(): Promise<DeviceReport> {
  const preference = getDevicePreference()
  const hasGpuApi = typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu)
  const base: DeviceReport = {
    hasGpuApi, adapterFound: false, deviceCreated: false,
    backend: 'wasm', preference, adapterInfo: null,
    reason: hasGpuApi ? '' : 'WebGPU is not exposed by this browser.',
    checkedAt: Date.now(),
  }
  if (!hasGpuApi) return base
  if (preference === 'wasm') return { ...base, reason: 'CPU/WASM was selected in AI settings.' }

  const generation = probeGeneration
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return { ...base, reason: 'No compatible GPU adapter was returned by the browser.' }
    const adapterInfo = readAdapterInfo(adapter)
    const device = await adapter.requestDevice()
    // requestDevice() is the real availability check. A real device loss must
    // invalidate the cache so the next call re-probes. Destroying the probe's
    // own device is deliberate cleanup, though, and also resolves `lost`; it
    // must not clear the cache or a concurrent, newer probe's result.
    const invalidate = (info: unknown) => {
      const reason = typeof info === 'object' && info && 'reason' in info
        ? String((info as { reason?: unknown }).reason)
        : ''
      // 'destroyed' is the WebGPU reason for our own probe cleanup, not a failure.
      if (reason === 'destroyed') return
      if (generation === probeGeneration) cached = null
    }
    void device.lost.then(invalidate, invalidate)
    device.destroy()
    return { ...base, adapterFound: true, deviceCreated: true, backend: 'webgpu', adapterInfo, reason: 'WebGPU adapter and device are available.' }
  } catch (error) {
    return {
      ...base,
      reason: error instanceof Error ? error.message : 'WebGPU adapter or device request failed.',
    }
  }
}

/** Cached; call `setDevicePreference` before re-detecting after a setting change. */
export function detectDevice(force = false): Promise<DeviceReport> {
  if (force || !cached) {
    probeGeneration += 1
    cached = probe()
  }
  return cached
}

export function describeBackend(report: DeviceReport | null) {
  if (!report) return 'Detecting…'
  return report.backend === 'webgpu'
    ? `WebGPU${report.adapterInfo?.vendor ? ` · ${report.adapterInfo.vendor}` : ''}`
    : `WASM / CPU${report.reason ? ` · ${report.reason}` : ''}`
}

/** Worker-safe device value. Auto uses the probed backend; explicit choices always win. */
export function resolveInferenceDevice(report: DeviceReport | null): InferenceBackend {
  if (!report) return 'wasm'
  return report.preference === 'auto' ? report.backend : report.preference
}
