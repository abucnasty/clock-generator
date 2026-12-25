import { it, vi } from 'vitest';
import { FactorioDataService } from '../../../src/data/factorio-data-service';

it('leaves a spy on a function of the engine', () => { vi.spyOn(FactorioDataService, 'isFluid').mockReturnValue(true); });
