// Generates a clock in a real browser as a user would (Try an example, Logistic science pack, Generate), once on
// the dev server and once on the production build, and fails on any error the page or a worker reports, or when no
// clock comes. The unit tests run under Node, where the engine finds globals a browser does not have: #258 read
// process.env in the engine, and every Generate on the dev server failed with "process is not defined" while every
// check passed. The production build replaces `process.env` with `{}`, so only the dev server shows that one; the
// production build is what is deployed. The three worker reference cases run on each server's plain URL.
// Three pages run at once, each in a browser context of its own.
// `--part 1/2` runs one part of the steps; all parts together run each step once (browser-steps.ts).
// Needs the engine built and the game data and examples copied, which `npm run build` does, and, once,
// `PLAYWRIGHT_SKIP_BROWSER_GC=1 npx playwright install --only-shell chromium` (checkouts share the browsers, and without
// the variable an install removes those of other Playwright versions).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPARISON_TEXT } from '../src/features/comparison/comparisonText.ts';
import { referenceMessage } from '../src/test/ordinaryReference.ts';
import { chromium } from 'playwright';
import { createServer, preview } from 'vite';
import { encodeBlueprintFileBrowser } from 'clock-generator/browser';
import { ORDINARY_MODEL_VERSION } from 'clock-generator/light';
import { readCommittedJson } from 'clock-generator/committed-data';
import { atOnce } from './at-once.ts';
import { BROWSER_STEPS, BUILT, DEV, readPart, stepsOfPart } from './browser-steps.ts';

// one machine and two inserters, so quick, and its generation runs the as-built check that read process.env
// (automation science's does not reach it)
const EXAMPLE = /^Logistic science pack/;
const TIMEOUT_MS = 60_000;

let part, planned;
try {
    part = readPart(process.argv.slice(2));
    planned = stepsOfPart(BROWSER_STEPS, part);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}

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

/** The files of the production build that hold words of the comparison with Backward Scheduling, which only a preview has */
function comparisonFiles() {
    const dist = fileURLToPath(new URL('../dist/', import.meta.url));
    return readdirSync(dist, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).flatMap(({ parentPath, name }) => {
        const text = readFileSync(join(parentPath, name), 'utf8');
        return Object.values(COMPARISON_TEXT).filter(words => text.includes(words)).map(words => `${name} has "${words}"`);
    });
}

/** The menu of a page that is no preview does not offer the comparison with Backward Scheduling */
async function comparisonInMenu(page) {
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Developer tools' }).waitFor();
    const offered = await page.getByRole('menuitemcheckbox', { name: COMPARISON_TEXT.menuItem }).count();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'detached' });
    return offered > 0 ? [`the menu offers "${COMPARISON_TEXT.menuItem}"`] : [];
}

/** Waits two animation frames, so that what the last commit changed (the header's height, which the sticky bars follow) is drawn */
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/**
 * Waits until an import has replaced the build: a new message (`[data-message]`, remounted for each message, never the
 * announcer) that starts with `text`, no dialog open, `#target-item` matching `target`, no "Updating production…",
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
            && new RegExp(source, flags).test(document.getElementById('target-item')?.value ?? '')
            && !document.body.textContent.includes('Updating production…') && { error: null };
    }, { before, text, source: target.source, flags: target.flags, noDialog });
    const { error } = await outcome.jsonValue();
    if (error !== null) throw new Error(`${what} failed: ${error}`);
    await settle(page);
}

/** Opens the example named by `example` (a pattern of its button, which also matches its setpoint item) and waits until it is the build */
async function pickExample(page, example) {
    const before = await page.$('[data-message]');
    await page.getByRole('button', { name: 'Try an example' }).click();
    await page.getByRole('dialog').getByRole('button', { name: example }).click();
    await waitForImport(page, before, 'Example loaded: ', example, `loading the example ${example}`, false);
}

/** Opens `value` as the configuration file `name` and waits until it is the build (its setpoint item matches `target`), then shows Configure */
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
                    targetItem: document.getElementById('target-item')?.value ?? null,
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

