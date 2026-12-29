import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const components = import.meta.glob(['./**/*.tsx', '../features/**/*.tsx'], { eager: false, query: '?raw', import: 'default' });

function onlyMatch(file: string) {
    const matches = Object.keys(components).filter(path => path.endsWith(`/${file}.tsx`));
    expect(matches, file).toHaveLength(1);
    return matches[0];
}

async function source(file: string) {
    return await components[onlyMatch(file)]() as string;
}

it.each(['ImportPairedEditor'])('%s uses the shared immediate item suggestions', async file => {
    expect(await source(file)).toMatch(/<ItemPickerSuggestions\b/);
});

it('chooses the research profile in the import dialog with the shared profile select', async () => {
    expect(await source('BlueprintImportPanel')).toMatch(/<ResearchProfileSelect\b/);
});

it('uses the shared quality control for the inserter Automatic choice', async () => {
    expect(await source('InserterKindFields')).toMatch(/<QualityField\b[^>]*\bautomatic\b/);
});

it.each(['FilterSlotSelector', 'ChestFilterSlotSelector', 'ContainerFilterGrid'])('%s uses the shared slot trigger', async file => {
    expect(await source(file)).toMatch(/<FilterSlotTrigger\b/);
});

it.each(['LaneFactFields', 'ConditionRow', 'StatusConditionRow', 'PickupTypeSelect', 'NearLaneSelect', 'SetpointForm',
    'timing/TimingResults', 'FlowReplay'])('%s uses the shared dropdown for its compact choices', async file => {
    expect(await source(file)).toMatch(/<SelectField\b/);
});

