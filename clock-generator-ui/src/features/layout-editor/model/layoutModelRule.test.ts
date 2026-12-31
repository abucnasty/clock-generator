import path from 'node:path';
import { ESLint, type Linter } from 'eslint';
import { expect, it, vi } from 'vitest';

const UI = path.resolve(import.meta.dirname, '../../../..');

it('lets no other file of the Layout view look into a build or a read, or change one by the names that it has there', async () => {
    // the rule needs the types, which only this script loads
    vi.stubEnv('npm_lifecycle_event', 'lint:types');
    const eslint = new ESLint({ cwd: UI, overrideConfig: { linterOptions: { reportUnusedDisableDirectives: 'off' } } });
    const rule = async (file: string, code: string) => {
        const text = `import type { LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';\nimport type { LayoutRead } from '@/worker/layoutTypes';\n${code}\n`;
        const [{ messages }] = await eslint.lintText(text, { filePath: path.join(UI, 'src/features/layout-editor', file) });
        expect(messages.filter(({ fatal }) => fatal)).toEqual([]);
        return messages.filter(({ ruleId }: Linter.LintMessage) => ruleId === 'standard/layout-model').map(({ line }) => line - 2);
    };
    const looks = [
        'export const a = (kept: LayoutBuild) => kept.additions;',
        'export const b = ({ blueprint }: LayoutBuild) => blueprint;',
        'export const c = (kept: LayoutBuild | null) => kept?.numbers;',
        'export const d = (last: LayoutBuildRead) => last.questions;',
        "export type E = LayoutBuild['setpoint'];",
        "import { setModules } from 'clock-generator/light'; export const g = setModules;",
        'export const i = (kept: LayoutBuild): LayoutBuild => ({ ...kept, additions: undefined });',
        "export const j = (kept: Pick<LayoutBuild, 'blueprint'>) => kept.blueprint;",
        "export const k = ({ questions }: Pick<LayoutBuildRead, 'questions'>) => questions;",
        "export const l = (kept: Omit<LayoutBuild, 'format'>) => kept['additions'];",
        // handing one on and telling whether there was a read are no looks into it
        "export const h = (kept: LayoutBuild, last: LayoutRead) => last.kind === 'read' ? { kept } : null;",
    ].join('\n');
    expect(await rule('EntityIcon.tsx', looks)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await rule('model/contract.test.ts', looks)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await rule('model/entities.ts', looks)).toEqual([]);
}, 60_000);