/** Generates the example on the page at `url` and reads its result text (`startText`); returns the errors, none when a clock came */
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
        errors.push(...await comparisonInMenu(page));
        await pickExample(page, EXAMPLE);
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        // the selected clock's blueprint, which only a finished generation has
        await Promise.race([
            page.getByRole('button', { name: 'Copy blueprint' }).waitFor().then(() => {
                finished = true;
            }),
            failed,
        ]);
        if (errors.length === 0) {
            errors.push(...await startText(page, false));
        } else {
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
 * The result text that names the start (Model and tested starts) of the clock on `page`: the backpressure start by default,
 * the cold start only when the switch was on for it. With `SWITCH_SHOTS` set to a folder, a screenshot of the text goes there.
 */
async function startText(page, cold) {
    const errors = [];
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
    return errors;
}

/** Generates with the cold start switch on and reads the result text (`startText`); `generateAt` reads that of the default start */
async function coldStartTextAt(browser, url) {
    const errors = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
    try {
        await page.goto(url);
        await pickExample(page, EXAMPLE);
        await ensureToggle(page, page.getByRole('button', { name: /^Advanced/ }), 'aria-expanded', 'true');
        const toggle = page.getByRole('switch', { name: 'Judge from the cold start' });
        await toggle.waitFor();
        await toggle.click();
        await page.getByRole('button', { name: 'Generate', exact: true }).click();
        await page.getByRole('button', { name: 'Copy blueprint' }).waitFor();
        errors.push(...await startText(page, true));
    } catch (error) {
        errors.push(await failure(page, error));
    } finally {
        await page.close();
    }
    return errors;
}

/** The setpoint row in the actual Factorio paste dialog fits science pack names and wraps cleanly on a phone. */
async function pasteSetpointItemFitsAt(browser, url, serverName) {
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    page.setDefaultTimeout(TIMEOUT_MS);
    page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
    const blueprint = encodeBlueprintFileBrowser({ blueprint: {
        item: 'blueprint', version: 562949954076673, entities: [
            { entity_number: 1, name: 'assembling-machine-3', position: { x: 0.5, y: 0.5 }, recipe: 'automation-science-pack', recipe_quality: 'uncommon' },
            { entity_number: 2, name: 'fast-inserter', position: { x: 0.5, y: 2.5 }, direction: 0 },
            { entity_number: 3, name: 'steel-chest', position: { x: 0.5, y: 3.5 } },
        ],
    } });
    try {
        await page.goto(url);
        await page.locator('#intro-card').getByRole('button', { name: 'Paste from Factorio' }).click();
        const pasteDialog = page.getByRole('dialog', { name: 'Paste from Factorio' });
        await pasteDialog.getByRole('textbox', { name: 'Paste the blueprint here' }).fill(blueprint);
        await pasteDialog.getByRole('button', { name: 'Continue' }).click();
        const dialog = page.getByRole('dialog', { name: 'Confirm Import from Factorio' });
        await dialog.waitFor();
        const row = dialog.getByRole('group', { name: 'Setpoint', exact: true });
        const field = row.getByRole('button', { name: 'Setpoint item' });
        await field.waitFor({ state: 'visible' });
        const measure = () => field.evaluate((textarea) => {
            const style = getComputedStyle(textarea);
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas text measurement is unavailable');
            context.font = style.font;
            const names = ['Automation science pack', 'Electromagnetic science pack', 'Cryogenic science pack'];
            const textWidths = names.map(name => context.measureText(name).width);
            const contentWidth = textarea.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            const fieldWidth = textarea.closest('.MuiFormControl-root')?.getBoundingClientRect().width ?? null;
            return { value: textarea.value, title: textarea.closest('.MuiInputBase-root')?.title ?? '', textWidths, contentWidth, fieldWidth };
        });
        const control = field.locator('xpath=ancestor::div[contains(@class, "MuiFormControl-root")]');
        await control.evaluate(element => { element.style.width = '240px'; element.style.minWidth = '200px'; element.style.flex = '0 1 240px'; });
        const before = await measure();
        if (before.textWidths[0] <= before.contentWidth) {
            errors.push(`the 240 px paste item field did not reproduce the wrap: ${JSON.stringify(before)}`);
        }
        if (process.env.SETPOINT_WIDTH_SHOTS) {
            const name = serverName.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase();
            await row.screenshot({ path: `${process.env.SETPOINT_WIDTH_SHOTS}/paste-setpoint-before-${name}.png` });
        }
        await control.evaluate(element => { element.style.removeProperty('width'); element.style.removeProperty('min-width'); element.style.removeProperty('flex'); });
        if (process.env.SETPOINT_WIDTH_SHOTS) {
            const name = serverName.replaceAll(/[^a-z0-9]+/gi, '-').toLowerCase();
            await row.screenshot({ path: `${process.env.SETPOINT_WIDTH_SHOTS}/paste-setpoint-after-${name}.png` });
        }
        const fit = await measure();
        if (fit.value !== 'Automation science pack' || fit.title !== 'Uncommon automation science pack'
            || fit.fieldWidth < 300 || fit.textWidths.some(width => width > fit.contentWidth)) {
            errors.push(`the paste setpoint item wraps at 900 px: ${JSON.stringify(fit)}`);
        }
        await page.setViewportSize({ width: 390, height: 900 });
        const [rateBox, copiesBox, dimensions] = await Promise.all([
            row.getByRole('textbox', { name: 'Items per Second' }).boundingBox(),
            row.getByRole('spinbutton', { name: 'Copies' }).boundingBox(),
            page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth })),
        ]);
        const narrow = { ...dimensions, rate: rateBox ? rateBox.x + rateBox.width : null, copies: copiesBox ? copiesBox.x + copiesBox.width : null };
        if (narrow.document > narrow.viewport || narrow.rate === null || narrow.copies === null
            || narrow.rate > narrow.viewport || narrow.copies > narrow.viewport) {
            errors.push(`the setpoint fields overflow at 390 px: ${JSON.stringify(narrow)}`);
        }
    } catch (error) {
        errors.push(await failure(page, error));
    } finally {
        await page.close();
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
        format: 2,
        setpoint: { item: { name: 'supercapacitor', quality: 'normal' }, items_per_second: 0.1, copies: 1 },
        machines: [
            { id: 1, recipe: { name: 'processing-unit-recycling', quality: 'normal' }, crafting_speed: 1, productivity: 0, prototype: 'recycler', result_target: { type: 'machine', id: 2 } },
            { id: 2, recipe: { name: 'supercapacitor', quality: 'normal' }, crafting_speed: 1, productivity: 50, prototype: 'electromagnetic-plant' },
        ],
        chests: [{ id: 1, type: 'infinity-chest', remove_unfiltered_items: false }],
        inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, filters: [{ name: 'advanced-circuit', quality: 'normal' }], stack_size: 1 }],
        belts: [],
    };

    const scrapConfig = {
        format: 2,
        setpoint: { item: { name: 'scrap', quality: 'normal' }, items_per_second: 0.5, copies: 1, counts: 'destroyed' },
        machines: [{ id: 1, recipe: { name: 'scrap-recycling', quality: 'normal' }, crafting_speed: 0.5, productivity: 300, prototype: 'recycler', result_target: { type: 'chest', id: 1 } }],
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
            await editor.getByRole('spinbutton', { name: 'Crafting Speed', exact: true }).fill('2');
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

/** The chemical science example's finished result on the production build, as the browser keeps it between visits */
let finishedResult;

/** What the browser keeps of `page`, once the finished generation is in it */
async function keptByBrowser(page) {
    const kept = () => page.evaluate(() => new Promise((resolve, reject) => {
        const open = indexedDB.open('clock-generator-results');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const count = open.result.transaction('records').objectStore('records').count();
            count.onerror = () => reject(count.error);
            count.onsuccess = () => {
                open.result.close();
                resolve(count.result > 0);
            };
        };
    }));
    const end = Date.now() + TIMEOUT_MS;
    // not waitForFunction: it takes the promise itself for true
    while (!(await kept())) {
        if (Date.now() > end) throw new Error('the browser did not keep the finished result');
        await settle(page);
    }
    return page.context().storageState({ indexedDB: true });
}

