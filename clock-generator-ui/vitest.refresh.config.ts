// The configuration of `npm run refresh:worker-reference` only: the page's Vite configuration, with the refresh as the one
// file to run. The refresh is not named like a test, so `npm test`, `test:fast` and `test:samples` never run it.
import { configDefaults, defineConfig } from 'vitest/config'
import page from './vite.config'

export default defineConfig(env => {
  const config = page(env)
  return {
    ...config,
    test: { ...config.test, include: ['src/test/workerReference.refresh.ts'], exclude: configDefaults.exclude },
  }
})
