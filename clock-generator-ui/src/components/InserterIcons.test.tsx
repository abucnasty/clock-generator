// @vitest-environment happy-dom
// Each inserter icon draws its own inserter's kind and quality pip (other-inserters P8, the spec's icon inventory)
import { screen, within } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { infinityChest, inserter, machine, show } from '../test/fixtures';
import { buildFlowGraph, type InserterNodeData } from '../utils/buildFlowGraph';
import type { Advisory } from '../utils/advisory';
import { AdvisoryLine } from './AdvisoryLine';
import { BlueprintNotes } from './BlueprintImportPanel';
import { ClockNoteLine } from './ClockNoteLine';
import { InserterFlowNode } from './InserterFlowNode';
import { RouteBadge } from './RouteIdentity';

const pictures = (root: Element) => [...root.querySelectorAll('img')].map(img => img.getAttribute('src'));
const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];
const ROWS = [inserter(1), inserter(2, { prototype: 'fast-inserter', quality: 'rare' }), inserter(3, { prototype: 'bulk-inserter', quality: 'epic' }), inserter(4, { quality: 'uncommon' })];

describe('the Diagram', () => {
    it('passes each row\'s kind and quality, omitted where the row leaves them out, with its node', () => {
        const graph = buildFlowGraph([machine()], ROWS, [], [infinityChest()], [], undefined, false, { itemLabel: String, recipeLabel: String });
        const data = graph.nodes.filter(node => node.type === 'inserterNode').map(node => node.data as InserterNodeData)
            .sort((a, b) => a.inserterId - b.inserterId).map(({ inserterId, prototype, quality }) => ({ inserterId, prototype, quality }));
        expect(data).toEqual([{ inserterId: 1, prototype: undefined, quality: undefined }, { inserterId: 2, prototype: 'fast-inserter', quality: 'rare' },
            { inserterId: 3, prototype: 'bulk-inserter', quality: 'epic' }, { inserterId: 4, prototype: undefined, quality: 'uncommon' }]);
    });

    it.each([
        { name: 'a fast inserter of Rare quality', data: { prototype: 'fast-inserter', quality: 'rare' }, shown: assetOf('fast-inserter', 'rare') },
        { name: 'Automatic', data: {}, shown: assetOf('stack-inserter', 'legendary') },
    ])('draws its node as $name', ({ data, shown }) => {
        const { container } = show(<ReactFlowProvider><InserterFlowNode {...{ data: { inserterId: 2, stackSize: 4, ...data } } as unknown as Parameters<typeof InserterFlowNode>[0]} /></ReactFlowProvider>);
        expect(pictures(container).slice(0, 2)).toEqual(shown);
    });
});

describe('the Timeline entity picker', () => {
    it('draws an option\'s quality pip on its icon', () => {
        const { container } = show(<RouteBadge option={{ type: 'inserter', id: 2, label: 'Inserter 2', icon: 'fast-inserter', quality: 'rare' } as never} />);
        expect(pictures(container)).toEqual(assetOf('fast-inserter', 'rare'));
    });
});

describe('the Build check', () => {
    const sideLoaded: Advisory = { kind: 'side-loaded-drop', drops: [{ inserter_id: 2, tiles: 2 }, { inserter_id: 3, tiles: 2 }] } as Advisory;

    it('draws each chip with its live row\'s kind and quality', () => {
        const { container } = show(<AdvisoryLine advisory={sideLoaded} severity="info" inserters={ROWS} machines={[machine()]} />);
        const chips = container.querySelectorAll('img');
        expect([...chips].map(img => img.getAttribute('src')).slice(0, 4)).toEqual([...assetOf('fast-inserter', 'rare'), ...assetOf('bulk-inserter', 'epic')]);
    });

    it('draws a mixed group in the side-load drawing with its own kinds and pips, and the other inserters as a schematic mark', async () => {
        const { user } = show(<AdvisoryLine advisory={sideLoaded} severity="info" inserters={ROWS} machines={[machine()]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        const drawing = screen.getByRole('img', { name: /side-load|Inserters? 2/i });
        const kinds = [...drawing.querySelectorAll('[data-kind]')].map(mark => mark.getAttribute('data-kind'));
        expect(kinds).toEqual(['fast-inserter', 'bulk-inserter', 'schematic']);
        expect([...drawing.querySelectorAll('image')].map(image => image.getAttribute('href')))
            .toEqual([...assetOf('fast-inserter', 'rare'), ...assetOf('bulk-inserter', 'epic')]);
    });
});

describe('the Results notes', () => {
    it('draws each chip from the saved rows, by place where their ids were left out', () => {
        const saved = [{}, { prototype: 'fast-inserter', quality: 'rare' }, { quality: 'epic' }];
        const insight = { id: 'drop-spacing', scope: 'clock', title: 'Drops land on each other', what: 'x', why: '', explanation: '',
            table: { columns: ['Inserters', 'Pairs landing on each other'], rows: [['1, 2 and 3', '2']] } };
        const { container } = show(<ClockNoteLine insight={insight as never} inserters={saved} />);
        expect(pictures(container).slice(0, 6)).toEqual([...assetOf('stack-inserter', 'legendary'), ...assetOf('fast-inserter', 'rare'), ...assetOf('stack-inserter', 'epic')]);
    });
});

describe('the blueprint confirmation notes', () => {
    it('draws a kept inserter and an inserter left out with their own qualities', () => {
        const pasted = {
            entities: [{ entity_number: 3, name: 'fast-inserter', quality: 'rare', row: { list: 'inserters', id: 1 } }, { entity_number: 9, name: 'bulk-inserter', quality: 'normal' }],
            notes: [{ code: 'flow:no-pickup', entity_number: 3 }, { code: 'flow:no-pickup', entity_number: 9 }],
        };
        show(<BlueprintNotes pasted={pasted as never} />);
        const lines = within(screen.getByRole('region')).getAllByRole('listitem');
        expect(lines.map(line => pictures(line))).toEqual([assetOf('fast-inserter', 'rare'), assetOf('bulk-inserter', 'normal')]);
    });
});
