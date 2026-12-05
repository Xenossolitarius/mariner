import { defineConfig } from 'golar/unstable'
import '@golar/vue'

// Type-checks .vue files on TypeScript 7, which dropped the JS compiler API that vue-tsc drives.
// The import registers SFC support (a side effect), without which Golar does not read .vue files.
export default defineConfig({})
