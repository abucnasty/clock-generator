// Generates a clock in a real browser as a user would (Try an example, Logistic science pack, Generate), once on
// the dev server and once on the production build, and fails on any error the page or a worker reports, or when no
// clock comes. The unit tests run under Node, where the engine finds globals a browser does not have: #258 read
// process.env in the engine, and every Generate on the dev server failed with "process is not defined" while every
// check passed. The production build replaces `process.env` with `{}`, so only the dev server shows that one; the
// production build is what is deployed. The three worker reference cases run on each server's plain URL.
// Needs the engine built and the game data and examples copied, which `npm run build` does, and, once,
// `npx playwright install --only-shell chromium`.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';
import { readCommittedJson } from '../../clock-generator/tests/committed-data.cjs';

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

/** Waits two animation frames, so that what the last commit changed (the header's height, which the sticky bars follow) is drawn */
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/**
 * Waits until an import has replaced the build: a new message (`[data-message]`, remounted for each message, never the
 * announcer) that starts with `text`, no dialog open, `#target-recipe` matching `target`, no "Updating production…",
 * then two frames. An example and a file are read and parsed after the click returns, so a click before this lands
 * on the build that was there before. Throws at once on a new error message, or with `noDialog` on any dialog, instead
 * of waiting out the timeout.
 */
async function waitForImport(page, before, text, target, what, noDialog) {
    const outcome = await page.waitForFunction(({ before, text, source, flags, noDialog }) => {
        const message = document.querySelector('[data-message]');
        const fresh = message && message !== before ? message : null;
        if (fresh?.querySelector('.MuiAlert-colorError')) return { error: fresh.textContent };
        const dialog = document.querySelector('[role="dialog"]');
        if (noDialog && dialog) return { error: `a dialog opened: ${dialog.textContent?.slice(0, 160)}` };
        return !!fresh && fresh.textContent.startsWith(text) && !dialog
            && new RegExp(source, flags).test(document.getElementById('target-recipe')?.value ?? '')
            && !document.body.textContent.includes('Updating production…') && { error: null };
    }, { before, text, source: target.source, flags: target.flags, noDialog });
    const { error } = await outcome.jsonValue();
    if (error !== null) throw new Error(`${what} failed: ${error}`);
    await settle(page);
}

/** Opens the example named by `example` (a pattern of its button, which also matches its target recipe) and waits until it is the build */
async function pickExample(page, example) {
    const before = await page.$('[data-message]');
    await page.getByRole('button', { name: 'Try an example' }).click();
    await page.getByRole('dialog').getByRole('button', { name: example }).click();
    await waitForImport(page, before, 'Example loaded: ', example, `loading the example ${example}`, false);
}

/** Opens `value` as the configuration file `name` and waits until it is the build (its target recipe matches `target`), then shows Configure */
async function importBuildFile(page, name, value, target) {
    const before = await page.$('[data-message]');
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'Open configuration file…' }).click();
    await page.locator('input[type="file"]').setInputFiles({
        name,
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(value)),
    });
    await waitForImport(page, before, 'Configuration file opened.', target, `opening ${name}`, true);
    await ensureToggle(page, page.getByRole('button', { name: 'Configure', exact: true }), 'aria-pressed', 'true');
}

/**
 * Clicks the toggle `locator` until its `attr` reads `expected`. A layout shift between the press and the release
 * drops the click, so a lost first click is logged and clicked once more; a lost second click throws within seconds.
 */
async function ensureToggle(page, locator, attr, expected) {
    const reached = timeout => locator.and(page.locator(`[${attr}="${expected}"]`)).waitFor({ state: 'attached', timeout })
        .then(() => true, () => false);
    await settle(page);
    if (await locator.getAttribute(attr) === expected) return;
    const box = await locator.boundingBox();
    await locator.click();
    if (await reached(1_500)) return;
    const moved = ((await locator.boundingBox())?.y ?? NaN) - (box?.y ?? NaN);
    console.log(`  ensureToggle retry: ${locator} has ${attr}=${await locator.getAttribute(attr)} after a click, not ${expected}; it moved ${moved.toFixed(1)} px`);
    await settle(page);
    if (await locator.getAttribute(attr) !== expected) await locator.click();
    if (!(await reached(2_000))) {
        throw new Error(`${locator} has ${attr}=${await locator.getAttribute(attr)} after two clicks, not ${expected}`);
    }
}

