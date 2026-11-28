import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/bebas-neue/latin.css'
import './index.css'
import App from './App.tsx'
import PlayerApp from './PlayerApp.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Player + caption buttons live in their own root, outside StrictMode:
// double-mounting would spawn mpv twice.
const playerRoot = document.createElement('div')
playerRoot.id = 'player-root'
document.body.appendChild(playerRoot)
createRoot(playerRoot).render(<PlayerApp />)
