import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MarinerProject } from '../../setup/setup'
import { createDevBeacons } from './dev-beacons'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-dev-beacons-'))
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const write = (file: string, text: string, at?: number) => {
  const full = path.join(root, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, text)
  if (at !== undefined) fs.utimesSync(full, at, at)
  return full
}

/** As setup gives it: `navigator` the file's name in the app's root */
const project = (name: string) =>
  ({ mariner: name, root: path.join(root, name), navigator: 'navigator.ts' }) as MarinerProject

describe("createDevBeacons: the beacons the apps' source defines, for sail dev's importmap.js", () => {
  it("reads the navigator and the files it imports (a .vue component's script blocks), again only after a change", async () => {
    write('app1/navigator.ts', "import App from './src/App.vue'\nimport './src/cart'\nexport const navigator = {}\n")
    write(
      'app1/src/cart.ts',
      "import { defineBeacon } from 'mariner-fe/lighthouse'\nexport const cart = defineBeacon('cart', { initial: [] as string[], actions: { add: (items, item: string) => [...items, item] } })\n",
      1000,
    )
    write(
      'app1/src/App.vue',
      "<template><p /></template>\n<script setup lang=\"ts\">\nimport { defineBeacon } from 'mariner-fe/lighthouse'\ndefineBeacon('theme', { initial: 'light' })\n</script>\n",
    )
    write('app2/navigator.ts', "import { lighthouse } from 'mariner-fe/lighthouse'\nlighthouse('cart').add('x')\n")
    const beacons = createDevBeacons([project('app1'), project('app2')])

    expect(await beacons.pageBeacons()).toEqual({
      initial: { cart: [], theme: 'light' },
      actions: { cart: ['add'] },
    })
    // A change of a file it read: read again
    write(
      'app1/src/cart.ts',
      "import { defineBeacon } from 'mariner-fe/lighthouse'\nexport const cart = defineBeacon('cart', { initial: [], actions: { add: (c) => c, clear: () => [] } })\n",
      2000,
    )
    expect((await beacons.pageBeacons())?.actions).toEqual({ cart: ['add', 'clear'] })
  })

  it('no beacon defined, or a file that does not parse: none', async () => {
    write('app1/navigator.ts', "import { lighthouse } from 'mariner-fe/lighthouse'\nlighthouse('cart')\n(")
    expect(await createDevBeacons([project('app1')]).pageBeacons()).toBeUndefined()
  })
})
