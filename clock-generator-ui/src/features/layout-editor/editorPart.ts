import { createContext, useContext, type ComponentType } from 'react';
import type { EditData, EditOutcome, LayoutEdit } from 'clock-generator/light';
import type { LayoutBuild } from 'clock-generator/browser';
import type { BuildView } from '@/components/BuildPanel';
import type { PictureLook } from '@/utils/layoutLook';
import type { RouteCamera } from '@/utils/layoutRouteCamera';
import type { RouteScene, SceneBox } from '@/utils/layoutRouteScene';
import type { PictureHandle, PictureLayer, PictureTool } from '@/utils/layoutTools';
import type { EditorEntity, SettingsKind } from './model/entities';
import type { BuildState } from './model/buildState';
import type { BuildFacts } from './model/facts';
import type { BeltTargetRatesStatus } from './pictureLayers/useBeltTargetRates';
import type { SetpointLimitsView } from './pictureLayers/useMachineRates';
import type { QuestionEntry } from './questions/questionState';

/**
 * How the Layout view is extended without a change to it. A part fills the fields that it needs, in its own file in
 * `slots/`, and `parts.ts` lists the parts. The frame asks every part for everything here, so an empty one changes nothing.
 */
export interface EditorPart {
    /** Tabs in the settings of a kind of entity. One with the key of an earlier tab of that kind takes its place. */
    tabs?: readonly SettingsTab[];
    /** Tabs in the settings when many entities of one kind are selected at once. */
    multi_tabs?: readonly MultiSettingsTab[];
    /** What List shows beside the picture, in place of the register */
    tables?: readonly EditorTable[];
    /** Filters above the register, each with rows of its own. One with the key of an earlier filter takes its place. */
    register_filters?: readonly RegisterFilter[];
    /** Shown at the end of each row of the register and in the head of the settings, as a warning or a rate is */
    marks?: readonly EditorMark[];
    tools?: readonly EditorTool[];
    layers?: readonly EditorLayer[];
    /** Controls in the bar above the picture, after Layers */
    bar_controls?: readonly EditorPiece[];
    /** Laid over the picture. The pointer goes through to the picture, but for elements that set `pointer-events: auto` */
    overlays?: readonly EditorPiece[];
    /** Shown at the top of the register in Layout and Diagram, and above the tabs in List */
    register_top?: readonly EditorPiece[];
    /** What stands above the register in Layout and Diagram, such as open questions, problems and notes */
    notices?: readonly EditorPiece[];
    /** Buttons at the lower edge of the picture */
    picture_buttons?: readonly EditorPiece[];
    keys?: readonly EditorKey[];
    /** Every edit goes through this before it is made: the edit itself, or another in its place */
    editStep?: (edit: LayoutEdit, editor: Editor) => LayoutEdit;
}

/** A piece of the page that reads the editor by `useEditor` */
interface EditorPiece { key: string; content: ComponentType }

export interface SettingsTab {
    kind: SettingsKind;
    key: string;
    label: string;
    /** From left to right; the frame's General has 0 */
    order: number;
    content: ComponentType<{ entity: EditorEntity }>;
}

export interface MultiSettingsTab {
    kind: SettingsKind;
    key: string;
    label: string;
    /** From left to right; General has 0 */
    order: number;
    content: ComponentType<{ entities: readonly EditorEntity[] }>;
}

export interface EditorTable {
    key: string;
    label: string;
    /** From left to right; 0 when left out */
    order?: number;
    /** The kinds of entity that it lists, whose number its label has: selecting one of them opens it */
    kinds?: readonly SettingsKind[];
    /** Shown after the label where `kinds` is left out, such as an open count */
    badge?: ComponentType;
    content: ComponentType;
}

export interface RegisterFilter {
    key: string;
    label: string;
    /** From left to right; the frame's All has 0 */
    order: number;
    /** The number behind the label; none where it is left out */
    count?: (editor: BuildEditor) => number;
    content: ComponentType;
}

export interface EditorMark { key: string; content: ComponentType<{ entity: EditorEntity }> }

/** A tool in use, with what the bar's Turn does to it while it has something to turn */
export interface HeldTool { tool: PictureTool; turn?: (quarters?: 1 | -1) => void }

export interface EditorTool {
    key: string;
    label: string;
    /** The prototype whose icon it has */
    icon?: string;
    /** An entry of Add entity. Without it the tool is a button of its own in the bar. */
    adds?: boolean;
    /** The group of Add entity that it is an entry of, with the prototype whose icon the group has. Entries with the same label are one group. */
    group?: { label: string; icon: string };
    /** How it is used, under the picture while it is in hand */
    hint?: string;
    /** Not offered on an empty grid */
    needs_entities?: boolean;
    /** Called once each time the tool is taken. `editor` gives the editor as it is at that moment, also later on. */
    start: (editor: () => Editor) => HeldTool;
}

export interface EditorLayer {
    key: string;
    /** Its entry in the Layers menu; one without a label is always shown */
    label?: string;
    hidden_at_first?: boolean;
    /** What it draws for the editor as it is now, null for nothing. Runs again only when `editor` changed. */
    layerOf: (editor: Editor) => PictureLayer | null;
}

export interface EditorKey {
    /** As `KeyboardEvent.key` has it, in lower case */
    key: string;
    ctrl?: boolean;
    shift?: boolean;
    /** False where it did nothing, so that the browser and the page still get the key */
    run: (editor: Editor) => boolean | void;
}

/** Whether rates are what the machines can make, or what they have to make at the setpoint */
export type RateView = 'max' | 'target';

