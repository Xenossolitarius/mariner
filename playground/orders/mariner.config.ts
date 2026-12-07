import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'orders',
  plugins: [react()],
  shared: ['react', 'react-dom'],
})
