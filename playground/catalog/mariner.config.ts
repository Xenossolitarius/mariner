import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'catalog',
  plugins: [vue()],
  shared: ['vue'],
  // The products (cargo.ts) are in the code: run once by `sail build`, whatever `--cargo` says
  cargo: { mode: 'build' },
})
