// The dev overlay, as `sail dev` serves it (`/{rootBase}/mariner-overlay.js`): `importmap.js` loads it the
// first time the overlay opens, once the page is parsed
import { startOverlay } from './overlay'

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => startOverlay(), { once: true })
} else {
  startOverlay()
}