async function onDefaultSimulator(browser, url, sample, example, server) {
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
    await page.addInitScript((expectedModel) => {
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
                        if (!result.ticket || result.ticket.run !== String(result.runId)
                            || JSON.stringify(result.ticket) !== this.issuedTicket)
                            console.error('Worker response does not own the dispatched ticket');
                        if (result.type === 'planned') {
                            const { owner, key, normalized } = result.admission ?? {};
                            const input = JSON.parse(key);
                            if (owner?.request !== result.ticket.run || owner.attempt !== result.ticket.attempt
                                || owner.stage !== result.ticket.stage || owner.planner !== 'ordinary' || owner.model !== expectedModel
                                || !owner.data || !owner.invariant || !normalized || input.pass !== result.ticket.pass
                                || input.run !== owner.request || !input.available || !input.verification
                                || !/^[a-f0-9]{64}$/.test(input.engine)) console.error('Invalid ordinary worker admission');
                            delete result.admission;
                        }
                        delete result.ticket;
                        delete result.runId;
                        const evidence = result.resumeEvidence;
                        if (evidence) {
                            if (!/^[a-f0-9]{64}$/.test(evidence.saved.engine) || evidence.saved.model !== expectedModel
                                || (evidence.deeper && JSON.stringify(evidence.saved) !== JSON.stringify(evidence.deeper)))
                                console.error('Invalid ordinary worker evidence');
                            delete result.resumeEvidence;
                        }
                        window.__generated.push(freeze(result));
                    }
                });
            }
            postMessage(message, ...args) {
                if (message.ticket) this.issuedTicket = JSON.stringify(message.ticket);
                if (message.type === 'core-end') window.__generationFinished = true;
                return super.postMessage(message, ...args);
            }
        };
    }, ORDINARY_MODEL_VERSION);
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
            const difference = differingMember(referenceMessage(results[i]), expected[i]);
            if (difference !== undefined) errors.push(`worker result ${i} (${expected[i].taskId ?? expected[i].type}) differs at ${difference}`);
        }
        if (!requests.some(request => /\.wasm(?:\?|$)/.test(request))) errors.push('the page did not request the simulator module');
        const summary = summaries.find(line => line.outcome === 'done');
        if (!(summary?.answered > 0) || summary.panics !== 0 || summary.tasks_without_core !== undefined
            || summary.ranking_model !== ORDINARY_MODEL_VERSION) errors.push('no successful native generation summary');
        console.log(`  ${sample}: ${results.length} worker results and ${summary?.answered ?? 0} native answers`);
        if (server === BUILT && sample === 'chemical') finishedResult = await keptByBrowser(page);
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
        format: 2, setpoint: {item: { name: 'iron-plate', quality: 'normal' }, items_per_second: 0.3, copies: 1},
        machines: [{id: 1, recipe: { name: 'iron-plate', quality: 'normal' }, productivity: 0, crafting_speed: 2, prototype: 'steel-furnace'}],
        inserters: [
            {id: 1, source: {type: 'belt', id: 1}, sink: {type: 'machine', id: 1}, stack_size: 1},
            {id: 2, source: {type: 'machine', id: 1}, sink: {type: 'belt', id: 2}, stack_size: 1},
            {id: 3, source: {type: 'belt', id: 3}, sink: {type: 'machine', id: 1}, stack_size: 1},
        ],
        belts: ['iron-ore', 'iron-plate', 'coal'].map(name => ({ name, quality: 'normal' })).map((ingredient, i) => ({
            id: i + 1, type: 'transport-belt',
            // the plate belt is dropped onto, on both lanes; ore and coal are taken from lane 1, beside an empty lane 2
            lanes: i === 1 ? [{ingredient, stack_size: 1}, {ingredient, stack_size: 1}]
                : [{ingredient, stack_size: 1, lane_end: {kind: 'infinite'}}, {ingredient: null, stack_size: 1}],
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
        await page.getByText('Choose another mode for inserter 2: it uses a Conditional rule. The clock generator cannot clock that yet.').first().waitFor();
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

// The Results view on phones and tablets in portrait (below MUI md, 900 px): one column that scrolls down, nothing
// wider than the screen or cut off, every control big enough for a finger and reachable by one. At 900 px and wider
// Results keeps its desktop columns. Both run on the production build only: layout is the same on the dev server.
const PHONE_TIMEOUT_MS = 240_000;
const PHONE_VIEWPORTS = [{ width: 375, height: 812 }, { width: 414, height: 896 }, { width: 768, height: 1024 }];
const RESULTS_EXAMPLE = /^Chemical science pack/;
const CANVAS = '[data-timing-canvas]';
const AXIS_MARK = '[data-axis-mark]';
const AXIS_SECONDS = '[data-axis-seconds]';
const VIEW_BODY = '[data-timing-view]';
const CONTROLS = '[data-timing-results] :is(button, [role=button]:not(svg *), [role=combobox], [role=slider], input:not([type=radio]):not([type=checkbox]):not([aria-hidden=true]))';
const BOXES = `[data-clock-header], [data-transport], ${CANVAS}, [data-timing-rows], [data-clock-rail]`;

/**
 * In the page: brings the centre of `element` on screen as a finger would (each box that scrolls, then the page, so that
 * the centre is in the middle of the screen, clear of the sticky app bar and the footer), then whether a finger can hit
 * it there. Returns the centre and what stops a finger, or null.
 */
function fingerReachInPage(element) {
    const describe = el => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 48);
    const scrolls = value => value === 'auto' || value === 'scroll';
    const clips = value => value === 'hidden' || value === 'clip';
    for (let box = element.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
        const style = getComputedStyle(box);
        const r = element.getBoundingClientRect(), b = box.getBoundingClientRect();
        if (scrolls(style.overflowY) && box.scrollHeight > box.clientHeight) box.scrollTo({ top: box.scrollTop + (r.top + r.height / 2) - (b.top + box.clientHeight / 2), behavior: 'instant' });
        if (scrolls(style.overflowX) && box.scrollWidth > box.clientWidth) box.scrollTo({ left: box.scrollLeft + (r.left + r.width / 2) - (b.left + box.clientWidth / 2), behavior: 'instant' });
    }
    const first = element.getBoundingClientRect();
    window.scrollTo({ left: 0, top: window.scrollY + first.top + first.height / 2 - window.innerHeight / 2, behavior: 'instant' });
    const r = element.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const name = describe(element);
    if (x < 0 || x > window.innerWidth || y < 0 || y > window.innerHeight) return { x, y, problem: `${name}: its centre (${x.toFixed(0)}, ${y.toFixed(0)}) is off the ${window.innerWidth}x${window.innerHeight} screen` };
    for (let box = element.parentElement; box && box !== document.documentElement; box = box.parentElement) {
        const style = getComputedStyle(box), b = box.getBoundingClientRect();
        if ((clips(style.overflowX) && (x < b.left || x > b.right)) || (clips(style.overflowY) && (y < b.top || y > b.bottom))) {
            return { x, y, problem: `${name}: its centre is cut off by ${box.tagName.toLowerCase()}${box.getAttribute('aria-label') ? ` "${box.getAttribute('aria-label')}"` : ''} (overflow ${style.overflowX}/${style.overflowY})` };
        }
    }
    const hit = document.elementFromPoint(x, y);
    if (!hit || (hit !== element && !element.contains(hit))) return { x, y, problem: `${name}: a finger at its centre hits ${hit ? `${hit.tagName.toLowerCase()} "${describe(hit)}"` : 'nothing'}` };
    return { x, y, problem: null };
}

/** Reaches the first element of `locator` as a finger would; throws what stops a finger */
async function fingerReach(page, locator) {
    const handle = await locator.first().elementHandle({ timeout: 5_000 });
    const reach = await handle.evaluate(fingerReachInPage);
    await handle.dispose();
    if (reach.problem) throw new Error(`not reachable by a finger: ${reach.problem}`);
    return reach;
}

/** Taps the first element of `locator` with a finger at its centre, after `fingerReach` */
async function fingerTap(page, locator) {
    const { x, y } = await fingerReach(page, locator);
    await page.touchscreen.tap(x, y);
    await settle(page);
}

/** The visible (rendered: not in a closed `<details>`), enabled controls of Results, each reached as a finger would; returns what stops a finger */
const unreachableControls = page => page.evaluate(({ controls, reach }) => {
    const fingerReach = new Function(`return (${reach})`)();
    return [...document.querySelectorAll(controls)].filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2 && el.checkVisibility() && getComputedStyle(el).visibility !== 'hidden' && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
    }).map(el => fingerReach(el).problem).filter(Boolean);
}, { controls: CONTROLS, reach: fingerReachInPage.toString() });

