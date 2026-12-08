import { defineMarinerConfig } from 'mariner-fe'

// No framework: the header is plain TypeScript and the DOM, on Helm (its links, the current section) and Lighthouse
// (the cart's count, the toasts), whose one copy per page Mariner shares without a `shared` entry
export default defineMarinerConfig({
  mariner: 'header',
})
