// Each test file runs in a process of its own, which loads the engine anew. Node keeps the compiled modules in the folder
// that vitest.config.ts names (NODE_COMPILE_CACHE), but writes them when a process ends by itself, and Vitest stops its
// processes with a signal: so each file writes what it was the first to compile.
import { flushCompileCache } from 'node:module';
import { afterAll } from 'vitest';

afterAll(() => flushCompileCache());
