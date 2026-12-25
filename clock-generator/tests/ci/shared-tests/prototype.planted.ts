import { it } from 'vitest';

it('adds a method to every array', () => { Object.assign(Array.prototype, { planted: () => 0 }); });
