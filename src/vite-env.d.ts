/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set only by the static showcase release build. */
  readonly VITE_STATIC_SHOWCASE?: 'true';
}
