// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { show } from '@/test/fixtures';
import { MILITARY_240, viewsOf } from '@/test/checkedLanesFixtures';
import { fullClockName } from '@/utils/strategyNames';
import { INSTALL_COPY } from '@/utils/installSteps';
import type { GeneratedFor } from '@/utils/resultsStaleness';
import { InstallClockDialog } from './InstallClockDialog';

const clock = viewsOf(MILITARY_240)[MILITARY_240.selected_index];
/** The dialog open on `selected`, with no install facts or schedule unless `scheduled` gives them */
const open = (selected: ClockAlternativeView, scheduled: Partial<ClockAlternativeView> = {}, stale_for: GeneratedFor | null = null) => show(<InstallClockDialog open onClose={() => {}} selected={{ ...selected, install: { book: false, wiring: [], drills: [], lines: {} }, stateTransitionHistory: { entities: [], reasons: [], total_duration_ticks: 0 }, clockWindows: {}, ...scheduled } as unknown as ClockAlternativeView}
    blueprint_string={null} stale_for={stale_for} copy_label="Copy blueprint" copied={false} onCopy={() => {}} />);

describe('the install dialog\'s line', () => {
    /** The line under the dialog's title */
    const lineOf = (selected: ClockAlternativeView, scheduled: Partial<ClockAlternativeView> = {}) => {
        open(selected, scheduled);
        return screen.getByText(/ wakeups\/min/).textContent;
    };

    it('says swings and wakeups of a clock made for a belt, and no belt word', () => {
        expect(clock.beltLabel).toBe('backed-up');
        expect(lineOf({ ...clock, cycleTicks: 120 })).toBe('2 output swings in a row · 634 wakeups/min');
    });

    it('says the same of a clock where no clocked inserter picks up from a belt', () => {
        expect(lineOf({ ...clock, cycleTicks: 120, beltLabel: '', belt: undefined })).toBe('2 output swings in a row · 634 wakeups/min');
    });

    it('describes distinct enable windows in the swing count tooltip', () => {
        lineOf(clock, {
            // One window wraps around the boundary. The feeder's window has a different count.
            outputInserterIds: ['inserter:1'],
            cycleTicks: 120,
            simulationDurationTicks: 120,
            install: { book: false, wiring: [[1], [2]], drills: [], lines: {} },
            clockWindows: {
                'inserter:1': [{ start: 0, end: 2 }, { start: 40, end: 42 }, { start: 117, end: 119 }],
                'inserter:2': [{ start: 10, end: 14 }],
            },
        });
        expect(screen.getByText('2 output swings in a row', { exact: true }).getAttribute('title'))
            .toContain('Each output inserter has 2 enable windows a period');
        expect(screen.getByRole('dialog').textContent).not.toContain('2 enable windows');
    });
});

describe('the install dialog\'s caption and warning', () => {
    it('gives one output count in the line and in the name, for a fraction of a swing and for unequal machines', () => {
        for (const [counts, range] of [
            [{ cycleTicks: 10, simulationDurationTicks: 1440, terminalSwingCount: 3, outputSwingsByMachine: [450, 450] }, '3–4'],
            [{ cycleTicks: 10_080, simulationDurationTicks: 10_080, terminalSwingCount: 7, outputSwingsByMachine: [4, 10] }, '4–10'],
        ] as const) {
            const { unmount } = open({ ...clock, ...counts });
            expect(document.body.textContent!.match(/[\d–]+ output swings in a row/g)).toEqual(Array(2).fill(`${range} output swings in a row`));
            unmount();
        }
    });

    it('names the clock in full with its chips, and leaves the Factorio version to the import step', () => {
        open(clock);
        expect(screen.getByText(fullClockName(clock)).textContent).toBe(fullClockName(clock));
        expect(document.body.textContent).not.toContain('The blueprint needs Factorio 2.1 or later.');
    });

    it('says a deadlock risk with the inserters and the machine it names, and not how a deadlock comes about', () => {
        const what = 'Inserters 1 and 2 both bring iron plate to the machine 3 that makes gears; inserter 1 also brings coal.';
        const note = `Deadlock risk: ${what} An inserter that starts picking up an item the other has already filled the machine with holds its hand until the machine has room.`;
        open({ ...clock, deadlockRisk: note, insights: [...clock.insights, { id: 'deadlock-risk', scope: 'build', title: 'This build has a deadlock risk: two inserters bring the same item', what, why: 'Why.', explanation: 'Explanation.' }] });
        const alert = screen.getByRole('alert');
        expect(alert.textContent).toContain(`Deadlock risk: ${what}`);
        expect(alert.textContent).not.toContain('An inserter that starts picking up');
    });
});

describe('the install dialog\'s steps and wiring reference', () => {
    const wired = { install: { book: false, wiring: [[1]], drills: [], lines: {} } } as unknown as Partial<ClockAlternativeView>;

    it('opens the wiring reference from the wire step of a clock for the current build', async () => {
        const { user } = open(clock, wired);
        expect(document.querySelector('[data-install-step="wire"]')).not.toBeNull();
        expect(document.querySelector('[data-install-stale]')).toBeNull();
        await user.click(screen.getByRole('button', { name: 'View wiring reference' }));
        expect(screen.getByRole('tab', { name: 'Wiring reference' }).getAttribute('aria-selected')).toBe('true');
        expect(screen.getByRole('list', { name: INSTALL_COPY.wiringCaption })).toBeTruthy();
    });

    it('shows no step and no wiring of clocks made for an earlier build, only the line to generate again', () => {
        open(clock, wired, { key: 'earlier', generatedAt: 0 } as unknown as GeneratedFor);
        expect(document.querySelector('[data-install-step]')).toBeNull();
        expect(document.querySelector('[data-wiring-list]')).toBeNull();
        expect(document.querySelector('[data-install-stale]')?.textContent).toBe(INSTALL_COPY.stale);
        expect(screen.getByRole('dialog').textContent?.split(INSTALL_COPY.stale)).toHaveLength(3);
    });
});