/** What the page shows, for an error, within 2 s: a wait that timed out names what it waited on, this says what was there */
async function pageState(page) {
    let timer;
    try {
        const state = await Promise.race([
            page.evaluate(() => {
                const attribute = (selector, name) => document.querySelector(selector)?.getAttribute(name) ?? null;
                const advanced = [...document.querySelectorAll('.MuiAccordionSummary-root')].find(element => element.textContent.trim().startsWith('Advanced'));
                return {
                    targetRecipe: document.getElementById('target-recipe')?.value ?? null,
                    machineRowKey: document.getElementById('entity-machine-1')?.closest('[data-row-key]')?.getAttribute('data-row-key') ?? null,
                    dialogs: [...document.querySelectorAll('[role="dialog"]')].map(dialog => dialog.textContent?.trim().slice(0, 80)),
                    alerts: [...document.querySelectorAll('[role="alert"]')].map(alert => alert.textContent?.trim().slice(0, 120)),
                    message: document.querySelector('[data-message]')?.textContent?.trim() ?? null,
                    advancedExpanded: advanced?.getAttribute('aria-expanded') ?? null,
                    listPressed: attribute('button[aria-label="List view"]', 'aria-pressed'),
                };
            }),
            new Promise(resolve => { timer = setTimeout(() => resolve('no answer within 2 s'), 2_000); }),
        ]);
        return `page state: ${JSON.stringify(state)}`;
    } catch (error) {
        return `page state unavailable: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
        clearTimeout(timer);
    }
}

/** The message of a caught error with the page's state */
const failure = async (page, error) => `${error instanceof Error ? error.message : String(error)}\n${await pageState(page)}`;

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
        await pickExample(page, EXAMPLE);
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
        errors.push(await failure(page, error));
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
        await pickExample(page, EXAMPLE);
        const advanced = page.getByRole('button', { name: /^Advanced/ });
        await ensureToggle(page, advanced, 'aria-expanded', 'true');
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
        errors.push(await failure(page, error));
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
        await pickExample(page, EXAMPLE);
        if (cold) {
            await ensureToggle(page, page.getByRole('button', { name: /^Advanced/ }), 'aria-expanded', 'true');
            const toggle = page.getByRole('switch', { name: 'Judge from the cold start' });
            await toggle.waitFor();
            await toggle.click();
        }
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByRole('button', { name: 'Copy blueprint' }).waitFor();
        const results = page.getByRole('button', { name: 'Results', exact: true });
        if (await results.getAttribute('aria-pressed') !== 'true') await results.click();
        await page.getByRole('button', { name: 'Diagnostics', exact: true }).click();
        const model = page.getByRole('dialog', { name: /^Diagnostics/ }).locator('[data-model-assumptions]');
        await model.waitFor({ state: 'visible' });
        if (!(await model.innerText()).includes('Tested from')) await model.getByText('Model and tested starts').click();
        const text = await model.innerText();
        const [said, notSaid] = cold ? ['Tested from a cold start', 'backpressure start'] : ['Tested from the backpressure start', 'cold start'];
        if (!text.includes(said)) errors.push(`the result text lacks "${said}": ${text.slice(0, 160)}`);
        if (text.includes(notSaid)) errors.push(`the result text says "${notSaid}" where the switch is ${cold ? 'on' : 'off'}`);
        const card = page.locator('[data-clock-header]');
        if ((await card.innerText()).includes(cold ? 'backpressure start' : 'cold start')) errors.push('the result card names the other start');
        if (process.env.SWITCH_SHOTS) await model.screenshot({ path: `${process.env.SWITCH_SHOTS}/result-text-${cold ? 'cold' : 'default'}.png` });
    } catch (error) {
        errors.push(await failure(page, error));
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
            await pickExample(page, EXAMPLE);
            await ensureToggle(page, page.getByRole('button', { name: /^Advanced/ }), 'aria-expanded', 'true');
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
            errors.push(await failure(page, error));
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
            await importBuildFile(page, 'output-route-focus.json', config, /^Supercapacitor$/);

            const machineRow = page.locator('#entity-machine-1');
            await ensureToggle(page, machineRow.getByRole('button', { name: 'Entity details for Machine 1', exact: true }), 'aria-expanded', 'true');
            await machineRow.getByRole('tab', { name: 'Output Routes', exact: true }).click();
            await machineRow.getByText('No route for this item').waitFor();
            await ensureToggle(page, page.getByRole('button', { name: 'Diagram view' }), 'aria-pressed', 'true');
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
            await ensureToggle(page, page.getByRole('button', { name: 'List view' }), 'aria-pressed', 'true');
            const repairedDetails = machineRow.getByRole('button', { name: 'Entity details for Machine 1', exact: true });
            await ensureToggle(page, repairedDetails, 'aria-expanded', 'true');
            await machineRow.getByRole('tab', { name: 'Output Routes', exact: true }).click();
            await page.waitForFunction(() => {
                const row = document.querySelector('#entity-machine-1');
                return !!row && row.textContent?.includes('Speed 1×') && !row.textContent.includes('No route for this item');
            });
        }

        // Twelve direct outputs exercise the fully visible result card and per-machine output details.
        await importBuildFile(page, 'scrap-direct-outputs.json', scrapConfig, /^Scrap$/);
        await ensureToggle(page, page.getByRole('button', { name: 'Diagram view' }), 'aria-pressed', 'true');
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
        errors.push(await failure(page, error));
    } finally {
        await page.close();
    }
    return errors;
}

/** Compare the complete plan, primary and task messages with the worker references (src/test/worker-reference/). */
const CORE_EXAMPLES = [
    ['utility', /^Utility science pack/],
    ['chemical', /^Chemical science pack/],
    ['electromagnetic', /^Electromagnetic science pack/],
];
const CORE_LOG_PREFIX = 'clock-generator core:';

/** First unequal member of a captured portable worker message. Property order has no significance. */
/** A blueprint string's JSON text without the generator's version: the references keep the version they were made at */
const versionFreeBlueprint = blueprint => inflateSync(Buffer.from(blueprint.slice(1), 'base64')).toString()
    .replace(/(Clock Generator\\?",\\?"version\\?":\\?"|Clock Generator )\d+\.\d+\.\d+/g, '$1<version>');

function differingMember(actual, expected, at = '$') {
    if (isDeepStrictEqual(actual, expected)) return undefined;
    if (at.endsWith('.blueprintString') && typeof actual === 'string' && typeof expected === 'string')
        return versionFreeBlueprint(actual) === versionFreeBlueprint(expected) ? undefined : at;
    if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object'
        || Array.isArray(actual) !== Array.isArray(expected)) return at;
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
        const path = Array.isArray(expected) ? `${at}[${key}]` : `${at}.${key}`;
        if (!Object.hasOwn(actual, key) || !Object.hasOwn(expected, key)) return path;
        const found = differingMember(actual[key], expected[key], path);
        if (found !== undefined) return found;
    }
    // every member is the same as its reference: only a blueprint's generator version differed
    return undefined;
}

async function onDefaultSimulator(browser, url, sample, example) {
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS * 3);
    const errors = [];
    const requests = [];
    const summaries = [];
    page.on('request', request => requests.push(request.url()));
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
        if (message.text().startsWith(CORE_LOG_PREFIX)) summaries.push(JSON.parse(message.text().slice(CORE_LOG_PREFIX.length)));
        else if (message.type() === 'error') errors.push(message.text());
    });
    // One worker fixes the task order to that used for the independent reference. The normal pool and its
    // selected clock are also exercised by generateAt and the worker generation tests.
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => 2 });
        const freeze = value => {
            if (value === undefined) return { $type: 'undefined' };
            if (typeof value === 'number' && (!Number.isFinite(value) || Object.is(value, -0)))
                return { $type: 'number', value: Object.is(value, -0) ? '-0' : String(value) };
            if (value === null || typeof value !== 'object') return value;
            if (Array.isArray(value)) return value.map(freeze);
            const tag = Object.prototype.toString.call(value).slice(8, -1);
            if (ArrayBuffer.isView(value)) return { $type: tag, values: Array.from(value) };
            if (value instanceof Map) return { $type: tag, entries: [...value].map(freeze) };
            if (value instanceof Set) return { $type: tag, values: [...value].map(freeze) };
            return Object.fromEntries(Object.entries(value).map(([name, member]) => [name, freeze(member)]));
        };
        window.__generated = [];
        window.__generationFinished = false;
        const Worker = window.Worker;
        window.Worker = class extends Worker {
            constructor(...args) {
                super(...args);
                this.addEventListener('error', event => console.error(event.message));
                this.addEventListener('message', event => {
                    if (['planned', 'primary-completed', 'task-completed'].includes(event.data?.type)) {
                        const result = { ...event.data };
                        delete result.runId;
                        window.__generated.push(freeze(result));
                    }
                });
            }
            postMessage(message, ...args) {
                if (message.type === 'core-end') window.__generationFinished = true;
                return super.postMessage(message, ...args);
            }
        };
    });
    try {
        await page.goto(url);
        await pickExample(page, example);
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByRole('button', { name: 'Copy blueprint' }).waitFor();
        await page.waitForFunction(() => window.__generationFinished);
        const results = await page.evaluate(() => window.__generated);
        const reference = readCommittedJson(new URL(`../src/test/worker-reference/${sample}.json.zst`, import.meta.url));
        // The last reference entry is the combination of the posted messages (tested in core.samples.test.ts).
        const expected = reference.slice(0, -1);
        if (results.length !== expected.length) errors.push(`expected ${expected.length} worker results, received ${results.length}`);
        for (let i = 0; i < Math.min(expected.length, results.length); i++) {
            const difference = differingMember(results[i], expected[i]);
            if (difference !== undefined) errors.push(`worker result ${i} (${expected[i].taskId ?? expected[i].type}) differs at ${difference}`);
        }
        if (!requests.some(request => /\.wasm(?:\?|$)/.test(request))) errors.push('the page did not request the simulator module');
        const summary = summaries.find(line => line.outcome === 'done');
        if (!(summary?.answered > 0) || summary.panics !== 0 || summary.tasks_without_core !== undefined) errors.push('no successful native generation summary');
        console.log(`  ${sample}: ${results.length} worker results and ${summary?.answered ?? 0} native answers`);
    } catch (error) {
        errors.push(await failure(page, error));
    } finally {
        await page.close();
    }
    return errors.map(error => `${sample}: ${error}`);
}

/** Use the ordinary Open, Check and Generate actions on a furnace whose third inserter supplies coal. */
async function checkFurnace(browser, url) {
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    const config = {
        format: 1, setpoint: {item: 'iron-plate', items_per_second: 0.3, copies: 1},
        machines: [{id: 1, recipe: 'iron-plate', productivity: 0, crafting_speed: 2, prototype: 'steel-furnace'}],
        inserters: [
            {id: 1, source: {type: 'belt', id: 1}, sink: {type: 'machine', id: 1}, stack_size: 1},
            {id: 2, source: {type: 'machine', id: 1}, sink: {type: 'belt', id: 2}, stack_size: 1},
            {id: 3, source: {type: 'belt', id: 3}, sink: {type: 'machine', id: 1}, stack_size: 1},
        ],
        belts: ['iron-ore', 'iron-plate', 'coal'].map((ingredient, i) => ({
            id: i + 1, type: 'transport-belt',
            lanes: [{ingredient, stack_size: 1, ...(i !== 1 && {lane_end: {kind: 'infinite'}})}],
        })), chests: [],
    };
    const open = build => importBuildFile(page, 'furnace.json', build, /^Iron plate$/);
    try {
        await page.goto(url);
        await open(config);
        await page.getByRole('button', {name: 'Check only', exact: true}).click();
        await page.getByText('Check passed', {exact: true}).first().waitFor();
        await page.getByRole('button', {name: 'Generate', exact: true}).click();
        await page.getByRole('button', {name: 'Copy blueprint'}).waitFor();
        await page.getByRole('button', {name: 'Diagnostics', exact: true}).click();
        const diagnostics = page.getByRole('dialog', {name: /^Diagnostics/});
        await diagnostics.getByText('Fuel use', {exact: true}).click();
        await diagnostics.getByRole('heading', {name: 'Fuel timeline'}).waitFor();
        await diagnostics.getByRole('button', {name: 'Close', exact: true}).click();
        await page.getByRole('button', {name: 'Activity', exact: true}).click();
        await page.getByText(/One modelled copy · blueprint clock, including circuit latency/).waitFor();
        await page.getByRole('group', {name: 'Simulation shown in the timelines'}).getByRole('button', {name: 'Plan'}).click();
        await page.getByText(/One modelled copy · planning controls/).waitFor();

        // A new page cannot show a previously generated clock on a refused build.
        await page.goto(url);
        await open({...config, inserters: config.inserters.map((hand, i) => i !== 1 ? hand : {...hand,
            overrides: {enable_control: {mode: 'CONDITIONAL', rule_set: {operator: 'AND',
                rules: [{left: {type: 'CONSTANT', value: 1}, operator: '>', right: {type: 'CONSTANT', value: 0}}]}}}})});
        await page.getByRole('button', {name: 'Check only', exact: true}).click();
        await page.getByText(/explicit CONDITIONAL rule_set is unsupported/).first().waitFor();
        console.log('  Checked inferred coal, fuel levels, clock and plan timelines, and conditional refusal');
        return [];
    } catch (error) {
        return [`furnace: ${await failure(page, error)}\n${(await page.locator('body').innerText()).slice(-3500)}`];
    } finally {
        await page.close();
    }
}

async function unavailableSimulator(browser, url) {
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    try {
        // Vite also serves an ES module for the asset URL. Refuse the fetch of the actual binary.
        await page.route(/\.wasm(?:\?|$)/, route => route.request().resourceType() === 'fetch'
            ? route.fulfill({ status: 404, body: '' }) : route.continue());
        await page.goto(url);
        await page.getByText(/Failed to load the simulator:.*HTTP 404/).first().waitFor();
        if (await page.getByRole('button', { name: 'Copy blueprint' }).count()) return ['a missing simulator produced a result'];
        return [];
    } catch (error) {
        return [await failure(page, error)];
    } finally {
        await page.close();
    }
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

/** The seconds since `start`, for the progress lines: a step that slows down shows in the log */
const took = start => ` (${((Date.now() - start) / 1000).toFixed(1)} s)`;

const browser = await chromium.launch();
let failed = workerProblems.length > 0;
try {
    for (const [name, start] of Object.entries(servers)) {
        const server = await start();
        try {
            let start = Date.now();
            const errors = await generateAt(browser, server.resolvedUrls.local[0]);
            if (errors.length > 0) {
                console.error(`Generate failed in a browser on ${name}${took(start)}:\n${errors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`Generated the logistic science example in a browser on ${name}${took(start)}`);
            }
            start = Date.now();
            const switchErrors = await coldStartSwitchAt(browser, server.resolvedUrls.local[0]);
            if (switchErrors.length > 0) {
                console.error(`The cold start switch failed in a browser on ${name}${took(start)}:\n${switchErrors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`Turned the cold start switch on and off in a browser on ${name}${took(start)}`);
            }
            for (const cold of [false, true]) {
                start = Date.now();
                const textErrors = await startTextAt(browser, server.resolvedUrls.local[0], cold);
                if (textErrors.length > 0) {
                    console.error(`The result text of the ${cold ? 'cold' : 'backpressure'} start failed in a browser on ${name}${took(start)}:\n${textErrors.map((error) => `  ${error}`).join('\n')}`);
                    failed = true;
                } else {
                    console.log(`The result text names the ${cold ? 'cold' : 'backpressure'} start in a browser on ${name}${took(start)}`);
                }
            }
            start = Date.now();
            const alignErrors = await numberFieldsAlignAt(browser, server.resolvedUrls.local[0]);
            if (alignErrors.length > 0) {
                console.error(`The number fields of Advanced do not line up in a browser on ${name}${took(start)}:\n${alignErrors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`The number fields of Advanced line up at 1440 and 390 px in a browser on ${name}${took(start)}`);
            }
            for (const [sample, example] of CORE_EXAMPLES) {
                start = Date.now();
                const errors = await onDefaultSimulator(browser, server.resolvedUrls.local[0], sample, example);
                if (errors.length) {
                    console.error(`${name}${took(start)}`, errors);
                    failed = true;
                } else {
                    console.log(`Matched the ${sample} worker reference in a browser on ${name}${took(start)}`);
                }
            }
            start = Date.now();
            const furnaceErrors = await checkFurnace(browser, server.resolvedUrls.local[0]);
            if (furnaceErrors.length) {
                console.error(`${name}${took(start)}`, furnaceErrors);
                failed = true;
            } else {
                console.log(`Checked and generated the furnace in a browser on ${name}${took(start)}`);
            }
            start = Date.now();
            const missingErrors = await unavailableSimulator(browser, server.resolvedUrls.local[0]);
            if (missingErrors.length) {
                console.error(`${name}${took(start)}`, missingErrors);
                failed = true;
            } else {
                console.log(`A missing simulator shows its error and no result in a browser on ${name}${took(start)}`);
            }
            start = Date.now();
            const repairErrors = await repairOutputFocusAt(browser, server.resolvedUrls.local[0]);
            if (repairErrors.length > 0) {
                console.error(`Output-route focus regression failed in a browser on ${name}${took(start)}:\n${repairErrors.map((error) => `  ${error}`).join('\n')}`);
                failed = true;
            } else {
                console.log(`Repaired the output route with focus preserved in a browser on ${name}${took(start)}`);
            }
        } finally {
            await server.close();
        }
    }
} finally {
    await browser.close();
}
process.exit(failed ? 1 : 0);
