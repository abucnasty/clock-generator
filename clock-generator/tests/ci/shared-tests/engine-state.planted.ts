import { it } from 'vitest';
import { registerOutputLinesPreflight } from '../../../src/config/output-lines-plan';

it('gives the engine another preflight of the output lines', () => { registerOutputLinesPreflight(() => { throw new Error('planted'); }); });
