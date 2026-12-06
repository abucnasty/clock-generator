import { afterAll, beforeAll } from 'vitest';
import { openNativeSession } from '../src/core-node';

let close: (() => void) | undefined;

beforeAll(() => { close = openNativeSession(); });
afterAll(() => { close?.(); });