/** The editor as a part sees it. All of it is of one render. */
export interface Editor {
    /** Whether the picture is the page's own or stands beside the List */
    view: BuildView;
    /** Whether the viewport is below the `md` breakpoint (single rule from `narrow.ts`). */
    narrow: boolean;
    /**
     * The open build, only to hand to an edit or to tell it from another one. What is in it is read through `entities` and
     * `facts` and changed by the edits of `model/`: docs/maintainer/layout-view-model.md.
     */
    build: LayoutBuild;
    /** What the last read says beside the rows; it can be of the build before the last edit */
    facts: BuildFacts;
    /** Single source of truth for blocking problems and open blocking questions of this build */
    build_state: BuildState;
    /** Active open questions (already excluding pending answers while reading and stale questions on read refusal) */
    open_questions: readonly QuestionEntry[];
    /** In the order of the build */
    entities: readonly EditorEntity[];
    entityOf: (entity_number: number) => EditorEntity | null;
    scene: RouteScene;

    /** The selected entities, by entity number */
    selection: ReadonlySet<number>;
    select: (entity_numbers: Iterable<number>) => void;
    /** The entity whose settings are open: the selected one, or the first piece where all that is selected is one belt */
    selected: EditorEntity | null;
    /** The lane that is followed from the piece of `selected`, where that is a belt; null for the whole belt. It ends with the selection */
    followed_lane: 1 | 2 | null;
    /** Follows a lane of the selected belt, from this piece of it */
    followLane: (entity_number: number, lane: 1 | 2 | null) => void;
    /** What the pointer or the focus is on outside the picture, as on a row of the register, by entity number */
    pointed: ReadonlySet<number>;
    point: (entity_numbers: Iterable<number>) => void;

    /** Makes one edit, which is one step of Undo. A refusal is told to the user. Edits in a row with the same `joins` are one step. */
    edit: (edit: LayoutEdit, joins?: string) => EditOutcome | null;
    /** What the edit would give, without making it or telling the user; null until the game data is there */
    tryEdit: (edit: LayoutEdit) => EditOutcome | null;
    /** What the edits need of the game data; null until it is there */
    edit_data: EditData | null;
    undo: () => void;
    redo: () => void;
    can_undo: boolean;
    can_redo: boolean;

    /** The key of the tool in use; null for Select */
    tool: string | null;
    takeTool: (key: string | null) => void;
    /** Turns what is in hand, else the selection, by a quarter (clockwise by default) */
    turn: (quarters?: 1 | -1) => void;
    remove: () => void;

    rate_view: RateView;
    setRateView: (view: RateView) => void;
    /** Items per second of each machine as `rate_view` has them, by entity number; none for a machine whose rate is not known */
    rates: ReadonlyMap<number, NonNullable<SceneBox['rate']>>;
    /** Engine reason when `rate_view` is `'target'` and rates at the setpoint cannot be calculated; null otherwise */
    rates_error: string | null;
    /** Explicit lifecycle of the belt lane target-rate query ('idle' | 'calculating' | 'settled' | 'error') */
    belt_rates_status: BeltTargetRatesStatus;
    /** Engine reason when `"Lane rates at target"` is on and belt rates cannot be calculated; null otherwise */
    belt_rates_error: string | null;
    /** Machines and drills that limit the setpoint, with pool peers and build-wide limits */
    setpoint_limits: SetpointLimitsView;
    /** The keys of the layers that are on */
    layers_on: ReadonlySet<string>;
    toggleLayer: (key: string) => void;
    /** Every layer as it is at first, with `look` */
    resetLayers: () => void;

    /** What the picture shows of the entities; a new object for each change */
    look: PictureLook;
    setLook: (look: PictureLook) => void;
    /** The place and the zoom of the picture; null while it fits the build */
    camera: RouteCamera | null;
    setCamera: (camera: RouteCamera | null) => void;
    /** The camera that the picture is drawn with, also while it fits the build; null until it is on the page */
    shown_camera: RouteCamera | null;
    /** Shows the whole build as it is now, and stops following */
    showWhole: () => void;
    /** Zooms to the selection */
    focusSelection: () => void;
    /** Whether each new selection is zoomed to */
    following: boolean;
    setFollowing: (on: boolean) => void;
    /** The size of the picture in pixels */
    picture_size: { width: number; height: number };
    picture: () => PictureHandle | null;

    /** The key of the open tab of a kind of entity; it stays open when another one of the kind is selected */
    tabOf: (kind: SettingsKind) => string | null;
    openTab: (kind: SettingsKind, key: string) => void;
}

/** The editor but for where the picture stands */
export type BuildEditor = Omit<Editor, 'camera' | 'shown_camera'>;

/** The two are apart so that a drag of the picture does not draw the whole register again */
export const EditorContext = createContext<Editor | null>(null);
export const BuildEditorContext = createContext<{ editor: BuildEditor; parts: readonly EditorPart[] } | null>(null);

function given<Value>(value: Value | null): Value {
    if (value === null) throw new Error('Use this inside the Layout view.');
    return value;
}
export const useEditor = (): Editor => given(useContext(EditorContext));
/** For what is shown for each entity: it is not drawn again while the picture moves */
export const useBuildEditor = (): BuildEditor => given(useContext(BuildEditorContext)).editor;
export const useEditorParts = (): readonly EditorPart[] => given(useContext(BuildEditorContext)).parts;

/** The entries of all parts in their order. A later one with the same key takes the place of the earlier one. */
export function entriesOf<Entry extends { key: string }>(parts: readonly EditorPart[], of: (part: EditorPart) => readonly Entry[] | undefined, keyOf: (entry: Entry) => string = entry => entry.key): Entry[] {
    return [...new Map(parts.flatMap(part => of(part) ?? []).map(entry => [keyOf(entry), entry])).values()];
}
