#!/usr/bin/env bun
import { configPathFromArgs, loadConfig, saveConfig } from './config.ts'
import { enrollAgent } from './enrollment.ts'
import { log, setLogLevel } from './log.ts'
import { AgentRuntime } from './runtime.ts'

async function main(): Promise<void> {
  const configPath = configPathFromArgs(process.argv.slice(2))
  let config = loadConfig(configPath)
  setLogLevel(config.logLevel)

  if (!config.machineId || !config.credential) {
    if (!config.enrollmentToken) {
      throw new Error('No machine identity and no enrollment token available')
    }
    log.info('enrolling agent', { serverUrl: config.serverUrl })
    config = await enrollAgent(config, configPath)
    saveConfig(configPath, config)
    log.info('agent enrolled', { machineId: config.machineId })
  }

  const runtime = new AgentRuntime(config)
  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    log.info('shutdown signal received', { signal })
    await runtime.stop(signal === 'SIGTERM' ? 'service-stop' : 'signal')
    process.exit(0)
  }
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
  await runtime.start()
}

main().catch((error) => {
  log.error('agent failed to start', { error: (error as Error).message })
  process.exit(1)
})
