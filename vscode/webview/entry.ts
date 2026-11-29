// Import order is the contract: ES modules evaluate in the order imported, so `globals` has set
// `__TAURI_INTERNALS__` before bridge.ts (reached through main.tsx) reads it.
import "./globals"
import "./banner"
import "../../desktop/src/main"
