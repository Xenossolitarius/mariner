import { StrictMode } from 'react'
import { RouterProvider } from 'react-router'
import { router } from './router'
import './orders.css'

/** The app: while it is mounted, Helm hands it the navigations to its routes */
export const App = () => (
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
)