/** The visible, enabled controls of Results smaller than 24x24 px */
const smallControls = page => page.evaluate(controls => [...document.querySelectorAll(controls)].flatMap(el => {
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2 || !el.checkVisibility() || getComputedStyle(el).visibility === 'hidden' || el.disabled || el.getAttribute('aria-disabled') === 'true') return [];
    if (r.width >= 24 && r.height >= 24) return [];
    return [`${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40)} is ${r.width.toFixed(1)}x${r.height.toFixed(1)} px`];
}), CONTROLS);

/** The rectangle of the first element matching `selector`, or null */
const rectOf = (page, selector) => page.evaluate(selector => {
    const element = document.querySelector(selector);
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, clientWidth: element.clientWidth, clientHeight: element.clientHeight, scrollWidth: element.scrollWidth, scrollHeight: element.scrollHeight };
}, selector);

/** Opens the page in `context`, made with `finishedResult`, as a user who comes back finds it; returns the page on its Results view */
async function openedResults(context, url, errors) {
    if (!finishedResult) throw new Error('the chemical worker reference step left no finished result to open');
    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT_MS);
    // an error a worker throws and does not catch reaches only the Worker object on the page: this logs it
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
        if (message.type() === 'error') errors.push(`${message.worker() ? 'worker' : 'page'} console: ${message.text()}`);
    });
    await page.goto(url);
    await page.locator('[data-timing-results]').waitFor();
    await settle(page);
    page.setDefaultTimeout(10_000);
    return page;
}

/**
 * Picks the chemical science example at the page's size and presses Generate, then waits until the generation runs, not
 * for its end: the old clocks are gone, and the progress counts the clocks to make, which a worker's plan gives.
 */
