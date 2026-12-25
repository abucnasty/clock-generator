import { it } from 'vitest';

it('replaces a member of a global', () => { Math.random = () => 0; });
