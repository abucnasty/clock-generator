// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { parseConfigFromJson, type Config } from 'clock-generator/browser';
import { entityLabel } from 'clock-generator/light';
import automation from 'clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import agricultural from 'clock-generator/resources/config-samples/science/agricultural/agricultural-250.json?raw';
import electromagnetic from 'clock-generator/resources/config-samples/science/electromagnetic/electromagnetic-480.json?raw';
import grenades from 'clock-generator/resources/config-samples/intermediates/grenade/grenade-240-fills-belt-exactly.json?raw';
import rocketFuel from 'clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60.json?raw';
import ironOreVoider from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-exact-speed.json?raw';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startWorker } from '@/test/simulationWorker';
import { modeledDetails } from '@/utils/modelAssumptions';
import type { FuelViewData } from '@/worker/resultTypes';
import type { PrimaryCompletedResponse } from '@/worker/types';
import { FuelPanel } from './FuelPanel';

let send: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => { send = await startWorker([]); }, 60_000);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function generatedClock(sample: string, edit = (config: Config) => config) {
    const response = await send({ type: 'plan', runId: 1, config: edit(parseConfigFromJson(sample)), streamLogs: false });
    return (response as PrimaryCompletedResponse).primary!.alternatives[0];
}
const detailsOf = async (...args: Parameters<typeof generatedClock>) => modeledDetails(await generatedClock(...args)).join('\n');
// the agricultural generation is the slow part of this file: the tests that need it share one
let agricultural_clock: ReturnType<typeof generatedClock> | undefined;
const generatedAgricultural = () => (agricultural_clock ??= generatedClock(agricultural));

describe('what the model checks say of a generated clock', () => {
    it('names a kick start only where a craft gives back the ingredient it takes', async () => {
        expect(await detailsOf(ironOreVoider)).not.toContain('kick start');
        // the machines of the sample take 84 each (the engine's cap: stack 20 and insertion limit 7, + 64), not the 200 asked
        const text = modeledDetails(await generatedAgricultural()).join('\n');
        expect(text.match(/gets a kick start of \d+ pentapod-egg/g)).toEqual(['gets a kick start of 84 pentapod-egg', 'gets a kick start of 84 pentapod-egg']);
        // a request for 0 makes no clock here (the loop never starts), so there is no line to show; the line filter is tested in kickStartSeeds.test.ts
        const base = parseConfigFromJson(agricultural);
        const none = await send({ type: 'plan', runId: 1, config: { ...base, overrides: { ...base.overrides, kick_start_items: 0 } } as Config, streamLogs: false });
        expect((none as PrimaryCompletedResponse).primary).toBeNull();
    }, 60_000);

    const ON_BELT = 'the drop positions in your build are used, and all';
    const NOT_GIVEN = 'was not given, so each is treated as';
    it('says of output lines that the drops ran on the belt, and names the one drop that fell back', async () => {
        const text = await detailsOf(electromagnetic, config => {
            const { drops, ...lines } = config.output_lines as { drops: { inserter: number; copy: number }[]; fallbacks: object[] };
            const [first, ...others] = drops;
            return { ...config, output_lines: { ...lines, drops: others, fallbacks: [{ inserter: first.inserter, copy: first.copy, entity: null, rule: 'drop-no-rule', reason: 'r' }] } } as Config;
        });
        expect(text.split(`${ON_BELT} its inserters drop onto it together.`)).toHaveLength(2);
        expect(text).not.toContain(NOT_GIVEN);
        expect(text).toMatch(/: the drop positions in your build are used, except for the [^,;]*inserter 11\)[^,;]*, treated as dropping onto its own stretch of empty belt; two that share/);
    }, 60_000);

    it('says of a stated output belt that all copies drop onto it, and of the same build without one what it says today', async () => {
        expect(await detailsOf(automation)).toContain(`${ON_BELT} copies drop onto it together.`);
        const without = await detailsOf(automation, config => ({ ...config, output_belt: undefined }));
        expect(without).toContain(NOT_GIVEN);
        expect(without).not.toContain(ON_BELT);
    }, 60_000);

    it('says nothing of the drops of a stated output belt whose check with the copies was not run', async () => {
        // a window of one swing in a long window cycle: the input inserter cannot keep the machine at its rate
        const clock = await generatedClock(automation, config => ({ ...config, inserters: config.inserters.map((inserter, index) => index > 0 ? inserter
            : { ...inserter, overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 5 }], window_cycle_ticks: 240 } } }) }) as Config);
        expect(clock.checkedLanes?.line.run_with_copies).toBe(false);
        expect(clock.assumptions!.outputDrops.map(({ beltId, mode }) => [beltId, mode])).toContainEqual([2, 'unchecked-belt']);
        expect(modeledDetails(clock).join('\n')).not.toMatch(/positions in your build|empty belt/);
    }, 60_000);

    it('says of a belt whose every drop fell back that each is treated alone', async () => {
        const text = await detailsOf(electromagnetic, config => {
            const { drops, fallbacks } = config.output_lines as { drops: { inserter: number; copy: number }[]; fallbacks: object[] };
            return { ...config, output_lines: { fallbacks: [...fallbacks, ...drops.map(({ inserter, copy }) => ({ inserter, copy, entity: null, rule: 'drop-no-rule', reason: 'r' }))] } } as Config;
        });
        expect(text).toContain('each output inserter is treated as dropping onto its own stretch of empty belt');
        expect(text).not.toContain(NOT_GIVEN);
        expect(text).not.toContain(ON_BELT);
    }, 60_000);

    it('keeps the sentence of drops stated on the inserters', async () => {
        const text = await detailsOf(grenades);
        expect(text).toContain('the drop positions you gave are used to space the drops');
        expect(text).not.toContain(ON_BELT);
    }, 60_000);
});

