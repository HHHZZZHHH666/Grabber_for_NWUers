/// <reference types="vite/client" />
import type { GrabberDesktopApi } from '../electron/shared/types'

declare global {
  interface Window {
    grabberApi?: GrabberDesktopApi
  }
}

export {}