async function startsGeneration(page) {
    page.setDefaultTimeout(TIMEOUT_MS);
    // Configure's card with the examples, which a page without a build shows by itself
    await ensureToggle(page, page.getByRole('button', { name: 'Configure', exact: true }), 'aria-pressed', 'true');
    await page.getByRole('button', { name: 'More options' }).click();
    await page.getByRole('menuitem', { name: 'Getting started' }).click();
    await pickExample(page, RESULTS_EXAMPLE);
    await page.getByRole('button', { name: 'Generate', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[role="progressbar"][aria-label="Generating clocks"][aria-valuenow]')
        && !document.querySelector('[data-rail-clock]'));
}

/**
 * The Results view at a phone or tablet size, in a touch context (`isMobile`, `hasTouch`): one page carries
 * the states below in order, and every tap is a finger's (`fingerTap`). With `SWITCH_SHOTS` set to a folder, a
 * screenshot of each state goes there.
 */
async function phoneResultsAt(browser, url, viewport) {
    const errors = [];
    const width = viewport.width;
    const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, storageState: finishedResult });
    const shots = process.env.SWITCH_SHOTS;
    let page;
    const shoot = async (state) => {
        if (shots) await page.screenshot({ path: `${shots}/results-${width}-${state}.png`, fullPage: true, animations: 'disabled', caret: 'hide' });
    };
    const fail = (id, state, message) => errors.push(`${id}@${width} (${state}): ${message}`);
    /** Runs one check; a check that throws is reported and the state goes on */
    const check = async (id, state, run) => {
        try {
            const problems = await run();
            for (const problem of problems ?? []) fail(id, state, problem);
        } catch (error) {
            fail(id, state, error instanceof Error ? error.message.split('\n')[0] : String(error));
        }
    };
    /** Runs a state; when its taps fail, reports it and reloads the page (the results come back from the store) */
    const state = async (name, run) => {
        try {
            await run();
        } catch (error) {
            fail('state', name, error instanceof Error ? error.message.split('\n')[0] : String(error));
            await page.reload();
            await page.locator('[data-timing-results]').waitFor({ timeout: PHONE_TIMEOUT_MS });
            await settle(page);
        }
    };
    const timeline = name => page.locator('[role=group][aria-label="Timeline view"]').getByRole('button', { name, exact: true });
    const waitForView = async (name) => {
        await page.waitForFunction(() => ![...document.querySelectorAll('[role=status]')].some(el => el.textContent.includes('Recording this clock’s activity…')), undefined, { timeout: PHONE_TIMEOUT_MS });
        if (name === 'Flow replay') {
            await page.waitForFunction(() => {
                const clocks = [...document.querySelectorAll('[data-flow-clock]')];
                return clocks.length > 0 && clocks.every(clock => !clock.querySelector(':scope > [role=status]:not([data-flow-unrecorded])'));
            }, undefined, { timeout: PHONE_TIMEOUT_MS });
        } else {
            await page.locator('[data-row]').first().waitFor({ timeout: PHONE_TIMEOUT_MS });
        }
        await settle(page);
    };

    const A1 = s => check('A1', s, () => page.evaluate(({ boxes, width }) => {
        const out = [];
        if (window.innerWidth !== width) out.push(`innerWidth is ${window.innerWidth}, not ${width}`);
        if (document.documentElement.scrollWidth > window.innerWidth) out.push(`the page is ${document.documentElement.scrollWidth} px wide on a ${window.innerWidth} px screen`);
        for (const el of document.querySelectorAll(boxes)) {
            if (el.scrollWidth > el.clientWidth + 1) out.push(`${[...el.attributes].find(a => a.name.startsWith('data-'))?.name ?? el.tagName} holds ${el.scrollWidth} px in ${el.clientWidth} px`);
        }
        return out;
    }, { boxes: BOXES, width }));
    const A2 = s => check('A2', s, async () => {
        const column = await rectOf(page, '[aria-label="Selected clock timing"]');
        const inner = await page.evaluate(() => window.innerWidth);
        return column.width >= inner - 32 ? [] : [`the selected clock is ${column.width.toFixed(0)} px wide on a ${inner} px screen`];
    });
    const A3 = s => check('A3', s, async () => {
        const out = [];
        const rows = await rectOf(page, '[data-timing-rows]');
        if (!rows) return ['no [data-timing-rows]'];
        if (rows.height < 200) out.push(`[data-timing-rows] is ${rows.height.toFixed(0)} px tall`);
        if (rows.clientHeight < rows.scrollHeight - 2) out.push(`[data-timing-rows] shows ${rows.clientHeight} of ${rows.scrollHeight} px`);
        const lane = await rectOf(page, '[data-row] [role="img"]');
        const expected = viewport.height <= 820 ? 20 : 26;
        if (!lane || Math.abs(lane.height - expected) > 1) out.push(`the first lane is ${lane?.height.toFixed(1)} px tall, not ${expected}`);
        await page.waitForTimeout(500);
        const again = await rectOf(page, '[data-timing-rows]');
        if (Math.abs(again.height - rows.height) > 1) out.push(`[data-timing-rows] went from ${rows.height.toFixed(0)} to ${again.height.toFixed(0)} px tall in 500 ms`);
        return out;
    });
    const A4 = s => check('A4', s, () => page.evaluate(() => {
        const out = [];
        const results = document.querySelector('[data-timing-results]');
        const rail = results.firstElementChild.getBoundingClientRect();
        const column = document.querySelector('[aria-label="Selected clock timing"]').getBoundingClientRect();
        if (rail.height > 0.45 * window.innerHeight + 2) out.push(`the clock list is ${rail.height.toFixed(0)} px tall on a ${window.innerHeight} px screen`);
        if (rail.bottom > column.top + 0.5) out.push(`the clock list ends at ${rail.bottom.toFixed(0)}, below the selected clock's top ${column.top.toFixed(0)}`);
        const tracks = getComputedStyle(results).gridTemplateColumns.trim().split(/\s+/);
        if (tracks.length !== 1) out.push(`Results has ${tracks.length} columns: ${tracks.join(' ')}`);
        return out;
    }));
    const A6 = s => check('A6', s, async () => {
        const name = await rectOf(page, '[data-clock-heading="A"] [data-clock-name]');
        const out = [];
        if (name.width < 80) out.push(`the clock name is ${name.width.toFixed(0)} px wide`);
        if (name.scrollWidth > name.clientWidth + 1) out.push(`the clock name holds ${name.scrollWidth} px in ${name.clientWidth} px`);
        return out;
    });
    const A7 = s => check('A7', s, async () => {
        const out = [];
        for (const [name, locator] of [['Diagnostics', page.locator('[aria-label="Diagnostics"]')], ['Read this as text', page.locator('[data-read-as-text]')], ['Install guide', page.getByRole('button', { name: 'Install guide' })]]) {
            await fingerReach(page, locator).catch(error => out.push(`${name}: ${error.message.split('\n')[0]}`));
        }
        return out;
    });
    const A8 = s => check('A8', s, async () => {
        const verdict = await rectOf(page, '[data-clock-heading="A"] [data-fact=verdict]');
        const button = await rectOf(page, '[aria-label="Diagnostics"]');
        const meet = verdict.left < button.right && button.left < verdict.right && verdict.top < button.bottom && button.top < verdict.bottom;
        return meet ? ['the verdict lies over the Diagnostics button'] : [];
    });
    const A11 = s => check('A11', s, () => page.evaluate(() => {
        const out = [];
        const rows = document.querySelector('[data-timing-rows]');
        const lane = document.querySelector('[data-row] [role="img"]');
        const label = document.querySelector('[data-row] > div:first-child > :first-child');
        const l = lane.getBoundingClientRect();
        if (l.width < 0.8 * rows.clientWidth) out.push(`the first lane is ${l.width.toFixed(0)} px wide in ${rows.clientWidth} px of rows`);
        if (label.getBoundingClientRect().bottom > l.top + 0.5) out.push('the first row label does not stand above its lane');
        for (const mark of document.querySelectorAll('[data-diff], [data-missed-mark]')) {
            const box = mark.closest('[data-row] > div')?.children[1];
            if (box && mark.getBoundingClientRect().top < box.getBoundingClientRect().bottom - 0.5) out.push(`a note (${mark.textContent.slice(0, 30)}) is not below its lane`);
        }
        return out;
    }));
    const A12 = s => check('A12', s, () => page.evaluate(({ markSelector, secondsSelector }) => {
        const out = [];
        const slider = [...document.querySelectorAll('[data-timing-results] [aria-label="Playhead tick scrubber"]')].find(el => el.getBoundingClientRect().width > 0);
        if (!slider) return ['no tick scrubber'];
        const s = slider.getBoundingClientRect();
        if (s.width < window.innerWidth - 64) out.push(`the tick scrubber is ${s.width.toFixed(0)} px wide on a ${window.innerWidth} px screen`);
        const marks = [...slider.querySelectorAll(markSelector)].map(el => el.getBoundingClientRect()).sort((a, b) => a.left - b.left);
        if (marks.length < 2) out.push(`${marks.length} axis marks`);
        marks.forEach((m, i) => {
            if (m.left < s.left - 1 || m.right > s.right + 1) out.push(`axis mark ${i} runs from ${m.left.toFixed(0)} to ${m.right.toFixed(0)}, outside the scrubber ${s.left.toFixed(0)}–${s.right.toFixed(0)}`);
            if (i > 0 && marks[i - 1].right > m.left) out.push(`axis marks ${i - 1} and ${i} overlap by ${(marks[i - 1].right - m.left).toFixed(1)} px`);
        });
        const seconds = [...slider.querySelectorAll(secondsSelector)];
        if (seconds.length !== marks.length) out.push(`${seconds.length} seconds labels for ${marks.length} axis marks`);
        if (seconds.some(el => getComputedStyle(el).display !== 'none')) out.push('the axis shows seconds');
        return out;
    }, { markSelector: AXIS_MARK, secondsSelector: AXIS_SECONDS }));
    const A13 = s => check('A13', s, () => smallControls(page));
    const A14 = s => check('A14', s, async () => {
        if (!(await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) return ['context reports a fine pointer'];
        return (await page.getByText('Shift-click compare').isVisible()) ? ['"Shift-click compare" shows on a touch screen'] : [];
    });
    const A15 = s => check('A15', s, () => page.evaluate(() => {
        const out = [];
        const dl = document.querySelector('[data-clock-header] dl');
        if (dl.scrollWidth > dl.clientWidth + 1) out.push(`the facts hold ${dl.scrollWidth} px in ${dl.clientWidth} px`);
        for (const fact of dl.querySelectorAll('[data-fact]')) {
            const r = fact.getBoundingClientRect();
            if (r.left < 0 || r.right > window.innerWidth) out.push(`the fact ${fact.getAttribute('data-fact')} runs from ${r.left.toFixed(0)} to ${r.right.toFixed(0)}`);
            if (fact.scrollWidth > fact.clientWidth + 1) out.push(`the fact ${fact.getAttribute('data-fact')} holds ${fact.scrollWidth} px in ${fact.clientWidth} px`);
        }
        return out;
    }));
    const A16 = s => check('A16', s, () => page.evaluate(({ reach }) => {
        const out = [];
        const rows = document.querySelector('[data-timing-rows]').getBoundingClientRect();
        for (const el of document.querySelectorAll('[data-lane-chip], [data-group-head]')) {
            const r = el.getBoundingClientRect();
            if (r.left < rows.left - 1 || r.right > rows.right + 1) out.push(`${el.hasAttribute('data-lane-chip') ? 'lane chip' : 'group head'} "${el.textContent.slice(0, 30)}" runs from ${r.left.toFixed(0)} to ${r.right.toFixed(0)}, outside the rows ${rows.left.toFixed(0)}–${rows.right.toFixed(0)}`);
        }
        const fingerReach = new Function(`return (${reach})`)();
        for (const chip of document.querySelectorAll('[data-lane-chip]')) {
            const problem = fingerReach(chip).problem;
            if (problem && problem.includes('cut off')) out.push(problem);
        }
        return out;
    }, { reach: fingerReachInPage.toString() }));
    const A17reach = s => check('A17', s, () => unreachableControls(page));
    const A23 = s => check('A23', s, () => page.evaluate(canvasSelector => {
        const out = [];
        const now = document.querySelector('[data-on-now]').getBoundingClientRect();
        if (now.width < window.innerWidth - 64) out.push(`"On at tick" is ${now.width.toFixed(0)} px wide on a ${window.innerWidth} px screen`);
        const canvas = document.querySelector(canvasSelector).getBoundingClientRect();
        for (const chip of document.querySelectorAll('[data-test-chip]')) {
            const r = chip.getBoundingClientRect();
            if (r.left < canvas.left || r.right > canvas.right) out.push(`the test chip "${chip.textContent}" runs from ${r.left.toFixed(0)} to ${r.right.toFixed(0)}, outside the timeline ${canvas.left.toFixed(0)}–${canvas.right.toFixed(0)}`);
        }
        return out;
    }, CANVAS));
    const F2 = s => check('F2', s, async () => {
        const group = await rectOf(page, '[role=group][aria-label="Timeline view"]');
        const inner = await page.evaluate(() => window.innerWidth);
        return group.left >= 0 && group.right <= inner ? [] : [`the timeline views run from ${group.left.toFixed(0)} to ${group.right.toFixed(0)} on a ${inner} px screen`];
    });

    try {
        page = await openedResults(context, url, errors);

        await state('default', async () => {
            await shoot('default');
            await A1('default'); await A2('default'); await A3('default'); await A4('default'); await A6('default');
            await A7('default'); await A8('default'); await A11('default'); await A12('default'); await A13('default');
            await A14('default'); await A15('default'); await A16('default');
            await check('A17', 'default', async () => {
                const out = await unreachableControls(page);
                await fingerTap(page, page.locator('[data-unit="fold"] [data-fold][aria-expanded="false"]'));
                if (await page.locator('[data-unit="fold"] [data-fold][aria-expanded="true"]').count() === 0) out.push('tapping a folded row did not open it');
                return out;
            });
            await check('A18', 'default', async () => {
                // twice: the first change of a period has none before it when the period starts as the last one ended
                await fingerTap(page, page.getByRole('button', { name: 'Next enable change' }));
                await fingerTap(page, page.getByRole('button', { name: 'Next enable change' }));
                const tick = Number(await page.locator('[data-tick-input]').inputValue());
                const out = tick > 0 ? [] : [`the tick is ${tick} after Next enable change`];
                await fingerReach(page, page.getByRole('button', { name: 'Previous enable change' })).catch(error => out.push(`Previous enable change: ${error.message.split('\n')[0]}`));
                return out;
            });
            await A23('default');
        });

        await state('views', async () => {
            for (const name of ['Activity', 'Period parts', 'Item transfers', 'Flow replay', 'Enable windows']) {
                const s = `view ${name}`;
                await fingerTap(page, timeline(name));
                await waitForView(name);
                await shoot(`view-${name.toLowerCase().replace(/ /g, '-')}`);
                await check('A5', s, async () => {
                    const out = [];
                    if (await timeline(name).getAttribute('aria-pressed') !== 'true') out.push(`${name} is not pressed after a tap`);
                    const content = await rectOf(page, name === 'Flow replay' ? VIEW_BODY : '[data-timing-rows]');
                    if (!content) return [...out, 'no view content'];
                    if (content.height < 300) out.push(`the view is ${content.height.toFixed(0)} px tall`);
                    if (content.clientHeight < content.scrollHeight - 2) out.push(`the view shows ${content.clientHeight} of ${content.scrollHeight} px`);
                    return out;
                });
                await F2(s); await A1(s); await A13(s); await A17reach(s);
                if (name === 'Period parts' || name === 'Flow replay') await A12(s);
                if (name === 'Flow replay') {
                    await check('A19', s, () => page.evaluate(canvasSelector => {
                        const canvas = document.querySelector(canvasSelector).getBoundingClientRect();
                        return [...document.querySelectorAll('[data-flow-group]')].flatMap(el => {
                            const r = el.getBoundingClientRect();
                            return r.left < canvas.left - 1 || r.right > canvas.right + 1 ? [`the route "${el.textContent.slice(0, 30)}" runs from ${r.left.toFixed(0)} to ${r.right.toFixed(0)}, outside ${canvas.left.toFixed(0)}–${canvas.right.toFixed(0)}`] : [];
                        });
                    }, CANVAS));
                }
            }
        });

        await state('compare', async () => {
            await fingerTap(page, page.locator('[data-rail-compare]'));
            await page.locator('[data-clock-heading="B"]').waitFor({ timeout: 5_000 });
            await shoot('compare');
            await A1('compare'); await A6('compare'); await A11('compare'); await A12('compare'); await A13('compare'); await A15('compare');
            await check('A20', 'compare', async () => {
                await fingerTap(page, timeline('Flow replay'));
                await waitForView('Flow replay');
                await shoot('compare-flow');
                const out = await page.evaluate(() => {
                    const [a, b] = [...document.querySelectorAll('[data-flow-clock]')].map(el => el.getBoundingClientRect());
                    if (!a || !b) return ['Flow replay shows fewer than two clocks'];
                    const problems = [];
                    if (b.top < a.bottom - 0.5) problems.push('the two clocks of Flow replay do not stack');
                    for (const r of [a, b]) if (r.width < window.innerWidth - 48) problems.push(`a clock of Flow replay is ${r.width.toFixed(0)} px wide`);
                    return problems;
                });
                await fingerTap(page, timeline('Enable windows'));
                await waitForView('Enable windows');
                return out;
            });
            await fingerTap(page, page.locator('[data-rail-compare][aria-label^="Stop comparing"]'));
            await page.locator('[data-clock-heading="B"]').waitFor({ state: 'detached', timeout: 5_000 });
        });

        await state('build', async () => {
            await check('A9', 'build', async () => {
                await fingerTap(page, page.locator('[data-build-toggle]'));
                await page.locator('svg[aria-label="The layout of the build"]').waitFor({ state: 'visible', timeout: 10_000 });
                await settle(page);
                const out = await page.evaluate(() => {
                    const problems = [];
                    if (document.querySelector('aside[aria-label="The build"]')) problems.push('the build docks beside the timeline');
                    const under = document.querySelector('[data-build-under]')?.getBoundingClientRect();
                    const expected = Math.min(0.6 * window.innerHeight, 480);
                    if (!under || Math.abs(under.height - expected) > 1) problems.push(`the build box is ${under?.height.toFixed(0)} px tall, not ${expected.toFixed(0)}`);
                    const dock = document.querySelector('[data-build-dock]').getBoundingClientRect();
                    const rows = document.querySelector('[data-timing-rows]').getBoundingClientRect();
                    if (dock.height < 240) problems.push(`the build is ${dock.height.toFixed(0)} px tall`);
                    if (dock.width < window.innerWidth - 32) problems.push(`the build is ${dock.width.toFixed(0)} px wide`);
                    if (dock.top < rows.bottom - 0.5) problems.push('the build does not stand below the timeline');
                    const svg = document.querySelector('svg[aria-label="The layout of the build"]').getBoundingClientRect();
                    if (svg.height < 150) problems.push(`the layout picture is ${svg.height.toFixed(0)} px tall`);
                    return problems;
                });
                return out;
            });
            await shoot('build');
            await A1('build'); await A2('build'); await A3('build'); await A13('build');
            await check('A10', 'build', async () => {
                await fingerTap(page, page.locator('[data-build-toggle]'));
                const out = [];
                if (await page.locator('[data-build-dock]').count() > 0) out.push('the build still shows after Hide build');
                const text = await page.locator('[data-build-toggle]').textContent();
                if (text.trim() !== 'Show build') out.push(`the build button reads "${text.trim()}"`);
                return out;
            });
        });

        await state('text', async () => {
            await check('A21', 'text', async () => {
                const button = page.locator('[data-read-as-text]');
                await fingerTap(page, button);
                const out = [];
                if (await button.getAttribute('aria-expanded') !== 'true') out.push('Read this as text did not open');
                const panel = await rectOf(page, '[data-text-panel]');
                if (!panel || panel.height === 0) out.push('the text panel is not visible');
                else if (panel.clientHeight < Math.min(panel.scrollHeight, 120)) out.push(`the text panel shows ${panel.clientHeight} of ${panel.scrollHeight} px`);
                return out;
            });
            await A1('text');
            await shoot('text');
            await fingerTap(page, page.locator('[data-read-as-text]'));
        });

        await state('install', async () => {
            const dialog = page.getByRole('dialog', { name: 'Install in Factorio' });
            await check('A22', 'install', async () => {
                await fingerTap(page, page.getByRole('button', { name: 'Install guide' }));
                await dialog.waitFor({ state: 'visible', timeout: 5_000 });
                const box = await dialog.boundingBox();
                const inner = await page.evaluate(() => window.innerWidth);
                return box.x >= 0 && box.x + box.width <= inner ? [] : [`the install guide runs from ${box.x.toFixed(0)} to ${(box.x + box.width).toFixed(0)}`];
            });
            await A1('install');
            await shoot('install');
            await fingerTap(page, dialog.getByRole('button', { name: 'Close', exact: true }));
            await dialog.waitFor({ state: 'detached', timeout: 5_000 });
        });

        await state('touch', async () => {
            // a finger swipes down (the page scrolls up) from the middle of the screen; CDP's synthesizeScrollGesture
            // scrolls nothing in the headless shell, so the swipe is touch events, 15 moves over 300 px
            await check('A24', 'touch', async () => {
                const out = [];
                const cdp = await page.context().newCDPSession(page);
                for (const [name, selector] of [['a timeline lane', '[data-row] [role="img"]'], ['the tick scrubber', '[data-timing-results] [aria-label="Playhead tick scrubber"]']]) {
                    const start = await page.evaluate(selector => {
                        const element = document.querySelector(selector);
                        const first = element.getBoundingClientRect();
                        window.scrollTo({ top: window.scrollY + first.top + first.height / 2 - window.innerHeight / 2, behavior: 'instant' });
                        const r = element.getBoundingClientRect();
                        const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
                        const hit = document.elementFromPoint(x, y);
                        return { x, y, scrollY: window.scrollY, on: Boolean(hit && (hit === element || element.contains(hit))) };
                    }, selector);
                    if (!start.on) { out.push(`${name}: a finger at its centre does not touch it`); continue; }
                    if (start.scrollY < 150) { out.push(`${name}: the page above it is ${start.scrollY.toFixed(0)} px, too little to swipe`); continue; }
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y }] });
                    for (let step = 1; step <= 15; step++) {
                        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x, y: start.y + step * 20 }] });
                        await page.waitForTimeout(16);
                    }
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    // up to 800 ms, until the page has scrolled and stands still
                    const after = await page.evaluate(from => new Promise((resolve) => {
                        const end = performance.now() + 800;
                        let last = window.scrollY, still = 0;
                        const look = () => {
                            still = window.scrollY === last ? still + 1 : 0;
                            last = window.scrollY;
                            if (performance.now() > end || (from - last >= 100 && still >= 6)) resolve(last);
                            else requestAnimationFrame(look);
                        };
                        look();
                    }), start.scrollY);
                    if (start.scrollY - after < 100) out.push(`a swipe down from ${name} scrolled the page up by ${(start.scrollY - after).toFixed(0)} px`);
                }
                await cdp.detach();
                return out;
            });
            await check('A25', 'touch', async () => {
                const out = [];
                const preview = page.locator('[data-rail-preview]');
                await page.locator('[data-rail-clock][aria-selected="true"]').focus();
                await settle(page);
                if (await preview.isVisible()) out.push('the clock preview opens on focus');
                const name = await page.locator('[data-clock-heading="A"] [data-clock-name]').innerText();
                const second = page.locator('[data-rail-clock]').nth(1);
                await fingerTap(page, second);
                if (await second.getAttribute('aria-selected') !== 'true') out.push('the second clock is not selected after a tap');
                if (await page.locator('[data-clock-heading="A"] [data-clock-name]').innerText() === name) out.push('the selected clock name did not change');
                if (await preview.isVisible()) out.push('the clock preview shows after a tap');
                return out;
            });
            await A1('second-clock');
            await shoot('second-clock');
        });

        await startsGeneration(page);
    } catch (error) {
        errors.push(page ? await failure(page, error) : String(error));
    } finally {
        await context.close();
    }
    return errors;
}

