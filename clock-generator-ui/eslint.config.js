import pure_entries from './scripts/pure-entries.json' with { type: 'json' }
import { join, relative, resolve, sep } from 'node:path'
import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import { reactRefresh } from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const wcagStrip = /\bWCAG\s+\d+\.\d+(?:\.\d+)?\b|\b\d+\.\d+\.\d+\s+for\s+(?:text|controls)\b/gi
const historyRegex =
  /(?:^|[\s([,;:])#(?!\d{6}\b)\d{2,}\b|\b(?:issue|pr|pull request)\s+#?\d+\b|\bv\d+\.\d+(?:\.\d+)?\b|\b\d+\.\d+\.\d+\b|\b(?:version|factorio|sidecar)\s+\d+\.\d+\b|\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b|\b\d{1,2}[-/]\d{1,2}[-/]\d{4}\b/i

const noHistoryRule = {
  create(context) {
    return {
      Program() {
        for (const token of context.sourceCode.getAllComments()) {
          const cleaned = token.value.replace(wcagStrip, '')
          if (historyRegex.test(cleaned)) {
            context.report({
              loc: token.loc,
              message: 'Do not keep issue/PR numbers, versions, or dates in code comments.',
            })
          }
        }
      },
    }
  },
}

// Check the TypeScript destination so relative paths, re-exports and type imports follow the same rule.
const source = resolve(import.meta.dirname, 'src')
const features = join(source, 'features')
const featureEntryRule = {
  create(context) {
    const caller = relative(source, context.filename)
    const owner = relative(features, context.filename).split(sep)[0]
    const canImportApp = caller.startsWith('app' + sep) || caller === 'main.tsx' || /\.test\.tsx?$/.test(caller)
    const { getSymbolAtLocation } = context.sourceCode.parserServices
    function check(node) {
      const file = getSymbolAtLocation(node)?.valueDeclaration?.fileName
      if (!file) return
      if (!canImportApp && relative(source, file).startsWith('app' + sep)) {
        context.report({ node, message: 'Pass the app dependency through the feature entry instead of importing the shell.' })
        return
      }
      const path = relative(features, file)
      // Every feature may import these files directly. The build checks that they never load a screen or a host.
      if (pure_entries.direct_import.includes(relative(source, file).split(sep).join('/'))) return
      const feature = path.split(sep)[0]
      if (feature === '..' || feature === owner || path === join(feature, 'index.ts')) return
      context.report({ node, message: 'Import through the ' + feature + ' feature entry.' })
    }
    return {
      'ImportDeclaration, ExportNamedDeclaration[source], ExportAllDeclaration, ImportExpression': node => check(node.source),
      TSImportType: node => check(node.source),
      TSExternalModuleReference: node => check(node.expression),
    }
  },
}

// What a layout build and a read of one hold is known in the model of the Layout view alone: the rest of the view reads and states it
// by the contract. The types tell a build and a read from all else, whatever the variable is called and however it is read.
const layout_model_message = 'Only model/ of the Layout view knows how a build is kept. Read it through the entities and the facts of the editor, and change it with the edits of model/ (docs/maintainer/layout-view-model.md).'
const layout_model_edits = ['setValues', 'setEntityAdditions', 'setBeltAdditions', 'setModules']
const layoutModelRule = {
  create(context) {
    const { getTypeAtLocation } = context.sourceCode.parserServices
    // a build that is saved as its entities says its format and has no rows, and only a read has the tiles of the belts
    const isKept = (type) => {
      const known = (type.isUnion() ? type.types : [type]).filter(one => one.getProperties().length > 0)
      return known.length > 0 && known.every(one => (one.getProperty('format') && !one.getProperty('machines')) || one.getProperty('belt_tiles'))
    }
    // a type that names a part of a build, as Pick does, still has the fields from where the build or the read declares them
    const isFieldOfKept = (type, name) => (type.isUnion() ? type.types : [type]).some(one => (one.getProperty(name)?.declarations ?? []).some(({ parent }) => {
      const names = (parent?.members ?? []).map(member => member.name?.text)
      return (names.includes('format') && !names.includes('machines'))
        || names.includes('stock_connections')
        || names.includes('belt_tiles')
        || (names.includes('stated') && names.includes('questions'))
        || (names.includes('status') && (names.includes('config') || names.includes('missing')))
    }))
    const report = node => context.report({ node, message: layout_model_message })
    // the kind of an outcome only tells whether there is a read
    const check = (node, at, names) => {
      const type = getTypeAtLocation(at)
      if (isKept(type) || names.some(name => name !== undefined && name !== 'kind' && isFieldOfKept(type, name))) report(node)
    }
    const nameOf = key => key?.type === 'Identifier' ? key.name : key?.value
    return {
      MemberExpression: node => check(node.property, node.object, [nameOf(node.property)]),
      ObjectPattern: node => { if (node.properties.length > 0) check(node, node, node.properties.map(({ key }) => nameOf(key))) },
      // a build that is written out, or copied with a change
      ObjectExpression: node => { if (node.properties.length > 0) check(node, node, []) },
      TSIndexedAccessType: node => check(node.indexType, node.objectType, [node.indexType.literal?.value]),
      'ImportDeclaration[source.value="clock-generator/light"] > ImportSpecifier'(node) {
        if (layout_model_edits.includes(node.imported.name)) context.report({ node, message: layout_model_message })
      },
    }
  },
}

const use_shared_input = 'Use SelectField for a choice, NumberField for a number, ItemPickerField for an item, fluid or recipe, EntitySelector for an entity and QualityField for a quality.'
const native_input_message = `Do not build a native input, select or textarea. ${use_shared_input}`

// A file may give a raw input or a helper any name, and a selector cannot follow a name to its import. This rule can, within one file.
const rawInputRule = {
  create(context) {
    const { sourceCode } = context
    const seen = new Set()

    function checkTextField(element) {
      if (seen.has(element)) return
      seen.add(element)
      for (const node of element.attributes) {
        if (node.name?.name === 'select') {
          context.report({ node, message: `The select attribute makes a text field a dropdown. ${use_shared_input}` })
        } else if (node.name?.name === 'type' && (node.value?.expression ?? node.value)?.value === 'number') {
          context.report({ node, message: `type="number" makes a text field a number field. ${use_shared_input}` })
        }
      }
    }

    function followTextField(variable) {
      if (seen.has(variable)) return
      seen.add(variable)
      for (const { identifier } of variable.references) {
        let user = identifier.parent
        // the type of a text field makes no text field
        if (user.type === 'TSTypeQuery') continue
        while (user.type === 'JSXMemberExpression') user = user.parent
        if (user.type === 'JSXExpressionContainer' && user.parent.name?.name === 'component') user = user.parent.parent
        if (user.type === 'JSXOpeningElement') checkTextField(user)
        // what is made with a text field counts as one: a copy, a styled one, a wrapper; its parameters do not
        for (let node = identifier.parent; node; node = node.parent) {
          sourceCode.getDeclaredVariables(node)
            .filter(({ defs }) => defs.some(def => def.node === node && def.type !== 'Parameter')).forEach(followTextField)
        }
      }
    }

    function checkHelper({ name, references }) {
      // no-restricted-syntax reports the plain names
      if (name === 'styled' || name === 'createElement') return
      for (const { identifier } of references) {
        const { parent } = identifier
        const element = parent.callee === identifier ? parent.arguments[0]?.value
          : parent.object === identifier && !parent.computed ? parent.property.name : undefined
        if (['input', 'select', 'textarea'].includes(element)) context.report({ node: parent, message: native_input_message })
      }
    }

    return {
      'ImportDeclaration > *.specifiers'(specifier) {
        const from = specifier.parent.source.value
        const name = specifier.imported?.name ?? (specifier.type === 'ImportDefaultSpecifier' ? 'default' : '*')
        const [variable] = sourceCode.getDeclaredVariables(specifier)
        const is_text_field = from === '@mui/material' ? name === 'TextField'
          : /^@mui\/material\/TextField(\/|$)/.test(from) && ['TextField', 'default', '*'].includes(name)
        if (is_text_field) followTextField(variable)
        const is_styled = name === 'styled' && ['@mui/material', '@mui/material/styles', '@mui/system', '@emotion/styled'].includes(from)
        if (is_styled || (name === 'default' && from === '@emotion/styled') || (name === 'createElement' && from === 'react')) checkHelper(variable)
      },
    }
  },
}

function baseNamingRules({ isTsx = false } = {}) {
  const constFormats = isTsx ? ['snake_case', 'UPPER_CASE', 'PascalCase'] : ['snake_case', 'UPPER_CASE']
  const rules = [
    // Functions and methods
    { selector: 'function', format: isTsx ? ['camelCase', 'PascalCase'] : ['camelCase'] },
    { selector: ['classMethod', 'typeMethod'], format: ['camelCase'] },
    {
      selector: ['variable', 'parameter'],
      types: ['function'],
      format: isTsx ? ['camelCase', 'PascalCase'] : ['camelCase'],
      leadingUnderscore: 'allow',
    },
    { selector: ['parameterProperty', 'classProperty', 'typeProperty'], types: ['function'], format: ['camelCase'] },
    // Types
    { selector: ['class', 'interface', 'typeAlias', 'typeParameter'], format: ['PascalCase'] },
    // Variables, parameters, properties, accessors, enums
    { selector: ['variable', 'parameter'], format: ['snake_case'], leadingUnderscore: 'allow' },
    { selector: 'variable', modifiers: ['const'], format: constFormats, leadingUnderscore: 'allow' },
    {
      selector: ['parameterProperty', 'classProperty', 'typeProperty', 'classicAccessor', 'autoAccessor'],
      format: ['snake_case'],
    },
    { selector: 'classProperty', modifiers: ['readonly'], format: ['snake_case', 'UPPER_CASE'] },
    { selector: ['enum', 'enumMember'], format: ['snake_case'] },
    // Non-owned name exemptions
    { selector: ['objectLiteralProperty', 'objectLiteralMethod'], format: null },
    { selector: ['variable', 'parameter'], modifiers: ['destructured'], format: null },
    {
      selector: ['classProperty', 'typeProperty', 'classMethod', 'typeMethod', 'classicAccessor', 'autoAccessor'],
      modifiers: ['requiresQuotes'],
      format: null,
    },
  ]
  if (!isTsx) {
    // React Context objects created in .ts hook files
    rules.push({
      selector: 'variable',
      modifiers: ['const'],
      filter: { regex: 'Context$', match: true },
      format: ['PascalCase'],
    })
  }
  return rules
}

// Two runs of one set of rules. `npm run lint` leaves the types out, which keeps ESLint small; `npm run lint:types`
// loads them, and GitHub's check runs that one. Naming-convention reads types through its options with `types`, and the
// feature-entry rule reads the symbols an import resolves to: both run only in the types run.
// npm sets `npm_lifecycle_event` to the name of the script it runs, on every system, so `npm run lint:types` is the types run.
// `lint:types` runs the same command as `lint`; only its name differs.
const withTypes = process.env.npm_lifecycle_event === 'lint:types'
// The light run also reports no unused eslint-disable directives: a directive for a typed fault has nothing to suppress without types,
// so it would be reported as unused. The types run reports them as before.

// Without types a name that may hold a function cannot be told from another. So every rule that a function-typed option
// could cover (same selector, no filter) also accepts the formats of that option. Options with a filter keep their own.
// Only the names of those selectors change: no other option of the list does.
function withoutTypes(rules) {
  const typedFormats = new Map()
  for (const rule of rules.filter(rule => rule.types)) {
    for (const selector of [rule.selector].flat()) {
      typedFormats.set(selector, [...new Set([...(typedFormats.get(selector) ?? []), ...rule.format])])
    }
  }
  return rules.filter(rule => !rule.types).flatMap(rule => {
    if (!rule.format || rule.filter) return [rule]
    return [rule.selector].flat().map(selector => typedFormats.has(selector)
      ? { ...rule, selector, format: [...new Set([...rule.format, ...typedFormats.get(selector)])] }
      : { ...rule, selector })
  })
}

// The same rule block with the types taken out: every option of naming-convention goes through withoutTypes.
function lightBlock(block) {
  const rule = block.rules?.['@typescript-eslint/naming-convention']
  if (!rule) return block
  const [level, ...options] = rule
  return { ...block, rules: { ...block.rules, '@typescript-eslint/naming-convention': [level, ...withoutTypes(options)] } }
}

// Each kind of input has one shared component (CONTRIBUTING.md, "Reuse shared UI components"), so only the files listed here
// import the raw inputs. `mui` holds names of @mui/material, `base_ui` paths of @base-ui/react. What a file does not name stays forbidden in it.
// `file_input` allows a native <input type="file">.
const free_text = { mui: ['TextField'] }
const action_menu = { mui: ['MenuItem'] }
const raw_input_owners = {
  'src/controls/SelectField.tsx': { mui: ['Select', 'MenuItem'] },
  'src/controls/NumberField.tsx': { mui: ['OutlinedInput'], base_ui: ['number-field'] },
  'src/controls/ItemPickerField.tsx': { mui: ['OutlinedInput'] },
  'src/controls/FilterItemPicker.tsx': { mui: ['TextField'] },
  'src/controls/SetpointRateField.tsx': { mui: ['TextField'] },
  'src/components/EntitySelector.tsx': { mui: ['Autocomplete', 'TextField'] },
  // the hidden file input of the import
  'src/features/import/ConfigImportExport.tsx': { file_input: true },
  // a name or a blueprint string
  'src/components/ManualBlueprintDialog.tsx': free_text,
  'src/components/ResearchProfilesDialog.tsx': free_text,
  'src/features/configuration/library/BuildLibraryDialogs.tsx': free_text,
  'src/features/import/PasteFromFactorioDialog.tsx': free_text,
  'src/features/results/copy/BlueprintOutput.tsx': free_text,
  // menus of actions, not of choices
  'src/components/ConfigFlowDiagram.tsx': action_menu,
  'src/features/configuration/library/BuildSwitcher.tsx': action_menu,
  'src/features/configuration/list/AddRow.tsx': action_menu,
  'src/features/configuration/list/RowActionsMenu.tsx': action_menu,
  'src/features/generation/check/MissingInserterAlert.tsx': action_menu,
  'src/features/import/ConfigImportExportMenu.tsx': action_menu,
}

const mui_inputs = [
  'Autocomplete', 'FilledInput', 'Input', 'InputBase', 'MenuItem', 'NativeSelect', 'OutlinedInput', 'Select', 'TextField', 'TextareaAutosize',
]
// the path of each Base UI input and its name in the index of the package
const base_ui_inputs = {
  autocomplete: 'Autocomplete',
  combobox: 'Combobox',
  field: 'Field',
  input: 'Input',
  'number-field': 'NumberField',
  select: 'Select',
}

function rawInputLimits({ mui = [], base_ui = [] } = {}) {
  const limit = {
    allowTypeImports: true,
    message: `${use_shared_input} A file that really owns a raw input is added to raw_input_owners in eslint.config.js.`,
  }
  const mui_names = mui_inputs.filter(name => !mui.includes(name))
  const base_ui_paths = Object.keys(base_ui_inputs).filter(path => !base_ui.includes(path))
  return {
    paths: [
      { ...limit, name: '@mui/material', importNames: mui_names },
      { ...limit, name: '@base-ui/react', importNames: base_ui_paths.map(path => base_ui_inputs[path]) },
    ],
    patterns: [
      { ...limit, regex: `^@mui/material/(?:${mui_names.join('|')})(?:/|$)`, caseSensitive: true },
      { ...limit, regex: `^@base-ui/react/(?:${base_ui_paths.join('|')})(?:/|$)`, caseSensitive: true },
    ],
  }
}

// A later block replaces the options of a rule and does not merge them, so a block that sets one of these two rules
// takes all of its options from importLimits or syntaxLimits: the engine limits are always in them.
function importLimits(owned) {
  const { paths, patterns } = rawInputLimits(owned)
  const engine_paths = ['clock-generator', 'clock-generator/browser', 'clock-generator/worker-engine'].map((name) => ({
    name,
    allowTypeImports: true,
    message: 'Import only types from the engine here; take values from clock-generator/light or ask the worker.',
  }))
  return ['error', { paths: [...engine_paths, ...paths], patterns }]
}

// An import() of a plain string, or of a template string without expressions. A regular expression in a selector takes a slash as [/].
const lazyImport = (pattern) => {
  const source = `/^(?:${pattern.replaceAll('/', '[/]')})$/`
  return `ImportExpression[source.value=${source}], ImportExpression[source.expressions.length=0][source.quasis.0.value.cooked=${source}]`
}

const native_input = '/^(input|select|textarea)$/'
const pageSyntaxLimits = ({ file_input = false } = {}) => [{
  // both compile, and neither gives the text a colour
  selector: "JSXOpeningElement[name.name=/^(Typography|DialogContentText)$/] > JSXAttribute[name.name='color'] Literal[value=/[.]/]",
  message: "Name the colour as MUI does (color=\"textSecondary\", \"error\"), or set a palette path in sx.",
}, {
  selector: "JSXOpeningElement[name.name=/^(Box|Stack)$/] > JSXAttribute[name.name='color']",
  message: "Set the colour in sx: MUI passes this prop on as an HTML attribute.",
}, {
  selector: [
    `JSXOpeningElement[name.name=${native_input}]${file_input ? ":not([name.name='input']:has(> JSXAttribute[name.name='type'][value.value='file']))" : ''}`,
    `JSXAttribute[name.name='component'] > Literal[value=${native_input}]`,
    `JSXAttribute[name.name='component'] > JSXExpressionContainer > Literal[value=${native_input}]`,
    `CallExpression[arguments.0.value=${native_input}]:matches([callee.name=/^(createElement|styled)$/], [callee.property.name=/^(createElement|styled)$/])`,
    `MemberExpression[object.name='styled'][property.name=${native_input}]`,
  ].join(', '),
  message: native_input_message,
}, {
  selector: lazyImport(`@mui/material(?:/(?:${mui_inputs.join('|')})(?:/.*)?)?|@base-ui/react(?:/(?:${Object.keys(base_ui_inputs).join('|')})(?:/.*)?)?`),
  message: `Do not load a raw input with import(). ${use_shared_input}`,
}]

const syntaxLimits = (owned) => ['error', {
  selector: lazyImport('clock-generator(?:/browser|/worker-engine)?'),
  message: 'Only the simulation worker loads the engine.',
}, ...pageSyntaxLimits(owned)]

const config = defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      // the preset would let a file export components gathered in an object
      reactRefresh.configs.vite({ allowCompoundComponents: false }),
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        // the types come from the nearest tsconfig.json. With references in it, ESLint opens each file by itself, which is slower
        ...(withTypes ? { projectService: true } : {}),
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      standard: { rules: { 'no-history': noHistoryRule, 'feature-entry': featureEntryRule, 'raw-input': rawInputRule, 'layout-model': layoutModelRule } },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
      // an inline `type` import leaves a side-effect import behind, which would bundle the module anyway
      '@typescript-eslint/no-import-type-side-effects': 'error',
      '@typescript-eslint/naming-convention': ['error', ...baseNamingRules({ isTsx: false })],
      'standard/no-history': 'error',
      ...(withTypes ? { 'standard/feature-entry': 'error' } : {}),
    },
  },
  {
    files: ['**/*.tsx'],
    rules: {
      '@typescript-eslint/naming-convention': ['error', ...baseNamingRules({ isTsx: true })],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}', '**/{test,tests,__tests__}/**'],
    rules: {
      'max-lines': ['error', { max: 800, skipBlankLines: false, skipComments: false }],
    },
  },
  // the tests of the contract hold for every format of a build, so they do not know one either
  ...(withTypes ? [{
    files: ['src/features/layout-editor/**/*.{ts,tsx}'],
    ignores: ['src/features/layout-editor/model/**/!(contract.test).ts'],
    rules: { 'standard/layout-model': 'error' },
  }] : []),
  // WASM C-ABI boundary
  {
    files: ['src/worker/coreSession.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        {
          selector: 'typeMethod',
          filter: {
            regex: '^(input_alloc|out_ptr|out_free|take_panic|open_builtin_job|open_job|run_job|close_job|job_sizes|output_lines_preflight|panic_for_test)$',
            match: true,
          },
          format: null,
        },
      ],
    },
  },
  // Worker message protocol types (postMessage, worker-reference JSON, IndexedDB KeptResults)
  {
    files: ['src/worker/types.ts', 'src/worker/resultTypes.ts', 'src/worker/installFacts.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '.*', match: true }, format: null },
      ],
    },
  },
  // Worker-protocol / worker-reference JSON nested type: ClockModelAssumptions.laneTakers
  {
    files: ['src/utils/laneTakers.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(beltId|inserterId)$', match: true }, format: null },
      ],
    },
  },
  // Worker-protocol nested type: WorkerResponse.internal (InternalError)
  {
    files: ['src/utils/internalError.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^dataMismatch$', match: true }, format: null },
      ],
    },
  },
  // Persisted localStorage: build library index + DOM StorageEvent.newValue
  {
    files: [
      'src/utils/buildLibrary.ts',
      'src/utils/buildLibrary.test.ts',
    ],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(createdAt|openedAt|newValue)$', match: true }, format: null },
      ],
    },
  },
  // Persisted localStorage: build view context & timeline inspection
  {
    files: ['src/app/buildViewContext.ts', 'src/utils/timelineInspection.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        {
          selector: 'typeProperty',
          filter: {
            regex: '^(configView|resultDetail|detailsTab|wakeAsTable|diagramDetailed|entityConfigKey|viewMode|sortMode|entityId|showConnections|cycleIndex|replaySpeed|replayCycleOnly|replayFocus|replayTransferScope|replayViewport)$',
            match: true,
          },
          format: null,
        },
      ],
    },
  },
  // Persisted localStorage: research profiles
  {
    files: ['src/utils/researchProfiles.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^lastUsed$', match: true }, format: null },
      ],
    },
  },
  // Persisted IndexedDB: results cache + DOM Window.indexedDB
  {
    files: ['src/features/results/storage/keptResults.ts', 'src/utils/resultsStaleness.ts', 'src/utils/resultsStore.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        {
          selector: 'typeProperty',
          filter: {
            regex: '^(generatedFor|generationAssumptions|runStats|pickRule|skippedSearches|notMade|searchedDeeper|appVersion|savedAt|shownAt|itemsPerSecond|generatedAt|indexedDB)$',
            match: true,
          },
          format: null,
        },
      ],
    },
  },
  // Persisted IndexedDB: KeptResults.pickRule (PickRule)
  {
    files: ['src/features/results/recommendedClock.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^searchedForFewerWakeUps$', match: true }, format: null },
      ],
    },
  },
  // UI-only leading-underscore fields on ConfigFormData (distinguished from persisted Config keys)
  {
    files: [
      'src/utils/configForm/formData.ts',
      'src/utils/configForm/configMapping.ts',
      'src/utils/configForm/edits.test.ts',
      'src/utils/undoSnapshot.ts',
    ],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^_(uuid|prototype_source|chest_settings|ground_inserters|marker|before_front|layout)$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/features/configuration/list/EntityRow.tsx', 'src/features/configuration/list/EntityRow.test.tsx'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules({ isTsx: true }),
        { selector: 'typeProperty', filter: { regex: '^_uuid$', match: true }, format: null },
      ],
    },
  },
  // DOM / Intl / XYFlow / React / happy-dom structural types and test mocks
  {
    files: ['src/utils/undoKeys.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(altKey|ctrlKey|defaultPrevented|isContentEditable|metaKey|shiftKey|tagName)$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/utils/tickScrub.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^pointerId$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/components/LayoutView.tsx'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules({ isTsx: true }),
        { selector: 'typeProperty', filter: { regex: '^pointerId$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/utils/numberText.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^useGrouping$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/utils/buildFlowGraph.ts', 'src/utils/flowRouting.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(sourceHandle|targetHandle)$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/utils/messages.test.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'classProperty', filter: { regex: '^(isConnected|textContent)$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/test/setup.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^IS_REACT_ACT_ENVIRONMENT$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/test/fixtures.tsx', 'src/features/import/ConfigImportExport.test.tsx'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules({ isTsx: true }),
        { selector: 'typeProperty', filter: { regex: '^happyDOM$', match: true }, format: null },
      ],
    },
  },
  {
    // tests and their helpers are never hot-reloaded
    files: ['src/test/**', 'src/**/*.test.{ts,tsx}'],
    rules: { 'react-refresh/only-export-components': 'off' },
  },
  {
    // The index of the icon package loads thousands of icon files, once for every test file that reaches it
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { paths: [{ name: '@mui/icons-material', message: "Import the icon's own file: '@mui/icons-material/<Icon>'." }] }],
    },
  },
  {
    // The engine is bundled once, in the simulation worker: the main thread takes only types from it, and its
    // values from the small 'clock-generator/light' entry. The tests run in Node and can use the engine directly.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/worker/simulation.worker.ts', 'src/**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': importLimits(),
      'no-restricted-syntax': syntaxLimits(),
    },
  },
  {
    // the one file that may load the engine: only the limits of the page's inputs and colours
    files: ['src/worker/simulation.worker.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', rawInputLimits()],
      'no-restricted-syntax': ['error', ...pageSyntaxLimits()],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}'],
    rules: { 'standard/raw-input': 'error' },
  },
  ...Object.entries(raw_input_owners).map(([file, owned]) => ({
    files: [file],
    rules: {
      '@typescript-eslint/no-restricted-imports': importLimits(owned),
      'no-restricted-syntax': syntaxLimits(owned),
    },
  })),
])

export default withTypes
  ? config
  : [{ linterOptions: { reportUnusedDisableDirectives: 'off' } }, ...config.map(lightBlock)]
