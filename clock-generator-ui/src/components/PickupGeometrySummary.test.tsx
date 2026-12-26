// @vitest-environment happy-dom
import { cleanup, screen } from '@testing-library/react';
import { useState } from 'react';
import { BELT_PICKUP_LAYOUT_LABELS } from 'clock-generator/light';
import { expect, it, vi } from 'vitest';
import { belt, inserter, show } from '../test/fixtures';
import type { InserterFormData } from '../utils/configForm/formData';
import { OUT_OF_SCOPE_PICKUP_SCOPE, OUT_OF_SCOPE_PICKUPS } from '../utils/pickupGeometry';
import { NearLaneSelect } from './NearLaneSelect';
import { PickupGeometrySummary } from './PickupGeometrySummary';
import { PickupTypeSelect } from './PickupTypeSelect';

type Source = InserterFormData['source'];
const fromBelt = (fields: Partial<Source> = {}): Source => ({ type: 'belt', id: 1, ...fields });
/** Inserter 8 picks up from a straight belt; inserter 3, saved before pickup types, from a belt of no known type */
const two_inputs = { inserters: [inserter(8, { source: fromBelt({ pickup_length: 1 }) }), inserter(3, { source: fromBelt() })] };
const underground = { inserters: [inserter(4, { source: fromBelt({ pickup_length: 0.5 }) })] };
const bend = fromBelt({ pickup_layout: 'bend-right-upstream', pickup_length: 1, pickup_lane_lines: [1, 2], near_lane: 1, pickup_capture: { status: 'supported', model: 'belt',
    model_version: 4, entity_type: 'transport-belt' } });
/** A pickup Sidecar recorded but the generator cannot use, and why */
const unsupported = (reason: string) => fromBelt({ pickup_capture: { status: 'unsupported', entity_type: 'transport-belt', reason } });
const STRAIGHT_DEFAULT = 'Straight belt is the default. Choose the belt shape and pickup approach.';
const BACKED_UP = 'The simulation assumes backpressure at the belt pickups.';
const KNOWN_FOR_ALL = 'Pickup type known for all 1 belt-fed inserter.';

/** The List row's picker and the diagram's, both of Inserter 3 */
function showPickers(source: Source) {
    const view = show(<>{[false, true].map(compact => <PickupTypeSelect key={String(compact)} source={source} compact={compact} entity_label="Inserter 3" onChange={vi.fn()} />)}</>);
    return { ...view, pickers: screen.getAllByRole('combobox', { name: 'Picks up from, Inserter 3' }) };
}
/** What each picker described by `description` shows, and whether it is disabled */
const lockedPickers = (description: string) => screen.getAllByRole('combobox', { name: 'Picks up from, Inserter 3', description })
    .map(picker => [picker.textContent, picker.getAttribute('aria-disabled')]);

it('shows current and saved pickup assumptions without a repair action', () => {
    const cases = [
        { why: 'a current build', build: two_inputs, savedRun: false, says: STRAIGHT_DEFAULT },
        // the form says what the engine reads of the build's lanes: every lane an inserter takes from a dead end
        { why: 'a build whose taken lanes the engine reads as dead ends', build: two_inputs, savedRun: false, backed_up: true, says: BACKED_UP },
        { why: 'a saved run of complete geometry', build: { inserters: [two_inputs.inserters[0]] }, savedRun: true, says: KNOWN_FOR_ALL },
        // a saved run says what the engine's belt of the clock shown is, whatever the belt setting
        { why: 'a saved run whose clock the engine made for a backed-up belt', build: { inserters: [two_inputs.inserters[0]] }, savedRun: true, backed_up: true, says: BACKED_UP },
        { why: 'a saved run whose clock the engine made for a moving belt', build: { inserters: [two_inputs.inserters[0]] },
        savedRun: true, backed_up: false, says: KNOWN_FOR_ALL },
    ];
    for (const { build, savedRun, says, ...clock } of cases) {
        show(<PickupGeometrySummary build={build} saved_run={savedRun} onEdit={vi.fn()} backed_up={false} {...clock} />);
        expect(screen.getByText(says)).toBeDefined();
        expect(screen.queryByText(/missing|Saved results retain|input belts/)).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
        cleanup();
    }
});

it('offers a repair for the exact inserter with missing pickup geometry', async () => {
    const cases = [
        { why: 'a legacy saved run', build: two_inputs, savedRun: true, backed_up: false, says: 'Pickup type known for 1 of 2 belt-fed inserters.', id: 3 },
        { why: 'a moving underground pickup', build: underground, savedRun: false, backed_up: false, says: STRAIGHT_DEFAULT, id: 4 },
        { why: 'a backed-up underground pickup', build: underground, savedRun: false, backed_up: true, says: BACKED_UP, id: 4 },
    ];
    for (const { build, savedRun, backed_up, says, id } of cases) {
        const onEdit = vi.fn();
        const { user } = show(<PickupGeometrySummary build={build} saved_run={savedRun} onEdit={onEdit} backed_up={backed_up} />);
        expect(screen.getByText(says)).toBeDefined();
        expect(screen.getByText('Pickup type is missing for 1 inserter. Choose a pickup layout before generating again. Saved results retain their original timing assumptions.')).toBeDefined();
        expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([`Set pickup for Inserter ${id}`]);
        await user.click(screen.getByRole('button'));
        expect(onEdit).toHaveBeenCalledExactlyOnceWith(id);
        cleanup();
    }
});

