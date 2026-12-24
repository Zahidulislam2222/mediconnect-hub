/// <reference types="vite/client" />

/** Build-time constant: true only in the static showcase release (deploy/shared-vps/vite.showcase.config.ts),
 * false in the connected release, absent in dev and tests (T7-21). */
declare const __MEDICONNECT_STATIC_SHOWCASE__: boolean | undefined;
