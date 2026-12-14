/**
 * Speedtest protocol surface.
 *
 * The definitions live in cohesive modules under `./speedtest/`; this file
 * keeps the historical import path stable for the server, the web app and the
 * Go contract tests. Modules do not import this barrel, so re-exports cannot
 * create runtime cycles.
 */
export * from './speedtest/messages.ts'
export * from './speedtest/ports.ts'
export * from './speedtest/servers.ts'
export * from './speedtest/settings.ts'
export * from './speedtest/vocabulary.ts'
