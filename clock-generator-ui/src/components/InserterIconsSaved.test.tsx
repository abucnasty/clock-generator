// @vitest-environment happy-dom
// A run's icons resolve each inserter against the run's saved config by its number, `id ?? index + 1` (other-inserters P8)
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { show } from '../test/fixtures';
import { HistoryInserters } from '../hooks/useHistoryInserters';
import { FuelClockRow } from './FuelPanel';
import { HistoricalTimelineRow } from './HistoricalTimelineRow';
import { ReplayNode } from './FlowReplay';

const pictures = (root: Element) => [...root.querySelectorAll('img')].map(img => img.getAttribute('src'));
const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];
// the saved config states no ids: inserter 2 is the second row
const SAVED = [{ quality: 'epic' }, { prototype: 'fast-inserter', quality: 'rare' }];

describe('a run\'s saved inserters', () => {
    it('draw the replay node of an inserter from its graph node', () => {
        const data = { inserterId: 2, stackSize: 4, prototype: 'fast-inserter', quality: 'rare', identity: 'inserter:2',
            snapshot: { inventory: [] }, effects: [] };
        const { container } = show(<ReactFlowProvider><ReplayNode {...{ data } as unknown as Parameters<typeof ReplayNode>[0]} /></ReactFlowProvider>);
        expect(pictures(container).slice(0, 2)).toEqual(assetOf('fast-inserter', 'rare'));
    });

    it.each([
        { id: 2, shown: assetOf('fast-inserter', 'rare') },
        { id: 1, shown: assetOf('stack-inserter', 'epic') },
        // an old result whose inserter the saved config does not have: Automatic, never another row
        { id: 3, shown: assetOf('stack-inserter', 'legendary') },
    ])('draw the history row of inserter $id', ({ id, shown }) => {
        const entity = { entity_id: `inserter:${id}`, entity_type: 'inserter' as const, label: `Inserter ${id}` };
        const { container } = show(<HistoryInserters value={SAVED}>
            <HistoricalTimelineRow variant="state" entity={entity} items={[]} count={0} details={null} duration={10} height={20}>{null}</HistoricalTimelineRow>
        </HistoryInserters>);
        expect(pictures(container).slice(0, 2)).toEqual(shown);
    });

    it('draw a fuel clock row by its plan\'s inserter number', () => {
        const plan = { inserter_id: 'inserter:2', inserter_number: 2, machine_id: 'machine:1', machine_number: 1, fuel_item: 'nutrients', hand_size: 4,
            hand_lasts_ticks: 600, modulus: 600, window: { start: 0, end: 1 } };
        const { container } = show(<FuelClockRow inserter={plan as never} identity={SAVED[1]} swings={[]} durationTicks={1200} descriptionId="fuel" />);
        expect(pictures(container).slice(0, 2)).toEqual(assetOf('fast-inserter', 'rare'));
    });
});