describe('the lint configuration', () => {
    const IMPORTS = '@typescript-eslint/no-restricted-imports';
    const SYNTAX = 'no-restricted-syntax';
    const SHARED = 'Use SelectField for a choice, NumberField for a number, ItemPickerField for an item, fluid or recipe, '
        + 'EntitySelector for an entity and QualityField for a quality.';
    const LISTED = 'raw_input_owners in eslint.config.js';
    const NEW = 'src/components/NewPanel.tsx';
    const TEXT_OWNER = 'src/components/ManualBlueprintDialog.tsx';
    const IMPORT_EXPORT = 'src/features/import/ConfigImportExport.tsx';

    const eslint = new ESLint({ cwd: fileURLToPath(new URL('../..', import.meta.url)) });

    /** The problems of the two rules, and a parse error, which would hide them */
    async function problems(file: string, code: string) {
        const [result] = await eslint.lintText(code, { filePath: file });
        return result.messages.filter(({ ruleId, fatal }) => fatal || ruleId === IMPORTS || ruleId === SYNTAX);
    }

    const problem = (rule: string, ...texts: string[]) => ({
        ruleId: rule,
        message: expect.toSatisfy((message: string) => texts.every(text => message.includes(text)), `has ${texts.join(' and ')}`),
    });

    const rawImport = (name: string) => problem(IMPORTS, `'${name}' import from '@mui/material'`, SHARED, LISTED);

    const lazy = problem(SYNTAX, 'import()', SHARED);
    const native = problem(SYNTAX, 'native', SHARED);
    const engine = problem(SYNTAX, 'Only the simulation worker loads the engine.');
    const colour = problem(SYNTAX, 'Set the colour in sx');

    const NO_FIELD_OF_ITS_OWN = ['TextField', 'Select', 'NativeSelect', 'Autocomplete', 'MenuItem', '<input>'];
    const NO_DROPDOWN_OF_ITS_OWN = ['Select', 'MenuItem', 'TextField'];
    it.each([
        ...['BlueprintImportPanel', 'ImportPairedEditor', 'ImportPanelParts', 'ImportReviewPanel', 'ImportSettingsPanel', 'PartPicker']
            .map(file => ({ file, forbidden: NO_FIELD_OF_ITS_OWN })),
        ...['LaneFactFields', 'ConditionRow', 'StatusConditionRow', 'PickupTypeSelect', 'NearLaneSelect', 'SetpointForm',
            'timing/TimingResults', 'FlowReplay'].map(file => ({ file, forbidden: NO_DROPDOWN_OF_ITS_OWN })),
    ])('forbids $file an input of its own', async ({ file, forbidden }) => {
        const path = onlyMatch(file).replace(/^\.\.\//, 'src/').replace(/^\.\//, 'src/components/');
        const names = forbidden.filter(name => name !== '<input>');
        const natives = forbidden.filter(name => name === '<input>');
        const code = `import { ${names.join(', ')} } from '@mui/material';
const LazySelect = lazy(() => import('@mui/material/Select'));
export const Panel = () => <><LazySelect />${natives.map(() => '<input />').join('')}</>;`;
        expect(await problems(path, code)).toMatchObject([...names.map(rawImport), lazy, ...natives.map(() => native)]);
    });

    const jsx = (element: string) => `export const Panel = () => ${element};`;
    const textField = (attribute: string) => `import { TextField as Field } from '@mui/material';\n${jsx(`<Field ${attribute} />`)}`;
    const lazyImport = (source: string) => `export const Panel = lazy(() => import(${source}));`;
    const styled = (call: string) => `export const Panel = ${call};`;
    const file_input = '<input type="file" />';

    it.each([
        ['a named import', NEW, "import { TextareaAutosize } from '@mui/material';", rawImport('TextareaAutosize')],
        ['an aliased import', NEW, "import { TextField as Field } from '@mui/material';", rawImport('TextField')],
        ['a namespace import', NEW, "import * as Mui from '@mui/material';", problem(IMPORTS, "'Select'", "from '@mui/material'", SHARED, LISTED)],
        ['a deep import', NEW, "import Choice from '@mui/material/Select';", problem(IMPORTS, "'@mui/material/Select' import", SHARED, LISTED)],
        ['a deeper import', NEW, "import Base from '@mui/material/InputBase/InputBase';", problem(IMPORTS, "'@mui/material/InputBase/InputBase' import", SHARED, LISTED)],
        ['a re-export', NEW, "export { MenuItem as Row } from '@mui/material';", rawImport('MenuItem')],
        ['a re-export of all', NEW, "export * from '@mui/material';", problem(IMPORTS, "'Select'", SHARED, LISTED)],
        ['a Base UI select', NEW, "import { Select } from '@base-ui/react/select';", problem(IMPORTS, "'@base-ui/react/select' import", SHARED, LISTED)],
        ['a Base UI select from the index', NEW, "import { Select } from '@base-ui/react';", problem(IMPORTS, "'Select' import from '@base-ui/react'", SHARED, LISTED)],
        ['a raw import in a .ts file', 'src/utils/newInputs.ts', "export { Select } from '@mui/material';", rawImport('Select')],
        ['a raw import in the worker', 'src/worker/simulation.worker.ts', "import { Select } from '@mui/material';", rawImport('Select')],
        ['a raw input an owner does not own', 'src/controls/SelectField.tsx', "import { MenuItem, Select, TextField } from '@mui/material';", rawImport('TextField')],
        ['the engine in an owner', 'src/controls/NumberField.tsx', "import { importBlueprint } from 'clock-generator/browser';", problem(IMPORTS, "'clock-generator/browser' import", 'Import only types from the engine')],
        ['a native select', NEW, jsx('<select />'), native],
        ['a native textarea', NEW, jsx('<textarea />'), native],
        ['a native input as component', NEW, jsx('<Box component="input" />'), native],
        ['a native input as component in braces', NEW, jsx("<Box component={'input'} />"), native],
        ['a native input by createElement', NEW, "export const field = React.createElement('input');", native],
        ["styled('input')", NEW, styled("styled('input')({ width: 1 })"), native],
        ["styled('select') with options", NEW, styled("styled('select', { label: 'x' })({ width: 1 })"), native],
        ["styled('textarea') of a namespace", NEW, styled("Mui.styled('textarea')({ width: 1 })"), native],
        ['styled.input', NEW, styled('styled.input`width: 1px`'), native],
        ['a lazy raw input', NEW, lazyImport("'@mui/material/Select'"), lazy],
        ['a deeper lazy raw input', NEW, lazyImport("'@mui/material/Select/Select'"), lazy],
        ['a lazy Base UI select', NEW, lazyImport("'@base-ui/react/select'"), lazy],
        ['the lazy index of MUI', NEW, lazyImport("'@mui/material'"), lazy],
        ['the lazy index of Base UI', NEW, lazyImport("'@base-ui/react'"), lazy],
        ['a lazy raw input in a template string', NEW, lazyImport('`@mui/material/TextField`'), lazy],
        ['a lazy raw input in its owner', 'src/controls/SelectField.tsx', lazyImport("'@mui/material/Select'"), lazy],
        ['a lazy raw input in the worker', 'src/worker/simulation.worker.ts', lazyImport("'@mui/material/Select'"), lazy],
        ['the lazy engine in a template string', NEW, lazyImport('`clock-generator/browser`'), engine],
        ['select on an aliased text field', TEXT_OWNER, textField('select'), problem(SYNTAX, 'select attribute', SHARED)],
        ['select={true} on an aliased text field', TEXT_OWNER, textField('select={true}'), problem(SYNTAX, 'select attribute', SHARED)],
        ['type="number" on an aliased text field', TEXT_OWNER, textField('type="number"'), problem(SYNTAX, 'type="number"', SHARED)],
        ["type={'number'} on an aliased text field", TEXT_OWNER, textField("type={'number'}"), problem(SYNTAX, 'type="number"', SHARED)],
        ['a file input outside its file', NEW, jsx(file_input), native],
        ['a text input in the file with the file input', IMPORT_EXPORT, jsx('<input type="text" />'), native],
        ['an input without a type there', IMPORT_EXPORT, jsx('<input />'), native],
        ['a native select there', IMPORT_EXPORT, jsx('<select />'), native],
    ])('reports %s', async (_, file, code, expected) => {
        expect(await problems(file, code)).toMatchObject([expected]);
    });

    it.each([TEXT_OWNER, 'src/components/ConfigFlowDiagram.tsx', IMPORT_EXPORT])('keeps the other limits in %s, which has options of its own', async file => {
        expect(await problems(file, `export const load = () => import('clock-generator/browser');
export const Choice = lazy(() => import('@mui/material/Select'));
export const Field = styled('input')({});
export const Panel = () => <Box color="error"><select /></Box>;`)).toMatchObject([engine, lazy, native, colour, native]);
    });

    it.each([
        ['the shared components', NEW, `import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { SelectField } from '@/controls/SelectField';
export const Panel = () => <><SelectField /><NumberField /><ItemPickerField /></>;`],
        ['type-only imports', NEW, `import type { Select } from '@mui/material';
import type { TextFieldProps } from '@mui/material/TextField';
import { Box, type MenuItem } from '@mui/material';`],
        ['a menu and a label', NEW, "import { FormControl, InputAdornment, InputLabel, Menu } from '@mui/material';\nimport Label from '@mui/material/InputLabel';"],
        ['the icon named Input', NEW, "import Input from '@mui/icons-material/Input';"],
        ['the file input in its file', IMPORT_EXPORT, jsx(file_input)],
        ['select on another component', NEW, jsx('<Action select={select} />')],
        ['type="number" on another component', NEW, jsx('<Column type="number" />')],
        ['a lazy label', NEW, lazyImport("'@mui/material/InputLabel'")],
        ['the lazy icon named Input', NEW, lazyImport("'@mui/icons-material/Input'")],
        ['a type query of the engine', NEW, "export type Entry = import('clock-generator/browser').FindPreviewEntry;"],
        ['other styled elements', NEW, styled("[styled('div')({}), styled(Box)({}), styled.div({})]")],
        ['a raw input in a test', 'src/components/NewPanel.test.tsx', "import { MenuItem } from '@mui/material';"],
        ['the engine in the worker', 'src/worker/simulation.worker.ts', "import { importBlueprint } from 'clock-generator/browser';"],
    ])('accepts %s', async (_, file, code) => {
        expect(await problems(file, code)).toEqual([]);
    });
});
