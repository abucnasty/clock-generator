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

    const NO_FIELD_OF_ITS_OWN = ['TextField', 'Select', 'NativeSelect', 'Autocomplete', 'MenuItem', '<input>'];
    const NO_DROPDOWN_OF_ITS_OWN = ['Select', 'MenuItem', '<TextField select>'];
    it.each([
        ...['BlueprintImportPanel', 'ImportPairedEditor', 'ImportPanelParts', 'ImportReviewPanel', 'ImportSettingsPanel', 'PartPicker']
            .map(file => ({ file, forbidden: NO_FIELD_OF_ITS_OWN })),
        ...['LaneFactFields', 'ConditionRow', 'StatusConditionRow', 'PickupTypeSelect', 'NearLaneSelect', 'SetpointForm',
            'timing/TimingResults', 'FlowReplay'].map(file => ({ file, forbidden: NO_DROPDOWN_OF_ITS_OWN })),
    ])('forbids $file an input of its own', async ({ file, forbidden }) => {
        const path = onlyMatch(file).replace(/^\.\.\//, 'src/').replace(/^\.\//, 'src/components/');
        const names = forbidden.filter(name => !name.startsWith('<'));
        const elements = forbidden.filter(name => name.startsWith('<'));
        const code = `import { ${names.join(', ')} } from '@mui/material';\n`
            + `export const Panel = () => <>${elements.map(element => element.replace('>', ' />')).join('')}</>;\n`;
        expect(await problems(path, code)).toMatchObject([
            ...names.map(rawImport),
            ...elements.map(element => problem(SYNTAX, element === '<input>' ? 'native' : 'select attribute', SHARED)),
        ]);
    });

    const jsx = (element: string) => `export const Panel = () => ${element};`;
    const native = problem(SYNTAX, 'native', SHARED);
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
        ['select on a text field', NEW, jsx('<Field select />'), problem(SYNTAX, 'select attribute', SHARED)],
        ['select={true} on a text field', NEW, jsx('<Field select={true} />'), problem(SYNTAX, 'select attribute', SHARED)],
        ['type="number" on a text field', NEW, jsx('<Field type="number" />'), problem(SYNTAX, 'type="number"', SHARED)],
        ["type={'number'} on a text field", NEW, jsx("<Field type={'number'} />"), problem(SYNTAX, 'type="number"', SHARED)],
        ['a file input outside its file', NEW, jsx(file_input), native],
        ['a text input in the file with the file input', IMPORT_EXPORT, jsx('<input type="text" />'), native],
        ['an input without a type there', IMPORT_EXPORT, jsx('<input />'), native],
        ['a native select there', IMPORT_EXPORT, jsx('<select />'), native],
        ['the engine there', IMPORT_EXPORT, "export const engine = import('clock-generator/browser');", problem(SYNTAX, 'Only the simulation worker loads the engine.')],
        ['a colour that MUI ignores there', IMPORT_EXPORT, jsx('<Box color="error" />'), problem(SYNTAX, 'Set the colour in sx')],
    ])('reports %s', async (_, file, code, expected) => {
        expect(await problems(file, code)).toMatchObject([expected]);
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
        ['a raw input in a test', 'src/components/NewPanel.test.tsx', "import { MenuItem } from '@mui/material';"],
        ['the engine in the worker', 'src/worker/simulation.worker.ts', "import { importBlueprint } from 'clock-generator/browser';"],
    ])('accepts %s', async (_, file, code) => {
        expect(await problems(file, code)).toEqual([]);
    });
});
