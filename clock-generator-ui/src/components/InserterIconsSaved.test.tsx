// @vitest-environment happy-dom
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { show, inserter, machine } from '../test/fixtures';
import { ReactFlowProvider } from '@xyflow/react';
import { buildValidationIssues } from '../utils/buildValidation';
import type { Advisory } from '../utils/advisory';
import { AdvisoryLine } from './AdvisoryLine';
import { BlueprintNotes } from './BlueprintImportPanel';
import { InserterFlowNode } from './InserterFlowNode';

const pictures = (root: Element) => [...root.querySelectorAll('img')].map(img => img.getAttribute('src'));
const assetOf = (kind: string, grade: string) => [`/icons/${kind}.png`, `/images/inserter-preview/badge-${grade}.png`];

const ROWS = [inserter(1), inserter(2, { prototype: 'fast-inserter', quality: 'rare' }), inserter(3, { prototype: 'bulk-inserter', quality: 'epic' }), inserter(4, { quality: 'uncommon' })];

describe('the Diagram', () => {

    it.each([
        { name: 'a fast inserter of Rare quality', data: { prototype: 'fast-inserter', quality: 'rare' }, shown: assetOf('fast-inserter', 'rare') },
        { name: 'Automatic', data: {}, shown: assetOf('stack-inserter', 'legendary') },
    ])('draws its node as $name', ({ data, shown }) => {
        const { container } = show(<ReactFlowProvider><InserterFlowNode {...{ data: { inserterId: 2, stackSize: 4, ...data } } as unknown as Parameters<typeof InserterFlowNode>[0]} /></ReactFlowProvider>);
        expect(pictures(container).slice(0, 2)).toEqual(shown);
    });
});

describe('the Build check', () => {
    const side_loaded: Advisory = { kind: 'side-loaded-drop', drops: [{ inserter_id: 2, tiles: 2 }, { inserter_id: 3, tiles: 2 }] } as Advisory;

    it('keeps an inserter sprite without emitting a broken pip for an unknown quality', async () => {
        const rows = [inserter(2, { prototype: 'fast-inserter', quality: 'unknown' as never }), inserter(3)];
        const { user } = show(<AdvisoryLine advisory={side_loaded} severity="info" inserters={rows} machines={[]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        const drawing = screen.getByRole('img', { name: /side-load|Inserters? 2/i });
        const mark = drawing.querySelector('[data-kind="fast-inserter"]')!;
        expect([...mark.querySelectorAll('image')].map(image => image.getAttribute('href'))).toEqual(['/icons/fast-inserter.png']);
    });

    it('renders a fallback reason without a side-load drawing', async () => {
        const reason = 'The cover of an underground belt blocks the lane where these drops feed onto it from the side.';
        const issues = buildValidationIssues({ field_problems: [], coverage: [], chest_issues: [], machines: [], chests: [], inserters: [], coverageText: () => "",
            output_line_fallbacks: [{ inserter: 2, copy: 1, kind: 'shut-lane' }] });
        const advice = issues.find(issue => issue.advisory?.kind === 'output-line-blocked')?.advisory;
        expect(advice).toBeDefined();
        const { user } = show(<AdvisoryLine advisory={advice!} severity="warning" inserters={ROWS} machines={[machine()]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        expect(screen.getByText(reason)).toBeDefined();
        expect(screen.queryByRole('img', { name: /side-load/i })).toBeNull();
    });

    it('draws a mixed group in the side-load drawing with its own kinds and pips, and the other inserters as a schematic mark', async () => {
        const { user } = show(<AdvisoryLine advisory={side_loaded} severity="info" inserters={ROWS} machines={[machine()]} />);
        await user.click(screen.getByRole('button', { name: /Details/ }));
        const drawing = screen.getByRole('img', { name: /side-load|Inserters? 2/i });
        const kinds = [...drawing.querySelectorAll('[data-kind]')].map(mark => mark.getAttribute('data-kind'));
        expect(kinds).toEqual(['fast-inserter', 'bulk-inserter', 'schematic']);
        expect([...drawing.querySelectorAll('image')].map(image => image.getAttribute('href')))
            .toEqual([...assetOf('fast-inserter', 'rare'), ...assetOf('bulk-inserter', 'epic')]);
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
