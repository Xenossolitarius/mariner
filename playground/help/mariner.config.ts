import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'help',
  plugins: [vue()],
  shared: ['vue'],
})
