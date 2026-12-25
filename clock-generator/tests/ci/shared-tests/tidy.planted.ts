// Keeps the rule: it puts everything back, and uses the engine, which keeps some of its work
import { afterEach, expect, it, vi } from 'vitest';
import { FactorioDataService } from '../../../src/data/factorio-data-service';
import { reasonId, reasonText } from '../../../src/state/reason-table';

afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.PLANTED_TIDY;
});

it('puts back what it changes', () => {
    process.env.PLANTED_TIDY = '1';
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(FactorioDataService, 'isFluid').mockReturnValue(true);
    expect(reasonText(reasonId('a planted reason'))).toBe('a planted reason');
});
