// Generates a clock in a real browser as a player would (Try an example, Logistic science pack, Generate), once on
// the dev server and once on the production build, and fails on any error the page or a worker reports, or when no
// clock comes. The unit tests run under Node, where the engine finds globals a browser does not have: #258 read
// process.env in the engine, and every Generate on the dev server failed with "process is not defined" while every
// check passed. The production build replaces `process.env` with `{}`, so only the dev server shows that one; the
// production build is what is deployed. On the production build it also generates the utility, chemical and
// electromagnetic science examples with the Rust core's switch off and on (`?core=`, src/worker/coreTally.ts), and the
// first of them with no switch, and holds them to the same results.
// Needs the engine built and the game data and examples copied, which `npm run build` does, and, once,
// `npx playwright install --only-shell chromium`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';

// one machine and two inserters, so quick, and its generation runs the as-built check that read process.env
// (automation science's does not reach it)
const EXAMPLE = /^Logistic science pack/;
const TIMEOUT_MS = 60_000;

const root = fileURLToPath(new URL('..', import.meta.url));
for (const file of ['public/data-filtered.json', 'public/examples/index.json', 'dist/index.html']) {
    if (!existsSync(new URL(`../${file}`, import.meta.url))) {
        console.error(`${file} is missing: run \`npm run build\` first`);
        process.exit(1);
    }
}

/**
 * The production build's workers are one file each, which nothing imports: WebKit (Safari, and every browser on iOS)
 * loads a worker's file a second time when a chunk imports it, and that second copy takes over the worker's messages
 * and never answers them, so the page hung on "Loading Factorio data..." there. Chromium shares the one copy, so the
 * runs below cannot see it. Returns what breaks the rule.
 */
