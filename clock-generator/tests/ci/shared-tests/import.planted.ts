// The change is made while the file is loaded, before its first test
import { it } from 'vitest';

process.env.PLANTED_ON_IMPORT = '1';

it('has a test', () => {});
