import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import { PortalBoundary } from './components/PortalBoundary.jsx'
import './index.css'

const root = document.getElementById('root')
// Remove the profile stored by earlier portal versions, including on shared devices.
try { localStorage.removeItem('mgr_user') } catch { /* Browser storage may be disabled. */ }

if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <PortalBoundary>
        <App />
      </PortalBoundary>
    </React.StrictMode>,
  )
}
