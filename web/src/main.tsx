import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "@/Workspace"
import "./styles.css"

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => undefined)
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
