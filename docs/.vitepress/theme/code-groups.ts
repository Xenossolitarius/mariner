// One choice of framework or backend for the whole site: picking a tab picks the same one in the page's other code
// groups, and in the ones the reader opens later

const KEY = 'mariner-docs-tabs'
/** A reader's last picks, the newest first: a group shows the first of them it has */
const KEPT = 12

const picks = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]
  } catch {
    return []
  }
}

const keep = (title: string) => {
  try {
    localStorage.setItem(KEY, JSON.stringify([title, ...picks().filter((pick) => pick !== title)].slice(0, KEPT)))
  } catch {
    // No storage: the page's groups still follow
  }
}

const labelsOf = (group: Element) => [...group.querySelectorAll<HTMLLabelElement>(':scope > .tabs > label')]

/** Shows the tab of that title in a group that has it, without the click VitePress scrolls to */
const show = (group: Element, title: string) => {
  const index = labelsOf(group).findIndex((label) => label.textContent?.trim() === title)
  const input = group.querySelectorAll<HTMLInputElement>(':scope > .tabs > input')[index]
  const blocks = group.querySelector(':scope > .blocks')
  if (index < 0 || !input || !blocks) return false
  input.checked = true
  for (const [i, block] of [...blocks.children].entries()) block.classList.toggle('active', i === index)
  return true
}

/** Applies the reader's last picks to the page's groups */
export const restoreTabs = () => {
  const titles = picks()
  for (const group of document.querySelectorAll('.vp-code-group')) titles.find((title) => show(group, title))
}

/** Follows the tabs the reader picks: once, for the whole visit */
export const followTabs = () => {
  window.addEventListener('change', (event) => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || !input.matches('.vp-code-group > .tabs > input')) return
    const picked = input.closest('.vp-code-group')!
    const title = picked.querySelector(`label[for="${input.id}"]`)?.textContent?.trim()
    if (!title) return
    keep(title)
    // A group above may change its height: the one just clicked stays where it is
    const before = picked.getBoundingClientRect().top
    for (const group of document.querySelectorAll('.vp-code-group')) if (group !== picked) show(group, title)
    window.scrollBy({ top: picked.getBoundingClientRect().top - before, behavior: 'instant' })
  })
}