/** Step across both a Tick digit boundary and the change from 1.68s to 1.7s near the toolbar's wrap point. */
async function timelineTransportAtWrap(page) {
    // At this viewport the toolbar is 996 px wide, where Group by and Compare wrapped at tick 101 but fit at 102.
    await page.setViewportSize({ width: 1786, height: 1080 });
    const toolbar = page.getByRole('toolbar', { name: 'Timeline controls' });
    await toolbar.getByRole('button', { name: 'Period parts', exact: true }).click();
    const tickField = toolbar.getByRole('spinbutton', { name: 'Tick' });
    const step = toolbar.getByRole('button', { name: 'Step forward one tick' });
    await tickField.fill('99');
    await tickField.press('Tab');
    await page.evaluate(() => document.fonts.ready);

    const states = [];
    for (let tick = 99; tick <= 102; tick++) {
        if (tick > 99) await step.click();
        await settle(page);
        const actual = await tickField.inputValue();
        if (actual !== String(tick)) throw new Error(`Expected Tick ${tick}, got ${actual}`);
        const layout = await toolbar.evaluate(element => {
            const boxes = Array.from(element.children, child => child.getBoundingClientRect());
            const rows = boxes.filter((box, index) => index === 0 || box.top >= boxes[index - 1].bottom).length;
            return {
                rows,
                readoutWidth: element.querySelector('.MuiTypography-caption').getBoundingClientRect().width,
                tickWidth: element.querySelector('[data-tick-input]').getBoundingClientRect().width,
            };
        });
        states.push({ tick, ...layout });
    }
    const [first, ...rest] = states;
    return rest.every(state => state.rows === first.rows && state.readoutWidth === first.readoutWidth && state.tickWidth === first.tickWidth)
        ? [] : [`Timeline controls change layout as ticks advance: ${JSON.stringify(states)}`];
}

