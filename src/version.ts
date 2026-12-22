declare const __APP_VERSION__: string;
/** Date and commit of this build (vite.config.ts), e.g. "2026.12.23 (61fd2d1)". */
export const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'test';
