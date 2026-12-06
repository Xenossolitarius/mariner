/** Text for HTML, in content or a quoted attribute: `&`, `<`, `>`, `"` and `'` as character references */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