/**
 * The Results view on desktop sizes in a plain (mouse) context, one page resized in turn: two columns at
 * 900 px and wider (three at 1920, where the build docks beside the timeline), the clock list beside the selected clock
 * at exactly 900 px, nothing wider than the screen, and the "Shift-click compare" hint for a mouse.
 */
async function desktopResultsAt(browser, url) {
    const errors = [];
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, storageState: finishedResult });
    let page;
    try {
        page = await openedResults(context, url, errors);
        for (const [width, height, tracks] of [[1920, 1080, 3], [1440, 900, 2], [1024, 768, 2], [900, 900, 2]]) {
            await page.setViewportSize({ width, height });
            await settle(page);
            const facts = await page.evaluate(() => {
                const rail = document.querySelector('[data-timing-results]').firstElementChild.getBoundingClientRect();
                const column = document.querySelector('[aria-label="Selected clock timing"]').getBoundingClientRect();
                return {
                    tracks: getComputedStyle(document.querySelector('[data-timing-results]')).gridTemplateColumns.trim().split(/\s+/).length,
                    wide: document.documentElement.scrollWidth > window.innerWidth,
                    railRight: rail.right, railTop: rail.top, columnLeft: column.left, columnTop: column.top,
                };
            });
            if (facts.tracks !== tracks) errors.push(`Results@${width}: Results has ${facts.tracks} columns, not ${tracks}`);
            if (facts.wide) errors.push(`Results@${width}: the page is wider than the screen`);
            if (width === 900 && (facts.railRight > facts.columnLeft || Math.abs(facts.railTop - facts.columnTop) > 1)) errors.push('Results@900: the clock list does not stand beside the selected clock');
            if (width === 1440 && !(await page.getByText('Shift-click compare').isVisible())) errors.push('Results@1440: "Shift-click compare" does not show for a mouse');
        }
        errors.push(...await timelineTransportAtWrap(page));
        await startsGeneration(page);
    } catch (error) {
        errors.push(page ? await failure(page, error) : String(error));
    } finally {
        await context.close();
    }
    return errors;
}

