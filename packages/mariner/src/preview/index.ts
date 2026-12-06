// The preview pages' panel, as `sail dev` and `sail serve --preview` serve it (`/{rootBase}/_preview/@panel.js`):
// it records errors at once (it loads before the island runtime), then renders once the page is parsed
import { recordErrors, startPreviewPanel } from './panel'

recordErrors()
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => startPreviewPanel(), { once: true })
} else {
  startPreviewPanel()
}
