import { existsSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sourceExtensions = ['.ts', '.tsx', '.mts', '.cts']
const indexFiles = sourceExtensions.map(extension => `index${extension}`)

export function resolve(specifier, context, nextResolve) {
  // Vite asset imports are URLs at build time; tests only need a stable string.
  if (specifier.includes('?url')) {
    return nextResolve(new URL('./asset-stub.mjs', import.meta.url).href, context)
  }
  if (specifier.startsWith('.') && !extname(specifier) && context.parentURL) {
    const base = fileURLToPath(new URL(specifier, context.parentURL))
    for (const extension of sourceExtensions) {
      const candidate = `${base}${extension}`
      if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context)
    }
    for (const index of indexFiles) {
      const candidate = join(base, index)
      if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context)
    }
  }
  return nextResolve(specifier, context)
}