function splitWorkers() {
    const assets = fileURLToPath(new URL('../dist/assets/', import.meta.url));
    const scripts = readdirSync(assets).filter((file) => file.endsWith('.js'));
    const workers = scripts.filter((file) => /\.worker-[\w-]+\.js$/.test(file));
    if (workers.length === 0) return ['dist/assets holds no worker file'];
    const problems = [];
    for (const file of scripts) {
        const code = readFileSync(`${assets}${file}`, 'utf8');
        for (const worker of workers) {
            if (file !== worker && code.includes(`./${worker}`)) problems.push(`${file} imports the worker file ${worker}`);
        }
        if (workers.includes(file) && /\bimport\s*\(|\bfrom\s*["']\.\//.test(code)) problems.push(`the worker file ${file} imports another chunk`);
    }
    return problems;
}

/** Generates the example on the page at `url`; returns the errors, none when a clock came */
async function generateAt(browser, url) {
    const errors = [];
    let reportError = () => {};
    const failed = new Promise((resolve) => {
        reportError = (error) => {
            errors.push(error);
            resolve();
        };
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    // an error a worker throws and does not catch reaches only the Worker object on the page, which the pool may handle
    // by starting another; this logs it first
    await page.addInitScript(() => {
        const PageWorker = window.Worker;
        window.Worker = class extends PageWorker {
            constructor(...args) {
                super(...args);
                this.addEventListener('error', (event) => console.error(`Uncaught in a worker: ${event.message}`));
            }
        };
    });
    page.on('pageerror', (error) => reportError(`page: ${error.message}`));
    page.on('console', (message) => {
        if (message.type() === 'error') {
            reportError(`${message.worker() ? 'worker' : 'page'} console: ${message.text()}`);
        }
    });

    let finished = false;
    try {
        await page.goto(url);
        await page.getByRole('button', { name: 'Try an example' }).click();
        await page.getByRole('dialog').getByRole('button', { name: EXAMPLE }).click();
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        // the selected clock's blueprint, which only a finished generation has
        await Promise.race([
            page.getByRole('button', { name: 'Copy blueprint' }).waitFor().then(() => {
                finished = true;
            }),
            failed,
        ]);
        if (errors.length > 0) {
            // what the page itself says went wrong
            for (const alert of await page.getByRole('alert').allInnerTexts()) {
                errors.push(`alert on the page: ${alert}`);
            }
        }
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
    } finally {
        await page.close();
    }
    if (!finished && errors.length === 0) {
        errors.push('no clock and no error');
    }
    return errors;
}

/**
 * The cold start switch in Advanced: off on a build that names no start, on after a click (the section then counts it,
 * "Advanced · 1 set"), off again after a second. With `SWITCH_SHOTS` set to a folder, a screenshot of each state goes there.
 */
async function coldStartSwitchAt(browser, url) {
    const errors = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
    page.on('console', (message) => {
        if (message.type() === 'error') errors.push(`${message.worker() ? 'worker' : 'page'} console: ${message.text()}`);
    });
    const shots = process.env.SWITCH_SHOTS;
    const shoot = async (state) => {
        if (shots) await page.locator('[data-build-anchor="advanced"]').screenshot({ path: `${shots}/cold-start-switch-${state}.png` });
    };
    try {
        await page.goto(url);
        await page.getByRole('button', { name: 'Try an example' }).click();
        await page.getByRole('dialog').getByRole('button', { name: EXAMPLE }).click();
        const advanced = page.getByRole('button', { name: /^Advanced/ });
        await advanced.click();
        const toggle = page.getByRole('switch', { name: 'Judge from the cold start' });
        await toggle.waitFor();
        for (const [state, checked] of [['default', false], ['cold', true], ['default-again', false]]) {
            if (state !== 'default') await toggle.click();
            if (await toggle.isChecked() !== checked) errors.push(`the cold start switch is ${checked ? 'off' : 'on'} in the state "${state}"`);
            const counted = (await advanced.innerText()).includes('1 set');
            if (counted !== checked) errors.push(`Advanced ${counted ? 'counts' : 'does not count'} a setting in the state "${state}"`);
            if (state !== 'default-again') await shoot(state);
        }
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
    } finally {
        await page.close();
    }
    return errors;
}

/**
 * The result text that names the start (Model and tested starts) after a generation: the backpressure start by default,
 * the cold start only when the switch was on for it. With `SWITCH_SHOTS` set to a folder, a screenshot of the text goes there.
 */
async function startTextAt(browser, url, cold) {
    const errors = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
    try {
        await page.goto(url);
        await page.getByRole('button', { name: 'Try an example' }).click();
        await page.getByRole('dialog').getByRole('button', { name: EXAMPLE }).click();
        if (cold) {
            const advanced = page.locator('[data-build-anchor="advanced"]');
            await advanced.getByRole('button', { name: /^Advanced/ }).click();
            await advanced.locator(':scope > .MuiAccordion-root > .MuiCollapse-entered').waitFor({ state: 'visible', timeout: TIMEOUT_MS });
            await advanced.getByRole('switch', { name: 'Judge from the cold start' }).click();
        }
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByRole('button', { name: 'Copy blueprint' }).waitFor();
        const results = page.getByRole('button', { name: 'Results', exact: true });
        if (await results.getAttribute('aria-pressed') !== 'true') await results.click();
        await page.getByRole('tab', { name: 'Overview' }).click();
        const model = page.locator('[data-model-assumptions]');
        await model.waitFor({ state: 'visible' });
        if (!(await model.innerText()).includes('Tested from')) await model.getByText('Model and tested starts').click();
        const text = await model.innerText();
        const [said, notSaid] = cold ? ['Tested from a cold start', 'backpressure start'] : ['Tested from the backpressure start', 'cold start'];
        if (!text.includes(said)) errors.push(`the result text lacks "${said}": ${text.slice(0, 160)}`);
        if (text.includes(notSaid)) errors.push(`the result text says "${notSaid}" where the switch is ${cold ? 'on' : 'off'}`);
        const card = page.locator('[data-result-card]');
        if ((await card.innerText()).includes(cold ? 'backpressure start' : 'cold start')) errors.push('the result card names the other start');
        if (process.env.SWITCH_SHOTS) await model.screenshot({ path: `${process.env.SWITCH_SHOTS}/result-text-${cold ? 'cold' : 'default'}.png` });
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
    } finally {
        await page.close();
    }
    return errors;
}

/**
 * The two number fields of Advanced (LCM Override, Force Output Swings) line up: at 1440 px their boxes start on one line
 * and so do their help texts; at 390 px they stack, each with the same gap from label to box and from box to help text.
 * With `SWITCH_SHOTS` set to a folder, a screenshot of the panel at each width goes there.
 */
async function numberFieldsAlignAt(browser, url) {
    const errors = [];
    const shots = process.env.SWITCH_SHOTS;
    for (const [width, stacked] of [[1440, false], [390, true]]) {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(TIMEOUT_MS);
        page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
        try {
            await page.goto(url);
            await page.getByRole('button', { name: 'Try an example' }).click();
            await page.getByRole('dialog').getByRole('button', { name: EXAMPLE }).click();
            await page.getByRole('button', { name: /^Advanced/ }).click();
            const lcm = page.getByRole('spinbutton', { name: 'LCM Override' });
            const force = page.getByRole('spinbutton', { name: 'Force Output Swings' });
            await force.waitFor();
            // the accordion opens with a transition: wait until the boxes stop moving
            await page.waitForFunction(() => {
                const box = document.querySelector('[data-build-anchor="advanced"] input[type="number"]')?.getBoundingClientRect();
                window.__lastTop = [window.__lastTop?.[1], box?.top];
                return box && window.__lastTop[0] === window.__lastTop[1];
            }, undefined, { polling: 200 });
            const parts = (input) => input.evaluate((element) => {
                const top = (el) => el.getBoundingClientRect().top;
                const bottom = (el) => el.getBoundingClientRect().bottom;
                const box = element.closest('.MuiInputBase-root');
                const label = element.labels[0];
                const help = document.getElementById(element.getAttribute('aria-describedby') ?? '');
                return { label: { top: top(label), bottom: bottom(label) }, box: { top: top(box), bottom: bottom(box) }, help: { top: top(help) } };
            });
            const [a, b] = [await parts(lcm), await parts(force)];
            const near = (x, y) => Math.abs(x - y) < 0.5;
            if (!stacked) {
                if (!near(a.box.top, b.box.top)) errors.push(`at ${width} px the boxes start ${Math.abs(a.box.top - b.box.top).toFixed(1)} px apart`);
                if (!near(a.help.top, b.help.top)) errors.push(`at ${width} px the help texts start ${Math.abs(a.help.top - b.help.top).toFixed(1)} px apart`);
            } else {
                if (!(a.label.top < a.box.top && a.box.top < a.help.top && a.help.top < b.label.top && b.label.top < b.box.top && b.box.top < b.help.top)) {
                    errors.push(`at ${width} px the fields do not stack as label, box, help text, one field after the other`);
                }
                if (!near(a.box.top - a.label.top, b.box.top - b.label.top) || !near(a.help.top - a.box.bottom, b.help.top - b.box.bottom)) {
                    errors.push(`at ${width} px the two fields space their label, box and help text differently`);
                }
            }
            if (shots) await page.locator('[data-build-anchor="advanced"]').screenshot({ path: `${shots}/number-fields-${width}.png` });
        } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error));
        } finally {
            await page.close();
        }
    }
    return errors;
}

/** Reproduces fullscreen output-route repair while a machine draft is dirty. */
async function repairOutputFocusAt(browser, url) {
    const errors = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    await page.addInitScript(() => {
        const PageWorker = window.Worker;
        window.Worker = class extends PageWorker {
            constructor(...args) {
                super(...args);
                this.addEventListener('error', (event) => console.error(`Uncaught in a worker: ${event.message}`));
            }
        };
    });
    page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
    page.on('console', (message) => {
        if (message.type() === 'error') {
            errors.push(`${message.worker() ? 'worker' : 'page'} console: ${message.text()}`);
        }
    });

    const config = {
        format: 1,
        setpoint: { item: 'supercapacitor', items_per_second: 0.1, copies: 1 },
        machines: [
            { id: 1, recipe: 'processing-unit-recycling', crafting_speed: 1, productivity: 0, prototype: 'recycler', result_target: { type: 'machine', id: 2 } },
            { id: 2, recipe: 'supercapacitor', crafting_speed: 1, productivity: 50, prototype: 'electromagnetic-plant' },
        ],
        chests: [{ id: 1, type: 'infinity-chest', remove_unfiltered_items: false }],
        inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, filters: ['advanced-circuit'], stack_size: 1 }],
        belts: [],
    };

    const importBuild = async (name, value) => {
        await page.getByRole('button', { name: 'More options' }).click();
        await page.getByRole('menuitem', { name: 'Open configuration file…' }).click();
        await page.locator('input[type="file"]').setInputFiles({
            name,
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(value)),
        });
        await page.getByRole('button', { name: 'Configure', exact: true }).click();
    };

    const scrapConfig = {
        format: 1,
        setpoint: { item: 'scrap', items_per_second: 0.5, copies: 1, counts: 'destroyed' },
        machines: [{ id: 1, recipe: 'scrap-recycling', crafting_speed: 0.5, productivity: 300, prototype: 'recycler', result_target: { type: 'chest', id: 1 } }],
        chests: [{ id: 1, type: 'infinity-chest', remove_unfiltered_items: true }],
        inserters: [],
        belts: [],
    };

    try {
        await page.goto(url);

        // Cover the same dirty route repair while the diagram is inline and fullscreen.
        for (const fullscreenMode of [false, true]) {
            await importBuild('output-route-focus.json', config);

            const machineRow = page.locator('#entity-machine-1');
            await machineRow.getByRole('button', { name: 'Entity details for Machine 1', exact: true }).click();
            await machineRow.getByRole('tab', { name: 'Output Routes', exact: true }).click();
            await machineRow.getByText('No route for this item').waitFor();
            await page.getByRole('button', { name: 'Diagram beta view' }).click();
            if (fullscreenMode) await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
            const diagram = fullscreenMode ? page.getByRole('dialog', { name: 'Flow Diagram' }) : page;
            const sourceNode = diagram.getByRole('group', {
                name: 'Machine 1, makes processing unit recycling, puts its results into Machine 2', exact: true,
            });
            await sourceNode.waitFor();
            await sourceNode.click();

            const editor = page.getByRole('dialog', { name: 'Machine 1' });
            await editor.getByRole('textbox', { name: 'Crafting Speed', exact: true }).fill('2');
            await editor.getByRole('button', { name: 'Fix output route' }).click();
            await page.getByRole('dialog', { name: "Discard changes to Machine 1?" }).getByRole('button', { name: 'Discard', exact: true }).click();

            await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0);
            try {
                await page.waitForFunction(expectedId => document.activeElement instanceof HTMLElement
                    && document.activeElement.id === expectedId,
                'validation-issue-chest:1:removal-disabled', { timeout: TIMEOUT_MS });
            } catch (error) {
                const state = await page.evaluate(expectedId => {
                    const active = document.activeElement;
                    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
                    return {
                        activeTag: active instanceof HTMLElement ? active.tagName : '',
                        activeId: active instanceof HTMLElement ? active.id : '',
                        dialogCount: dialogs.length,
                        dialogLabels: dialogs.map(dialog => ({
                            ariaLabel: dialog.getAttribute('aria-label'),
                            labelledBy: dialog.getAttribute('aria-labelledby'),
                            text: dialog.textContent?.trim().slice(0, 120),
                        })),
                        expectedTargetExists: !!document.getElementById(expectedId),
                        buildViews: [...document.querySelectorAll('[aria-label="How the build is shown"] button')].map(button => ({
                            label: button.getAttribute('aria-label'),
                            pressed: button.getAttribute('aria-pressed'),
                        })),
                        expectedTargetText: document.getElementById(expectedId)?.textContent?.trim(),
                    };
                }, 'validation-issue-chest:1:removal-disabled');
                throw new Error(`timed out waiting for the chest issue to receive focus after ${fullscreenMode ? 'fullscreen' : 'inline'} repair: ${error instanceof Error ? error.message : String(error)}; state=${JSON.stringify(state)}`);
            }
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const focus = await page.evaluate(() => {
                const target = document.activeElement;
                const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : null;
                const style = target instanceof HTMLElement ? getComputedStyle(target) : null;
                return {
                    id: target instanceof HTMLElement ? target.id : '',
                    visible: !!rect && rect.width > 0 && rect.height > 0 && style?.display !== 'none' && style?.visibility !== 'hidden',
                };
            });
            if (focus.id !== 'validation-issue-chest:1:removal-disabled' || !focus.visible) {
                throw new Error(`after discarding the ${fullscreenMode ? 'fullscreen' : 'inline'} machine draft, focus was ${JSON.stringify(focus)}`);
            }

            await page.getByRole('button', { name: 'Enable Remove unfiltered items for Chest 1' }).click();
            await page.getByRole('button', { name: 'List view' }).click();
            const repairedDetails = machineRow.getByRole('button', { name: 'Entity details for Machine 1', exact: true });
            if (await repairedDetails.getAttribute('aria-expanded') !== 'true') await repairedDetails.click();
            await machineRow.getByRole('tab', { name: 'Output Routes', exact: true }).click();
            await page.waitForFunction(() => {
                const row = document.querySelector('#entity-machine-1');
                return !!row && row.textContent?.includes('Speed 1×') && !row.textContent.includes('No route for this item');
            });
        }

        // Twelve direct outputs exercise the fully visible result card and per-machine output details.
        await importBuild('scrap-direct-outputs.json', scrapConfig);
        await page.getByRole('button', { name: 'Diagram beta view' }).click();
        await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
        const fullscreen = page.getByRole('dialog', { name: 'Flow Diagram' });
        const showRates = fullscreen.getByRole('button', { name: 'Show rates' });
        if (await showRates.getAttribute('aria-pressed') !== 'true') await showRates.click();
        await fullscreen.getByRole('button', { name: 'Fit View' }).click();
        const directNote = fullscreen.getByRole('note', { name: /^Direct:/ });
        await directNote.waitFor();
        const expectedItems = [
            'Advanced circuit', 'Battery', 'Concrete', 'Copper cable', 'Holmium ore', 'Ice', 'Iron gear wheel',
            'Low density structure', 'Processing unit', 'Solid fuel', 'Steel plate', 'Stone',
        ];
        const expectedRates = new Map([
            ['Advanced circuit', '0.3/s out'], ['Battery', '0.4/s out'], ['Concrete', '0.6/s out'], ['Copper cable', '0.3/s out'],
            ['Holmium ore', '0.1/s out'], ['Ice', '0.5/s out'], ['Iron gear wheel', '2/s out'],
            ['Low density structure', '0.1/s out'], ['Processing unit', '0.2/s out'], ['Solid fuel', '0.7/s out'],
            ['Steel plate', '0.4/s out'], ['Stone', '0.4/s out'],
        ]);
        const noteName = await directNote.getAttribute('aria-label') ?? '';
        const missingItems = expectedItems.filter(item => !noteName.includes(item));
        if (missingItems.length > 0) throw new Error(`Direct output label omits ${missingItems.join(', ')}: ${noteName}`);
        const card = await directNote.evaluate(element => {
            const rect = element.getBoundingClientRect();
            const children = [...element.children].map(child => {
                const row = child.getBoundingClientRect();
                return { text: child.textContent?.trim() ?? '', fits: row.top >= rect.top && row.bottom <= rect.bottom && row.left >= rect.left && row.right <= rect.right };
            });
            const style = getComputedStyle(element);
            return { width: rect.width, height: rect.height, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight,
                overflowY: style.overflowY, children };
        });
        if (card.scrollHeight > card.clientHeight + 1 || ['auto', 'scroll'].includes(card.overflowY)
            || expectedItems.some(item => !card.children.some(child => child.text.includes(item) && child.fits))) {
            throw new Error(`Direct output card does not show every result without internal scrolling: ${JSON.stringify(card)}`);
        }
        const outputGroup = fullscreen.getByRole('group', { name: 'Output capacities per machine' });
        await outputGroup.waitFor();
        await page.waitForFunction(() => {
            const dialog = [...document.querySelectorAll('[role="dialog"]')].find(element => element.getAttribute('aria-labelledby') === 'diagram-fullscreen-title');
            return !!dialog?.querySelector('[aria-label="Output capacities per machine"] [role="group"]');
        }, undefined, { timeout: TIMEOUT_MS });
        const machineRows = await outputGroup.getByRole('group').allInnerTexts();
        if (machineRows.length !== 12) throw new Error(`Expected 12 detailed machine result rows, got ${machineRows.length}: ${machineRows.join(' | ')}`);
        const missingRows = expectedItems.flatMap(item => {
            const row = machineRows.find(text => text.toLowerCase().includes(item.toLowerCase()));
            const rate = expectedRates.get(item);
            return !row || !row.split('\n').map(line => line.trim()).includes(rate) ? [`${item} (${rate})`] : [];
        });
        if (missingRows.length) throw new Error(`Machine output details omit result rates: ${missingRows.join(', ')}; rows=${machineRows.join(' | ')}`);
        const expectedRows = machineRows.filter(row => row.includes('Expected'));
        if (!expectedRows.length) {
            throw new Error(`Machine output details omit stochastic expectation markers: ${machineRows.join(' | ')}`);
        }
        await fullscreen.getByRole('button', { name: 'Exit fullscreen' }).click();

        if (errors.length > 0) throw new Error(errors.join('\n'));
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
    } finally {
        await page.close();
    }
    return errors;
}

