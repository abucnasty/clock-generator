import { globSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const root = resolve(__dirname, '../..');

/** Raw text keyed by the package-relative path, independent of the caller's directory. */
function jsonFiles(pattern: string): Record<string, string> {
    const files = globSync(pattern, { cwd: root }).sort();
    return Object.fromEntries(files.map(file => [file.split(sep).join('/'), readFileSync(resolve(root, file), 'utf8')]));
}

export const configSampleFiles = () => jsonFiles('resources/config-samples/**/*.json');
export const testConfigFiles = () => jsonFiles('tests/configs/*.json');
export { automationRow, type AutomationRowOptions } from './automation-row';
export { fluidRateBeltConfig, fluidRateHandConfig } from './fluid-rate-hand-config';
export {
    mergeable_automation_period,
    mergeable_automation_row,
    mergeableAutomationWindows,
    separatedAutomationWindows,
} from './mergeable-automation-row';
export { siloWithoutDrill } from './silo-builds';
export { wagonOfTwoItems } from './wagon-of-two-items';
