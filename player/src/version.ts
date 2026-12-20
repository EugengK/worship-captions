// The program version, from ../VERSION at build time (see build.mjs). Changes are listed in CHANGELOG.md.
declare const __APP_VERSION__: string
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'