/**
 * The examples the core answers runs of (the logistic one it refuses whole): utility science, chemical science (its rate a
 * pair, so its runs ask for an exact window cycle) and electromagnetic science (the lane check's run of one copy alone, ladder
 * runs read to their end); and the prefix of the core's console lines (coreTally.ts)
 */
const CORE_EXAMPLES = [/^Utility science pack/, /^Chemical science pack/, /^Electromagnetic science pack/];
const CORE_LOG_PREFIX = 'clock-generator core:';

/**
 * Generates `example` with `search` in the address and gives what the page's workers posted of it (the plan, the
 * primary clock and each task's run, in order, as text), the result card's text, the core's console lines and the addresses
 * the page asked for. With `oneWorker`, the pool has one worker, so that the runs come in one order and can be compared
 * message for message; else the page's own pool.
 */
async function generateWithCore(browser, url, search, oneWorker, example) {
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS * 3);
    const errors = [];
    const lines = [];
    const requests = [];
    page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
    page.on('console', (message) => {
        const text = message.text();
        if (text.startsWith(CORE_LOG_PREFIX)) lines.push(JSON.parse(text.slice(CORE_LOG_PREFIX.length)));
        else if (message.type() === 'error') errors.push(`${message.worker() ? 'worker' : 'page'} console: ${text}`);
    });
    page.on('request', (request) => requests.push(request.url()));
    await page.addInitScript((one) => {
        if (one) Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 2 });
        // what the workers post of a generation, as text that keeps Maps and Sets apart from plain objects
        const keep = (key, value) => value instanceof Map ? { '~map': [...value] } : value instanceof Set ? { '~set': [...value] } : value === undefined ? '~undefined' : value;
        window.__generated = [];
        // plans and tasks sent, and their results received: the generation is over when they are equal and stay so
        window.__inFlight = { sent: 0, received: 0 };
        const PageWorker = window.Worker;
        window.Worker = class extends PageWorker {
            constructor(...args) {
                super(...args);
                this.addEventListener('error', (event) => console.error(`Uncaught in a worker: ${event.message}`));
                this.addEventListener('message', (event) => {
                    const type = event.data?.type;
                    if (['planned', 'primary-completed', 'task-completed'].includes(type)) window.__generated.push(JSON.stringify(event.data, keep));
                    if (type === 'primary-completed' || type === 'task-completed' || (type === 'error' && event.data.runId !== undefined)) window.__inFlight.received++;
                });
            }
            postMessage(message, ...rest) {
                if (message?.type === 'plan' || message?.type === 'task') window.__inFlight.sent++;
                return super.postMessage(message, ...rest);
            }
        };
    }, oneWorker);
    try {
        await page.goto(`${url}${search}`);
        await page.getByRole('button', { name: 'Try an example' }).click();
        await page.getByRole('dialog').getByRole('button', { name: example }).click();
        const started = Date.now();
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByRole('button', { name: 'Copy blueprint' }).waitFor();
        // every plan and task sent has its result, and no other is sent for half a second
        let settled = 0;
        const deadline = Date.now() + TIMEOUT_MS * 3;
        while (settled < 5) {
            if (Date.now() > deadline) throw new Error('the generation did not end');
            const { sent, received } = await page.evaluate(() => window.__inFlight);
            settled = sent > 0 && sent === received ? settled + 1 : 0;
            await page.waitForTimeout(100);
        }
        const seconds = (Date.now() - started) / 1000;
        // with a switch, the generation's console line comes with its last result
        if (search !== '' && !lines.some((line) => line.outcome !== undefined)) await page.waitForTimeout(1000);
        const generated = await page.evaluate(() => window.__generated);
        const card = await page.locator('[data-result-card]').innerText();
        return { errors, lines, requests, generated, card, seconds };
    } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        return { errors, lines, requests, generated: [], card: '', seconds: 0 };
    } finally {
        await page.close();
    }
}