const workerProblems = splitWorkers();
if (workerProblems.length > 0) {
    console.error(`The production build splits a worker:\n${workerProblems.map((problem) => `  ${problem}`).join('\n')}`);
} else {
    console.log('The production build keeps each worker in one file');
}

const comparisonProblems = comparisonFiles();
if (comparisonProblems.length > 0) {
    console.error(`The production build holds the comparison of the previews:\n${comparisonProblems.map(problem => `  ${problem}`).join('\n')}`);
} else {
    console.log('The production build has no words of the comparison of the previews');
}

/** The seconds since `start`, for the progress lines: a step that slows down shows in the log */
const took = start => ` (${((Date.now() - start) / 1000).toFixed(1)} s)`;

const reference = (sample, example) => (browser, url, server) => onDefaultSimulator(browser, url, sample, example, server);

/** How each step of browser-steps.ts runs: gives its errors, none when it passed */
const RUNS = new Map([
    ['Generate the logistic science example; its result text names the backpressure start', generateAt],
    ...CORE_EXAMPLES.map(([sample, example]) => [`Match the ${sample} worker reference`, reference(sample, example)]),
    ...PHONE_VIEWPORTS.map(viewport => [`The Results view is one column with every control in reach on a ${viewport.width}x${viewport.height} touch screen`,
        (browser, url) => phoneResultsAt(browser, url, viewport)]),
    ['The Results view keeps its desktop columns, and the Timeline controls stay in place as ticks advance', desktopResultsAt],
    ['Check and generate the furnace', checkFurnace],
    ['The result text names the cold start', coldStartTextAt],
    ['Repair the output route with focus preserved', repairOutputFocusAt],
    ['Turn the cold start switch on and off', coldStartSwitchAt],
    ['Paste setpoint item names fit at 900 and 390 px', pasteSetpointItemFitsAt],
    ['A missing simulator shows its error and no result', unavailableSimulator],
]);
const listed = new Set(BROWSER_STEPS.map(({ what }) => what));
const unmatched = [...listed.symmetricDifference(new Set(RUNS.keys()))];
if (unmatched.length > 0) throw new Error(`browser-steps.ts and RUNS do not name the same steps: ${unmatched.join('; ')}`);

const START = {
    [DEV]: () => createServer({ root, logLevel: 'warn', server: { port: 5173 } }).then((server) => server.listen()),
    [BUILT]: () => preview({ root, logLevel: 'warn', preview: { port: 4173, open: false } }),
};
const servers = {};
for (const server of new Set(planned.map(step => step.server))) servers[server] = await START[server]();
const browser = await chromium.launch();
let passed = 0;

const steps = planned.map(({ name, what, server, after }) => ({
    name,
    after,
    async run() {
        const start = Date.now();
        const errors = await RUNS.get(what)(browser, servers[server].resolvedUrls.local[0], server).catch(error => [String(error)]);
        if (errors.length > 0) {
            console.error(`FAILED${took(start)}: ${name}\n${errors.map(error => `  ${error}`).join('\n')}`);
        } else {
            passed++;
            console.log(`Passed${took(start)}: ${name}`);
        }
    },
}));

/** Pages open at once. Each generates in workers of its own */
const PAGES = 3;
try {
    await atOnce(steps, PAGES);
} finally {
    console.log(`${passed} of ${steps.length} steps passed${part.parts > 1 ? ` in part ${part.part}/${part.parts}, of ${BROWSER_STEPS.length} in all parts` : ''}`);
    await browser.close();
    await Promise.all(Object.values(servers).map(server => server.close()));
}
process.exit(workerProblems.length > 0 || comparisonProblems.length > 0 || passed !== steps.length ? 1 : 0);