describe('the fuel panel of a generated clock', () => {
    let fuel: FuelViewData;
    beforeAll(async () => { fuel = (await generatedClock(rocketFuel)).fuelView!; }, 60_000);

    /** The windows drawn for each fuel inserter of `view`, as [x, width] */
    function windowsOf(view: FuelViewData) {
        const { container } = render(<FuelPanel fuel={view} />);
        return view.plan.inserters.map(({ inserter_number }) =>
            [...container.querySelectorAll(`svg[aria-label^="${entityLabel('inserter', inserter_number)} "] rect`)]
                .map(rect => [Number(rect.getAttribute('x')), Number(rect.getAttribute('width'))]));
    }

    it('draws the enable windows over the start of each swing', () => {
        const windows = windowsOf(fuel);
        fuel.plan.inserters.forEach(({ inserter_id }, index) => {
            const swings = fuel.run!.swings[inserter_id];
            expect(swings.length).toBeGreaterThan(0);
            expect(swings.map(swing => swing.start).filter(start => !windows[index].some(([x, width]) => start >= x && start < x + width)), inserter_id).toEqual([]);
        });
        expect(windows[fuel.plan.inserters.findIndex(it => it.inserter_number === 10)][0][0]).toBe(62);
    });

    it('draws no windows for a saved result without the tick of the clock', () => {
        expect(windowsOf({ ...fuel, run: { ...fuel.run!, clockTickAtStart: undefined } }).flat()).toEqual([]);
    });

    it('says the limit of each machine in its own row', () => {
        const [first, ...others] = fuel.plan.machines;
        const machines = [{ ...first, insertion_limit: 9, insertion_limit_lasts_ticks: 2400, insertion_limit_lasted_at_least_ticks: undefined },
            { ...first, machine_id: 'other', insertion_limit: 1, insertion_limit_lasted_at_least_ticks: 120 }, ...others];
        const { container } = render(<FuelPanel fuel={{ ...fuel, plan: { ...fuel.plan, machines } }} />);
        const cells = [...container.querySelectorAll('td, th')].map(cell => cell.textContent.replaceAll('\u00a0', ' '));
        expect(cells.filter(text => /^Limit|items?, /.test(text)).slice(0, 3)).toEqual(['Limit lasts', '9 items, 2400 ticks (40 s)', '1 item, at least 120 ticks (2 s)']);
    });
});
