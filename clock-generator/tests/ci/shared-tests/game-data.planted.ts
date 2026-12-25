import { it } from 'vitest';
import { FactorioDataService } from '../../../src/data/factorio-data-service';

it('changes the game data', () => { Object.assign(FactorioDataService.getResourceOrThrow('iron-ore'), { mining_time: 99 }); });
