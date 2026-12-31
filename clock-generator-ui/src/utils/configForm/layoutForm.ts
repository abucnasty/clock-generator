import { buildFormatOf, exceedsRatePrecision, isPositiveRate, LAYOUT_BUILD_FORMAT, layoutBuildFormatProblem } from 'clock-generator/light';
import type { EditOutcome } from 'clock-generator/light';
import type { Config, LayoutBuild } from 'clock-generator/browser';
import type { LayoutRead } from '@/worker/layoutTypes';
import { REFUSES_DRAFTS } from '@/utils/refusesDrafts';
import { configToFormData } from './configMapping';
import type { ConfigFormData, MachineFormData, OpenLayout } from './formData';

// The form of a build that is saved as its blueprint and what the user added. Such a build is edited here, on the main
// thread, and read in the worker; the rows of the form are what the last read gave.

/** How many edits Undo keeps: each keeps the whole build */
const MOST_STEPS = 100;

/**
 * Whether a value is saved as its blueprint, by its format and its blueprint alone: the worker checks the rest. One that
 * has this format and no blueprint is none of ours, and is refused as every other unknown format. Once drafts are refused,
 * a build of the Layout view is one saved as its records, by its format alone.
 */
export function isLayoutBuild(value: unknown): value is LayoutBuild {
    if (REFUSES_DRAFTS) return buildFormatOf(value).kind === 'open';
    if (layoutBuildFormatProblem(value) !== null) return false;
    const { blueprint } = value as { blueprint?: unknown };
    return typeof blueprint === 'object' && blueprint !== null && !Array.isArray(blueprint);
}

/** A build with nothing on the grid yet */
export function emptyLayoutForm(research: LayoutBuild['research']): ConfigFormData {
    return layoutForm({
        format: LAYOUT_BUILD_FORMAT, blueprint: { item: 'blueprint', entities: [] }, setpoint: { item: null, items_per_second: 1, copies: 1 }, research,
    }, null);
}

/** The build that a saved text holds; null for every other text */
export function layoutBuildOfText(text: string): LayoutBuild | null {
    try {
        const value: unknown = JSON.parse(text);
        return isLayoutBuild(value) ? value : null;
    } catch {
        return null;
    }
}

/** What the build says itself, which the page shows without waiting for a read */
function ownValues({ setpoint, advanced }: LayoutBuild): Pick<ConfigFormData, 'setpoint' | 'overrides'> {
    const { item, items_per_second, copies, copy_offset, counts } = setpoint;
    return {
        setpoint: { item, items_per_second, copies, ...(copy_offset && { copy_offset }), ...(counts !== undefined && { counts }) },
        overrides: advanced,
    };
}

/** Whether a build can hold this setpoint. One that it cannot, such as a rate that is half typed, stays in the form alone */
export function layoutTakesSetpoint({ items_per_second, copies }: Pick<ConfigFormData['setpoint'], 'items_per_second' | 'copies'>): boolean {
    return isPositiveRate(items_per_second) && Number.isSafeInteger(copies) && copies >= 1 && !exceedsRatePrecision(items_per_second, copies);
}

/** The lists and the values that a read gave; empty where the build has no rows */
function rowsOf(build: LayoutBuild, read: LayoutRead | null): ConfigFormData {
    if (read?.kind !== 'read') return { ...ownValues(build), machines: [], inserters: [], belts: [], chests: [] };
    const { machines, drills, inserters, belts, chests, fluid_topology, research, ground_inserters } = read.build;
    // without a configuration (a question is open, or the setpoint has no item) the rows are shown as the import has them
    const config = read.config ?? { ...ownValues(build), machines, drills: { configs: drills }, inserters, belts, chests, fluid_topology, research } as Config;
    return { ...configToFormData(config, 'blueprint'), ...(ground_inserters?.length && { _ground_inserters: ground_inserters }) };
}

/** A build that was just opened, with no steps to take back. `read` is null when its rows are still to be read. */
export function layoutForm(build: LayoutBuild, read: LayoutRead | null): ConfigFormData {
    return withLayoutRead({ ...rowsOf(build, null), _layout: { build, read: null, past: [], future: [] } }, build, read);
}

/** Each row keeps the identity of the row with its number before, so a read does not close or move what is open on it */
function withRowIdentity<Row extends Pick<MachineFormData, 'id' | '_uuid'>>(rows: Row[], before: readonly Row[]): Row[] {
    const known = new Map(before.map(row => [row.id, row._uuid]));
    return rows.map(row => ({ ...row, _uuid: known.get(row.id) ?? row._uuid }));
}

/**
 * The form with a read of `build`, and the same form when the read is not of the build as it is now: a late one, whose
 * rows and numbers are of an earlier state. The read's numbers go into the build, which is no step of the user's.
 */
export function withLayoutRead(form: ConfigFormData, build: LayoutBuild, read: LayoutRead | null): ConfigFormData {
    const layout = form._layout;
    if (read === null || layout?.build !== build || (layout.read !== null && layout.read.kind !== 'failed')) return form;
    // the rows of the last read stay on the page, out of date
    if (read.kind === 'failed') return { ...form, _layout: { ...layout, read } };
    const numbered = read.kind === 'read' && JSON.stringify(read.numbers) !== JSON.stringify(build.numbers) ? { ...build, numbers: read.numbers } : build;
    const rows = rowsOf(build, read);
    return {
        ...rows,
        // what is typed and is no setpoint yet waits for the user, not for a read
        ...(!layoutTakesSetpoint(form.setpoint) && { setpoint: setpointAt(form, build) }),
        machines: withRowIdentity(rows.machines, form.machines),
        inserters: withRowIdentity(rows.inserters, form.inserters),
        belts: withRowIdentity(rows.belts, form.belts),
        chests: withRowIdentity(rows.chests, form.chests),
        ...(rows.drills && { drills: { configs: withRowIdentity(rows.drills.configs, form.drills?.configs ?? []) } }),
        _layout: { ...layout, build: numbered, read },
    };
}