it('shows straight, underground and curved pickups in the List and Diagram pickers', async () => {
    const cases = [
        { why: 'straight belt for omitted geometry', source: fromBelt(), shown: BELT_PICKUP_LAYOUT_LABELS['side-straight'] },
        { why: 'an underground layout to choose', source: fromBelt({ pickup_length: 0.5 }), shown: 'Choose underground layout' },
        { why: 'the measured right-bend layout', source: bend, shown: BELT_PICKUP_LAYOUT_LABELS['bend-right-upstream'] },
    ];
    for (const { source, shown } of cases) {
        const { user, pickers } = showPickers(source);
        expect(pickers.map(picker => picker.textContent)).toEqual([shown, shown]);
        await user.click(pickers[0]);
        expect(screen.getByRole('option', { selected: true }).textContent).toBe(shown);
        expect(screen.queryByText(/0\.5|Not specified|Unverified capture/)).toBeNull();
        cleanup();
    }
});

it('shows no pickup picker for an inserter that does not take from a belt', () => {
    const { container } = show(<PickupTypeSelect source={{ type: 'machine', id: 1 }} entity_label="Inserter 3" onChange={vi.fn()} />);
    expect(container.firstChild).toBeNull();
});

it('sets front-end supply explicitly and clears it when the pickup layout changes', async () => {
    function Editor() {
        const [source, setSource] = useState(fromBelt({ near_lane: 2 }));
        return <>
            <PickupTypeSelect source={source} entity_label="Inserter 3" onChange={setSource} />
            <output aria-label="Configured source">{JSON.stringify(source)}</output>
        </>;
    }
    const { user } = show(<Editor />);
    const layout = () => screen.getByRole('combobox', { name: 'Picks up from, Inserter 3' });
    const supply = () => screen.queryByRole('combobox', { name: 'Front-end supply, Inserter 3' });
    const configured = () => JSON.parse(screen.getByLabelText('Configured source').textContent!);
    expect(supply()).toBeNull();
    await user.click(layout());
    await user.click(screen.getByRole('option', { name: 'Straight belt end — front pickup' }));
    expect(configured()).toEqual(fromBelt({ near_lane: 2, pickup_layout: 'front-straight-end', pickup_length: 1 }));
    await user.click(supply()!);
    await user.click(screen.getByRole('option', { name: 'Full and kept fed' }));
    expect(configured().front_end_supply).toBe('kept_fed');
    await user.click(layout());
    await user.click(screen.getByRole('option', { name: 'Straight belt — side pickup' }));
    expect(supply()).toBeNull();
    expect(configured()).toEqual(fromBelt({ near_lane: 2, pickup_layout: 'side-straight', pickup_length: 1 }));
});

it('keeps unsupported splitter and side-loaded pickups visible in the editor and saved run', () => {
    const cases = [
        { reason: 'splitter', entity_type: 'splitter' },
        { reason: 'side-loaded', entity_type: 'transport-belt' },
    ] as const;
    for (const { reason, entity_type } of cases) {
        const { label, detail } = OUT_OF_SCOPE_PICKUPS[reason];
        const source = fromBelt({ pickup_length: 1, pickup_capture: { status: 'unsupported', entity_type, reason } });
        const { unmount } = showPickers(source);
        const shown = `Not supported: ${label}`;
        expect(lockedPickers(`This imported pickup is not supported. ${detail} ${OUT_OF_SCOPE_PICKUP_SCOPE}`)).toEqual([[shown, 'true'], [shown, 'true']]);
        unmount();
        for (const saved_run of [false, true]) {
            const { unmount } = show(<PickupGeometrySummary build={{ inserters: [inserter(3, { source })] }} saved_run={saved_run} backed_up />);
            expect(screen.getByText('1 belt pickup is not supported and blocks generation.')).toBeDefined();
            // named by what puts it out of scope, never by its entity type
            expect(screen.getByText(`Not supported: Inserter 3 (${label}). ${OUT_OF_SCOPE_PICKUP_SCOPE}`)).toBeDefined();
            expect(screen.queryByText(/\(transport-belt\)|Unverified|Updating the mod alone|backpressure at the belt pickups/)).toBeNull();
            unmount();
        }
        cleanup();
    }
});

it('keeps an unverified imported pickup apart from an out-of-scope one', () => {
    const { unmount } = showPickers(unsupported('bend'));
    const shown = 'Unverified capture';
    expect(lockedPickers('This imported pickup is unverified. A supported capture is required; choosing a default cannot classify it.'))
        .toEqual([[shown, 'true'], [shown, 'true']]);
    expect(screen.queryByText(/out of scope/)).toBeNull();
    unmount();
    show(<PickupGeometrySummary build={{ inserters: [inserter(4, { source: unsupported('bend') }), inserter(5, { source: unsupported('side-loaded') })] }} backed_up={null} />);
    expect(screen.getByText('2 belt pickups need a supported capture before generation. Recorded unsupported or unclassified pickups are retained when this build is saved.')).toBeDefined();
    expect(screen.getByText(`Not supported: Inserter 5 (${OUT_OF_SCOPE_PICKUPS['side-loaded'].label}). ${OUT_OF_SCOPE_PICKUP_SCOPE}`)).toBeDefined();
    expect(screen.getByText('Unverified: Inserter 4 (transport-belt). Paste the blueprint again when the geometry is supported.')).toBeDefined();
});

it('explains the fixed lane of a measured right bend in either editor', () => {
    const belts = [belt(1, { lanes: [{ ingredient: { name: "superconductor", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "holmium-plate", quality: "normal" }, stack_size: 4 }] })];
    show(<>{[false, true].map(compact => <NearLaneSelect key={String(compact)} source={bend} belts={belts} compact={compact} entity_label="Inserter 4" onChange={vi.fn()} />)}</>);
    expect(screen.getAllByRole('combobox', { name: 'Nearest lane of the belt, Inserter 4',
        description: 'The bend layout sets which physical line each lane uses.' })).toHaveLength(2);
});