/**
 * The Rust core behind its switch (coreTally.ts), on each of `CORE_EXAMPLES`, one worker each: `?core=off` and `?core=on`
 * generate the same plan, clocks and results, message for message; with `?core=on` the core answered runs, with no panic
 * and no member read that it was not asked for, and with `?core=off` the page asks for neither the module nor the radius
 * table. On the first example, with no `core` in the address, the page asks for neither, writes none of the core's lines
 * and gives the results of `?core=off`. Across the examples, the core answered ladder runs (the hook above the run seam).
 * The worker test under Node (core.samples.test.ts) checks the core on the page's own pool code.
 */
async function coreSwitchAt(browser, url) {
    const problems = [];
    let ladder = 0;
    for (const [position, example] of CORE_EXAMPLES.entries()) {
        const label = example.source.replace(/^\^/, '');
        const runs = {};
        const kinds = [['core=off', '?core=off'], ['core=on', '?core=on']];
        if (position === 0) kinds.unshift(['no switch', '']);
        for (const [name, search] of kinds) {
            const run = await generateWithCore(browser, url, search, true, example);
            runs[name] = run;
            problems.push(...run.errors.map((error) => `${label}, ${name}: ${error}`));
            const summary = run.lines.find((line) => line.outcome !== undefined);
            console.log(`  ${label}, ${name}: ${run.seconds.toFixed(1)} s in the test, load ${loadavg()[0].toFixed(2)}, ${run.generated.length} results${summary ? `, console: ${JSON.stringify(summary)}` : ''}`);
        }
        const asked = (run) => run.requests.filter((it) => /\.wasm(\?|$)|pickup-radius/.test(it));
        if (asked(runs['core=off']).length > 0) problems.push(`${label}: with core=off the page asked for ${asked(runs['core=off']).join(', ')}`);
        if (asked(runs['core=on']).length === 0) problems.push(`${label}: with core=on the page did not ask for the module`);
        const base = runs['core=off'].generated;
        if (base.length === 0) problems.push(`${label}: with core=off the workers posted no result`);
        const others = ['core=on'];
        if (runs['no switch'] !== undefined) {
            others.push('no switch');
            if (asked(runs['no switch']).length > 0) problems.push(`${label}: with no switch the page asked for ${asked(runs['no switch']).join(', ')}`);
            if (runs['no switch'].lines.length > 0) problems.push(`${label}: with no switch the console has the core's lines: ${JSON.stringify(runs['no switch'].lines)}`);
        }
        for (const name of others) {
            const other = runs[name].generated;
            const at = base.findIndex((text, index) => text !== other[index]);
            if (other.length !== base.length || at >= 0) {
                const index = at >= 0 ? at : Math.min(base.length, other.length);
                problems.push(`${label}, ${name}: result ${index} of ${base.length} (${other.length} with it) differs from core=off's: ${(base[index] ?? '<none>').slice(0, 300)} | ${(other[index] ?? '<none>').slice(0, 300)}`);
            }
        }
        const summary = runs['core=on'].lines.find((line) => line.outcome !== undefined);
        if (summary === undefined) problems.push(`${label}, core=on: no console line of the generation`);
        else if (!(summary.answered > 0) || summary.panics !== 0 || summary.tasks_without_core !== undefined || summary.live_reads !== undefined) {
            problems.push(`${label}, core=on: the core did not answer cleanly: ${JSON.stringify(summary)}`);
        } else ladder += summary.answered_by?.ladder ?? 0;
    }
    if (!(ladder > 0)) problems.push('the core answered no ladder run on any example');
    return problems;
}