/**
 * The setpoint that the form shows with `build`. A rate and Copies that are typed and make no setpoint yet stay as typed,
 * with their problem, until they are corrected or the step to `build` changes them itself. All else is the build's.
 */
function setpointAt(form: ConfigFormData, build: LayoutBuild): ConfigFormData['setpoint'] {
    const { setpoint } = ownValues(build);
    const before = form._layout?.build.setpoint;
    if (before === undefined || layoutTakesSetpoint(form.setpoint)) return setpoint;
    const { items_per_second, copies } = form.setpoint;
    return {
        ...setpoint,
        ...(JSON.stringify(before.items_per_second) === JSON.stringify(setpoint.items_per_second) && { items_per_second }),
        ...(before.copies === setpoint.copies && { copies }),
    };
}

/** The form at another state of its build. The rows wait for the read of it; what the build says itself does not. */
const atBuild = (form: ConfigFormData, layout: Omit<OpenLayout, 'read'>): ConfigFormData =>
    ({ ...form, ...ownValues(layout.build), setpoint: setpointAt(form, layout.build), _layout: { ...layout, read: null } });

/**
 * One edit, which is one step; the same form for a form without such a build, and for an edit that changes nothing. Edits
 * one after another with the same `joins` are one step: Undo goes back to before the first of them.
 */
export function editLayout(form: ConfigFormData, build: LayoutBuild, joins?: string): ConfigFormData {
    const layout = form._layout;
    if (layout === undefined || layout.build === build) return form;
    const past = joins !== undefined && joins === layout.joins ? layout.past : [...layout.past, layout.build].slice(-MOST_STEPS);
    return atBuild(form, { build, past, future: [], ...(joins !== undefined && { joins }) });
}

/** An edit of a build, with the game data that it needs already given */
export type LayoutChange = (build: LayoutBuild) => EditOutcome;

/** The outcome of an edit that puts nothing on the grid */
export const editedTo = (build: LayoutBuild): EditOutcome => ({ kind: 'edited', build, placed: [], belt_notices: [] });

/** The setpoint of the build. A rate or Copies that it cannot hold stay in the form alone, and the rest still goes into it. `make` makes the edit; null when it is refused */
export function editLayoutSetpoint(form: ConfigFormData, setpoint: ConfigFormData['setpoint'], make: (form: ConfigFormData, change: LayoutChange) => ConfigFormData | null): ConfigFormData {
    if (form._layout === undefined) return { ...form, setpoint };
    // a layout of its own tells this from an edit of a row, which counts for nothing in such a form
    const only_in_form = { ...form, setpoint, _layout: { ...form._layout } };
    const { item, copy_offset, counts } = setpoint;
    const { items_per_second, copies } = layoutTakesSetpoint(setpoint) ? setpoint : form._layout.build.setpoint;
    const next = { item, items_per_second, copies, ...(copy_offset && { copy_offset }), ...(counts !== undefined && { counts }) };
    // only what the build cannot hold was typed, or it is back at what the build has
    const { build } = form._layout;
    if (JSON.stringify(next) === JSON.stringify(ownValues(build).setpoint)) return only_in_form;
    const made = make({ ...form, setpoint }, open => editedTo({ ...open, setpoint: next }));
    // an edit that was not made leaves no setpoint on the page that the build does not have
    return made === null || made._layout?.build === build ? form : made;
}

export function undoLayout(form: ConfigFormData): ConfigFormData {
    const layout = form._layout;
    const build = layout?.past.at(-1);
    return layout === undefined || build === undefined ? form
        : atBuild(form, { build, past: layout.past.slice(0, -1), future: [...layout.future, layout.build] });
}

export function redoLayout(form: ConfigFormData): ConfigFormData {
    const layout = form._layout;
    const build = layout?.future.at(-1);
    return layout === undefined || build === undefined ? form
        : atBuild(form, { build, past: [...layout.past, layout.build], future: layout.future.slice(0, -1) });
}

/** After a read that failed: the build waits for its rows again */
export function readLayoutAgain(form: ConfigFormData): ConfigFormData {
    return form._layout?.read?.kind === 'failed' ? { ...form, _layout: { ...form._layout, read: null } } : form;
}

/**
 * What keeps the form's rows from being generated from: `reading` until the read of the last edit is in, `failed` when
 * there was no answer, `incomplete` when the build as it is gives no configuration. Null for a build saved as its rows.
 */
export type RowsWait = 'reading' | 'failed' | 'incomplete';
export function rowsWaitOf({ _layout: layout, setpoint }: ConfigFormData): RowsWait | null {
    if (layout === undefined) return null;
    if (!layoutTakesSetpoint(setpoint)) return 'incomplete';
    if (layout.read === null) return 'reading';
    if (layout.read.kind === 'failed') return 'failed';
    return layout.read.kind === 'read' && layout.read.config !== null ? null : 'incomplete';
}

/** In place of the key of the rows while they are not those of the build: no clocks and no check have it */
export const NO_ROWS_KEY = 'no-rows';
