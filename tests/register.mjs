import { registerHooks } from 'node:module'
import { resolve } from './ts-extension-hooks.mjs'

// ClipAnything uses Vite-style extensionless imports. This hook maps them to the
// local .ts source files so node:test can exercise the real modules directly.
registerHooks({ resolve })
