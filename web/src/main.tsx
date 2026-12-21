import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "@xyflow/react/dist/base.css"
import "./styles.css"
import "./trail/trail.css"
import "./agent/agent.css"
import { messages as m } from "../../src/i18n/index.js"
import { App } from "./App.js"

document.title = m.ui.appTitle
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>)
