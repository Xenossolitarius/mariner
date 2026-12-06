import { StrictMode } from 'react'
import App, { type AppProps } from './App.tsx'
import './index.css'

export const NavigatorApp = (props: AppProps) => (
  <StrictMode>
    <App {...props} />
  </StrictMode>
)
