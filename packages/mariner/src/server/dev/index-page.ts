/** An app as the dev server runs it */
export type DevApp = {
  name: string
  /** `/{rootBase}/{app}` */
  base: string
  /** `/{rootBase}/{app}/navigator.js` */
  navigator: string
  /** The shared fleet whose Vite server runs it; an isolated app has none */
  fleet?: string
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

/**
 * The dev index page at `/{rootBase}/`: the apps, where their navigators are and the shared packages,
 * so the dev server's own URL answers something useful. Not a host page: it mounts nothing.
 */
export const renderDevIndex = ({ url, apps, shared }: { url: string; apps: DevApp[]; shared: string[] }) => {
  const rows = apps
    .map(
      (app) =>
        `<tr data-app="${escapeHtml(app.name)}"><td>${escapeHtml(app.name)}</td>` +
        `<td>${app.fleet ? `fleet ${escapeHtml(app.fleet)}` : 'isolated'}</td>` +
        `<td><a href="${escapeHtml(app.navigator)}">${escapeHtml(url + app.navigator)}</a></td></tr>`,
    )
    .join('\n')
  const example = apps[0] ? `import { navigator } from '${url}${apps[0].navigator}'` : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mariner dev</title>
<style>
body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 52rem; padding: 0 1rem; color: #1f2937; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: .35rem .75rem .35rem 0; border-bottom: 1px solid #e5e7eb; }
code, td a { font-family: ui-monospace, monospace; font-size: 13px; }
.dim { color: #6b7280; }
</style>
</head>
<body>
<h1>Mariner dev</h1>
<p class="dim">${escapeHtml(url)} · ${apps.length} ${apps.length === 1 ? 'app' : 'apps'}</p>
<table>
<thead><tr><th>App</th><th>Mode</th><th>Navigator</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
${shared.length > 0 ? `<p>Shared: <code>${shared.map(escapeHtml).join(' · ')}</code></p>\n` : ''}${
    example ? `<p class="dim">A host page imports a navigator by URL: <code>${escapeHtml(example)}</code></p>\n` : ''
  }</body>
</html>
`
}
