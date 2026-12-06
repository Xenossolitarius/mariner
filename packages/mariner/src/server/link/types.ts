/**
 * How built code reaches the shared packages (`_shared/`), recorded in every app and package manifest:
 *
 * - `pinned` (the default): `navigator.js` is the app's code, and every import of a shared package names
 *   its content-hashed module (`/_shared/vue@3/index-[hash].js`). `_shared/` has no pointers. Apps import
 *   each other by `navigator.js`, the code itself.
 * - `pointer` (`sail build --import-map`): every app and shared entry is a stable pointer that re-exports
 *   its content-hashed module, the code imports the pointers, and the import map maps them to the hashes.
 */
export type LinkMode = 'pinned' | 'pointer'
