import js from '@eslint/js'
import globals from 'globals'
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

// Exported const values that share a name with an exported type or interface
const TYPE_COMPANION_CONSTS = [
  'ArithmeticCombinatorEntity',
  'AutomatedInsertionLimit',
  'Belt',
  'BeltSpeed',
  'BeltStackSize',
  'BeltStrategy',
  'BeltType',
  'BonusProductivityRate',
  'BurnerEnergySource',
  'Chest',
  'ChestType',
  'CircuitNetworkSelection',
  'ComparatorString',
  'CompareType',
  'ComparisonOperator',
  'ConstantCombinatorEntity',
  'ConsumptionRate',
  'CraftingRate',
  'CraftingStatus',
  'DeciderCombinatorCondition',
  'DeciderCombinatorEntity',
  'DeciderCombinatorOutput',
  'Direction',
  'DrillStatus',
  'DrillStatusCode',
  'EnableControlMode',
  'Entity',
  'EntityReference',
  'EntityType',
  'FactorioDrillState',
  'FactorioInserterState',
  'FactorioMachineState',
  'FuelConsumption',
  'FuelSlot',
  'InserterAnimation',
  'InserterAnimationMetadata',
  'InserterMetadata',
  'InserterPhase',
  'InserterStackSize',
  'InserterStatus',
  'InserterType',
  'InsertionDuration',
  'MachineStatus',
  'MachineType',
  'MiningDrill',
  'MiningDrillType',
  'OutputBlock',
  'OutputCyclePlan',
  'OverloadMultiplier',
  'Position',
  'ProductionRate',
  'QualityIdType',
  'RecipeMetadata',
  'RuleOperator',
  'SignalId',
  'SignalIdType',
  'SimulationMode',
  'SlotContainerType',
  'StatusCategory',
  'SwingDistribution',
  'TargetProductionRate',
  'TargetType',
  'ValueReferenceType',
]

const pascalConstRegex = `^(?:.+Schema|${TYPE_COMPANION_CONSTS.join('|')})$`

function baseNamingRules() {
  return [
    // Functions and methods
    { selector: 'function', format: ['camelCase'] },
    { selector: ['classMethod', 'typeMethod'], format: ['camelCase'] },
    { selector: ['variable', 'parameter'], types: ['function'], format: ['camelCase'], leadingUnderscore: 'allow' },
    { selector: ['parameterProperty', 'classProperty', 'typeProperty'], types: ['function'], format: ['camelCase'] },
    // Types
    { selector: ['class', 'interface', 'typeAlias', 'typeParameter'], format: ['PascalCase'] },
    // Variables, parameters, properties, accessors, enums
    { selector: ['variable', 'parameter'], format: ['snake_case'], leadingUnderscore: 'allow' },
    { selector: 'variable', modifiers: ['const'], format: ['snake_case', 'UPPER_CASE'], leadingUnderscore: 'allow' },
    {
      selector: 'variable',
      modifiers: ['const'],
      filter: { regex: pascalConstRegex, match: true },
      format: ['PascalCase'],
    },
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
}

// Two runs of one set of rules. `npm run lint` leaves the types out, which keeps ESLint small; `npm run lint:types`
// loads them, and GitHub's check runs that one. Only naming-convention reads types, through its options with `types`.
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

const config = defineConfig([
  // .scratch: files that a local blast generates; Git ignores them too
  globalIgnores(['dist', 'dist-page', '**/.scratch']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
      parserOptions: {
        // the types come from the nearest tsconfig.json. A second one below this folder makes ESLint load the engine twice
        ...(withTypes ? { projectService: true } : {}),
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // the ports and observers implement interfaces whose methods take what they may not need
      '@typescript-eslint/no-unused-vars': ['error', { args: 'none', ignoreRestSiblings: true }],
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/data/generated/**'],
    plugins: {
      standard: { rules: { 'no-history': noHistoryRule } },
    },
    rules: {
      '@typescript-eslint/naming-convention': ['error', ...baseNamingRules()],
      'standard/no-history': 'error',
    },
  },
  {
    files: ['{src,ci,scripts}/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}', '**/{test,tests,__tests__}/**', 'src/data/generated/**'],
    rules: {
      'max-lines': ['error', { max: 800, skipBlankLines: false, skipComments: false }],
    },
  },
  // Native-addon (N-API) boundary (napi-derive exports camelCase `memberMs`)
  {
    files: ['src/node/native.ts', 'src/crafting/plan/run-backend.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^memberMs$', match: true }, format: null },
      ],
    },
  },
  // UI worker view fields read by engine helper
  {
    files: ['src/crafting/generate/tighten-selected-task.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(tightenInput|blueprintString)$', match: true }, format: null },
      ],
    },
  },
  // Worker-message fields crossing postMessage (ImportInputs, RepeatedUnitConversionPlan, RetainedConversionEntity)
  {
    files: ['src/import/outcome.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(inserterFilters|sectionProduct|omitRouteGeometry)$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['src/config/repeated-unit-conversion.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(sourceConfigKey|previousCopies|sourceIndex|sourceId|resultId)$', match: true }, format: null },
      ],
    },
  },
  // Persisted *-clock-controls.json, retained generated-clock.json, and Lua probe options/reports
  {
    files: [
      'tests/game/builds/clock-controls.ts',
      'tests/game/builds/pickup-clock-capture.ts',
      'tests/game/builds/blocked-output-clock-fixtures.ts',
      'tests/game/builds/missing-recordings-clock-row2.ts',
      'tests/game/builds/missing-recordings-clock-row3.ts',
    ],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(generationVerdict|generationSeconds|clockSha256|stackSize)$', match: true }, format: null },
      ],
    },
  },
  {
    files: [
      'tests/game/builds/lpd-short-period-clock.game.test.ts',
      'tests/game/builds/lpd-short-period-judgement.ts',
    ],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(bufferSlots|firstTick|terminalHand)$', match: true }, format: null },
      ],
    },
  },
  {
    files: ['tests/game/mechanics/belt-pickup/splitter-entry-window.game.test.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        ...baseNamingRules(),
        { selector: 'typeProperty', filter: { regex: '^(fromUpstream|inputLast|otherFull)$', match: true }, format: null },
      ],
    },
  },
  {
    // the build is CommonJS: a local named exports, module or require hides the module's own, and tsc's output then
    // reads the local where the source reads one of the module's exports
    files: ['src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: ':matches(VariableDeclarator > Identifier.id, FunctionDeclaration > Identifier.id, ClassDeclaration > Identifier.id, :function > Identifier.params)[name=/^(exports|module|require)$/]',
        message: 'The build is CommonJS: do not name a local exports, module or require.',
      }],
    },
  },
  {
    files: ['src/crafting/plan/core-*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
])

export default withTypes
  ? config
  : [{ linterOptions: { reportUnusedDisableDirectives: 'off' } }, ...config.map(lightBlock)]
