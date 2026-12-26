import { configDefaults, defineConfig } from 'vitest/config';

// Use the same per-test budget as CI and the desktop's explicit local recheck.
// Git integration tests create real repositories and can exceed five seconds.
export default defineConfig({ test: { exclude: [...configDefaults.exclude, 'benchmarks/lead99/seed/**'], testTimeout: 60_000 } });
