import { escapeHtml, useCargo } from 'mariner-fe/navigator'

/**
 * @typedef {{ station?: string }} BuoyProps
 * @typedef {{ label: string, value: string }} Reading
 * @typedef {{ station: string, readings: Reading[], reported: string, run: number }} BuoyCargo
 */

/**
 * The card's HTML for these props, as a string: `render` returns it on the server, where there is no DOM, and `mount`
 * puts it in the page in the browser. The cargo is read in here, never at the module's top level: a server module runs
 * that once per process, this once per render
 * @param {BuoyProps} props
 */
export const buoyHtml = (props) => {
  /** @type {BuoyCargo} */
  const cargo = useCargo()
  // A template string escapes nothing: escapeHtml() for every value the app did not write itself
  const readings = cargo.readings
    .map(({ label, value }) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join('')
  return [
    '<article class="buoy">',
    '<header class="buoy-head"><div class="buoy-title">',
    '<p class="buoy-eyebrow">Weather buoy · plain JavaScript</p>',
    `<h2>${escapeHtml(props.station ?? cargo.station)}</h2>`,
    '</div><span class="buoy-status" data-testid="buoy-status">Static HTML</span></header>',
    `<dl class="buoy-readings">${readings}</dl>`,
    '<p class="buoy-bell"><button type="button">Ring the bell</button> <output>rung 0 times</output></p>',
    `<footer class="buoy-foot">Reported ${escapeHtml(cargo.reported)} · cargo run ${escapeHtml(cargo.run)}</footer>`,
    '</article>',
  ].join('')
}

/**
 * One of the card's elements, which `buoyHtml` wrote
 * @param {Element} target
 * @param {string} selector
 */
const part = (target, selector) => {
  const element = target.querySelector(selector)
  if (!(element instanceof HTMLElement)) throw new Error(`buoy: no ${selector} in the target`)
  return element
}

/**
 * Wires up the card's nodes as they are, the server's when hydrating: nothing is rendered again, so every node the
 * server sent stays on the page. The status says it runs and the bell counts
 * @param {Element} target
 * @returns {import('mariner-fe/navigator').MountedNavigator<BuoyProps>}
 */
export const attach = (target) => {
  const card = part(target, '.buoy')
  const title = part(target, 'h2')
  const bell = part(target, '.buoy-bell button')
  const output = part(target, '.buoy-bell output')
  let rung = 0
  const ring = () => {
    rung += 1
    output.textContent = `rung ${rung} ${rung === 1 ? 'time' : 'times'}`
  }
  bell.addEventListener('click', ring)
  card.dataset.live = 'true'
  part(target, '.buoy-status').textContent = 'Interactive'
  return {
    update(props) {
      /** @type {BuoyCargo} */
      const cargo = useCargo()
      title.textContent = props.station ?? cargo.station
    },
    unmount() {
      bell.removeEventListener('click', ring)
      target.replaceChildren()
    },
  }
}
