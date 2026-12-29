import path from 'node:path';
import { parseArgs } from 'node:util';
import { isMap, parseDocument } from 'yaml';

export interface Step {
    id?: string;
    name?: string;
    uses?: string;
    'working-directory'?: string;
    if?: string;
    'continue-on-error'?: boolean | string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, string | boolean>;
}

export interface Job {
    name?: string;
    needs?: string | string[];
    if?: string;
    'continue-on-error'?: boolean | string;
    environment?: string | { name: string };
    env?: Record<string, string>;
    outputs?: Record<string, string>;
    defaults?: { run?: { 'working-directory'?: string } };
    strategy?: { matrix?: Record<string, unknown[]> };
    steps?: Step[];
}

/** An expression of GitHub. A quoted text in it may hold the braces that would end it */
const expression = /\$\{\{\s*((?:'[^']*'|[^'])*?)\s*\}\}/g;

/**
 * Reads a workflow, with what GitHub treats alike in one form: an expression in a value has one space inside its braces, and the `run` text of a
 * step has no whitespace around it, such as the final line break of a block. Everything else stays as it is written. `source` gives the
 * text of the file, because its callers look for a name in comments and commands alike.
 */
export function readWorkflow(text: string) {
    const doc = parseDocument(text);
    if (doc.errors.length) throw doc.errors[0];
    const data: {
        name: string;
        on: { push: unknown };
        env: Record<string, string>;
        concurrency: { group: string; 'cancel-in-progress': boolean };
        jobs: Record<string, Job>;
    } = doc.toJS({ reviver: (_, value) => typeof value === 'string' ? value.replace(expression, '${{ $1 }}') : value });
    for (const step of Object.values(data.jobs).flatMap(job => job.steps ?? [])) {
        if (step.run !== undefined) step.run = step.run.trim();
    }

    const steps = (job: string) => data.jobs[job].steps ?? [];
    const step = (job: string, name: string) => {
        const matches = steps(job).filter(item => item.name === name);
        if (matches.length !== 1) throw new Error(`Expected one step ${job} / ${name}, found ${matches.length}`);
        return matches[0];
    };

    // Keep comments and shell commands in the exclusion checks. Remove only this occurrence.
    const source = (job: string, name?: string) => {
        const path: (string | number)[] = ['jobs', job];
        if (name) path.push('steps', steps(job).indexOf(step(job, name)));
        const node = doc.getIn(path);
        if (!isMap(node) || !node.range) throw new Error(`Missing mapping at ${path.join('.')}`);
        const [start, end] = node.range;
        return { body: text.slice(start, end), outside: text.slice(0, start) + text.slice(end) };
    };
    return { ...data, steps, step, source };
}

/** The folder, from the root of the repository, in which GitHub runs the command of a step */
export const folderOf = (job: Job, step: Step) => path.posix.join(step['working-directory'] ?? job.defaults?.run?.['working-directory'] ?? '.');

/**
 * Whether shell text may assign TESTS_REQUIRED. This does not parse the shell: it takes out what surely assigns nothing, and refuses the text
 * when the name is left. So `NAME=value`, `export`, `env`, `unset`, `printf`, a line of a heredoc and any form it does not know are refused.
 * It takes out
 * - comments. It looks for them line by line, so a quote has to end on its line, and may hold one level of `$( )`;
 * - the variable where it is read: `$NAME`, `${NAME}`, `${NAME:-default}` and `${{ env.NAME }}`, but not `${NAME:=default}`, which assigns;
 * - an `echo` of a sentence: without an option or a `$( )`, not to GITHUB_ENV, and with a pipe to `tee` only. One with `NAME=` or `NAME<<` stays,
 *   because the braces or the pipe around it can still write it to GITHUB_ENV.
 */
export function assignsTestsRequired(text: string): boolean {
    const before_comment = /^(?:'[^']*'|"(?:\\.|\$\([^()]*\)|\$(?!\()|[^"\\$`])*"|\\.|(?<=\S)#|[^'"\\#])*(?=(?<!\S)#)/;
    const echo = /(?<=^|[;&|(){!]|\b(?:then|else|do))[ \t]*echo (?!-)(?:'[^']*'|"(?:\\.|\$(?!\()|[^"\\$`])*"|[^'"\n;&|<>()\\$`]|\$(?!\())+(?!.*GITHUB_ENV)(?!.*(?<!\|)\|(?!\||\s*tee\b))/gm;
    const left = text.split(/\r?\n/).map(line => before_comment.exec(line)?.[0] ?? line).join('\n')
        // a comment does not go on after a backslash, so the lines are joined after the comments are gone
        .replace(/\\\n/g, ' ')
        .replace(/\$\{\{\s*env\.TESTS_REQUIRED\s*\}\}|\$TESTS_REQUIRED\b|\$\{TESTS_REQUIRED\b(?!:?=)/g, '')
        .replace(echo, command => /TESTS_REQUIRED(?:\+?=|<<)/.test(command) ? command : '');
    // `printf` takes a line break as `\n`, whose letter is no part of the name after it
    return /(?:\b|\\[nrt])TESTS_REQUIRED\b/.test(left);
}

/**
 * Whether a part of a workflow or an action, as parsed, sets TESTS_REQUIRED: by a key of an `env` map at any level, also that of a container,
 * or in shell text, which is what `run` and `shell` hold. The comments of YAML are gone by then, and the name of a step is neither.
 */
export function setsTestsRequired(node: unknown): boolean {
    if (typeof node !== 'object' || node === null) return false;
    return Object.entries(node).some(([key, value]: [string, unknown]) => {
        if (typeof value === 'string') return (key === 'run' || key === 'shell') && assignsTestsRequired(value);
        return key === 'env' && Object.keys(value ?? {}).includes('TESTS_REQUIRED') || setsTestsRequired(value);
    });
}

/**
 * The options of a step that runs Vitest, by itself or through the npm script that `start` names, an expression of GitHub as `<expression>`.
 * Throws on anything else in the command: a file filter, a second command and an option such as `--passWithNoTests` could each leave out
 * tests or hide their failure.
 */
export function vitestOptions(command: string, start = 'npx --no-install vitest run') {
    // the shell needs no space around these, so they could hide in a word. A line break ends the command, and `<` could pass for an expression
    if (/[|;&<>\n]/.test(command.trim())) throw new Error(`Expected one command, found ${command}`);
    const words = command.trim().replace(expression, '<$1>').split(/[ \t]+/);
    const first = start.split(' ');
    const args = words.slice(first.length);
    if (!args.length || first.some((word, index) => word !== words[index])) throw new Error(`Expected ${start} with options, found ${command}`);
    const { values } = parseArgs({
        args,
        options: {
            project: { type: 'string', multiple: true },
            shard: { type: 'string' },
            reporter: { type: 'string', multiple: true },
            'outputFile.json': { type: 'string' },
            'outputFile.junit': { type: 'string' },
        },
    });
    return { ...values };
}
