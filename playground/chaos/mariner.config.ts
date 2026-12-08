import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'chaos',
  plugins: [react()],
  shared: ['react', 'react-dom'],
})