const servers = {
    'the dev server': () => createServer({ root, logLevel: 'warn', server: { port: 5173 } }).then((server) => server.listen()),
    'the production build': () => preview({ root, logLevel: 'warn', preview: { port: 4173, open: false } }),
};

const workerProblems = splitWorkers();
if (workerProblems.length > 0) {
    console.error(`The production build splits a worker:\n${workerProblems.map((problem) => `  ${problem}`).join('\n')}`);
} else {
    console.log('The production build keeps each worker in one file');
}

const browser = await chromium.launch();
let failed = workerProblems.length > 0;
try {
    for (const [name, start] of Object.entries(servers)) {
        const server = await start();
        const started = Date.now();
        try {
            const errors = await generateAt(browser, server.resolvedUrls.local[0]);
            if (errors.length > 0) {
                console.error(`Generate failed in a browser on ${name}:\n${errors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`Generated the logistic science example in a browser on ${name} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
            }
            const switchErrors = await coldStartSwitchAt(browser, server.resolvedUrls.local[0]);
            if (switchErrors.length > 0) {
                console.error(`The cold start switch failed in a browser on ${name}:\n${switchErrors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`Turned the cold start switch on and off in a browser on ${name}`);
            }
            for (const cold of [false, true]) {
                const textErrors = await startTextAt(browser, server.resolvedUrls.local[0], cold);
                if (textErrors.length > 0) {
                    console.error(`The result text of the ${cold ? 'cold' : 'backpressure'} start failed in a browser on ${name}:\n${textErrors.map((error) => `  ${error}`).join('\n')}`);
                    failed = true;
                } else {
                    console.log(`The result text names the ${cold ? 'cold' : 'backpressure'} start in a browser on ${name}`);
                }
            }
            const alignErrors = await numberFieldsAlignAt(browser, server.resolvedUrls.local[0]);
            if (alignErrors.length > 0) {
                console.error(`The number fields of Advanced do not line up in a browser on ${name}:\n${alignErrors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`The number fields of Advanced line up at 1440 and 390 px in a browser on ${name}`);
            }
            // the core on the build that is deployed only: the dev server serves the same worker code
            if (name === 'the production build') {
                const coreStarted = Date.now();
                const coreErrors = await coreSwitchAt(browser, server.resolvedUrls.local[0]);
                if (coreErrors.length > 0) {
                    console.error(`The Rust core's switch failed in a browser on ${name}:\n${coreErrors.map((error) => `  ${error}`).join('\n')}`);
                    failed = true;
                } else {
                    console.log(`Generated the utility, chemical and electromagnetic science examples with the Rust core off and on, the same results, in a browser on ${name} in ${((Date.now() - coreStarted) / 1000).toFixed(1)} s`);
                }
            }
            const repairErrors = await repairOutputFocusAt(browser, server.resolvedUrls.local[0]);
            if (repairErrors.length > 0) {
                console.error(`Output-route focus regression failed in a browser on ${name}:\n${repairErrors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`Repaired the output route with focus preserved in a browser on ${name}`);
            }
        } finally {
            await server.close();
        }
    }
} finally {
    await browser.close();
}
process.exit(failed ? 1 : 0);
