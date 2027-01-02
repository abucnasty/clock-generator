import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import { sameItem, type ItemRef } from 'clock-generator/light';
import { ItemIcon } from '@/controls/FactorioIcon';
import { GameName } from '@/controls/GameName';
import { OptionWithNote, SelectField } from '@/controls/SelectField';
import { useGameNames } from '@/hooks/useGameNames';
import { ELEMENT_IDS } from '@/utils/firstProblem';
import { countOf } from '@/utils/undoSnapshot';
import { askEngine } from '@/worker/engineClient';
import { asUserSectionEdit } from '../drawing/newsOfEdits';
import { useBuildEditor } from '../editorPart';
import { LookOnly } from '../LookOnly';
import {
    addToSectionEdit,
    chooseProductEdit,
    chooseSectionEdit,
    clearProductChoiceEdit,
    productProbeBuild,
    productProbeResultOf,
} from '../model/facts';
import {
    cancelledProductCheckText,
    clockedItemNote,
    productProblemText,
    productRefusalText,
    productUnavailableNote,
    type ProductRefusal,
} from '../model/productText';
import {
    connectedOutsideOf,
    machineCountOf,
    productKeyOf,
    sectionOptionLabel,
    sectionScopeOf,
    totalMachinesOf,
} from './sectionState';

type Choice = 'whole' | 'partial' | number;

const SECTION_BOX_SX = {
    px: 1.5,
    py: 1,
    bgcolor: 'var(--studio-ruler)',
    borderBottom: '1px solid var(--studio-frame)',
    minWidth: 0,
} as const;

const SELECT_SX = {
    minWidth: 0,
    '& .MuiSelect-select': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
} as const;

function ProductLabel({ item, machines }: { item: ItemRef; machines?: number }) {
    return <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minWidth: 0, maxWidth: '100%' }}>
        <ItemIcon item={item} size={18} alt="" />
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
            <GameName id={item} with_quality_pip />
            {machines !== undefined && ` (${countOf(machines, 'machine', 'machines')})`}
        </Box>
    </Box>;
}

interface ProbeState {
    epoch: number;
    checking: ItemRef | null;
    refusals: ReadonlyMap<string, ProductRefusal>;
    last_refusal: ProductRefusal | null;
    cancelled: ItemRef | null;
}

const EMPTY_REFUSALS: ReadonlyMap<string, ProductRefusal> = new Map();

/** Compact "Section to clock" and "Choose what to clock" selectors shown at the top of the register and above List tabs */
export function SectionChooser() {
    const editor = useBuildEditor();
    const { build, facts, build_state, entityOf, view } = editor;
    const { itemLabel, recipeLabel } = useGameNames();

    const scope = useMemo(() => sectionScopeOf(facts), [facts]);
    const connected = useMemo(() => connectedOutsideOf(facts), [facts]);

    // Every build transition gets a new monotonic epoch (even when Undo restores an identical build object reference).
    const [build_epoch, setBuildEpoch] = useState<{ build: object; epoch: number }>(() => ({ build, epoch: 0 }));
    const current_epoch = build_epoch.build === build ? build_epoch.epoch : build_epoch.epoch + 1;

    // Local probe state is keyed by the monotonic build epoch so edits, Undo, Redo, or build switches invalidate it permanently.
    const [probe_state, setProbeState] = useState<ProbeState>(() => ({
        epoch: 0,
        checking: null,
        refusals: EMPTY_REFUSALS,
        last_refusal: null,
        cancelled: null,
    }));
    const was_checking = build_epoch.build !== build
        && probe_state.epoch === build_epoch.epoch
        && probe_state.checking !== null
        && !sameItem(facts.stored_product, probe_state.checking)
        ? probe_state.checking
        : null;
    if (build_epoch.build !== build) {
        setBuildEpoch({ build, epoch: current_epoch });
        setProbeState({
            epoch: current_epoch,
            checking: null,
            refusals: EMPTY_REFUSALS,
            last_refusal: null,
            cancelled: was_checking,
        });
    }
    const active_probe: ProbeState = probe_state.epoch === current_epoch
        ? probe_state
        : { epoch: current_epoch, checking: null, refusals: EMPTY_REFUSALS, last_refusal: null, cancelled: was_checking };

    const current_build_ref = useRef(build);
    const current_epoch_ref = useRef(current_epoch);
    const editor_ref = useRef(editor);
    const probe_seq_ref = useRef(0);
    useLayoutEffect(() => {
        current_build_ref.current = build;
        editor_ref.current = editor;
        if (current_epoch_ref.current !== current_epoch) {
            current_epoch_ref.current = current_epoch;
            probe_seq_ref.current++;
        }
    }, [build, editor, current_epoch]);
    const mounted_ref = useRef(true);
    useEffect(() => {
        mounted_ref.current = true;
        return () => { mounted_ref.current = false; };
    }, []);

    const stored_product = facts.stored_product ?? null;
    const stored_section_entities = facts.stored_section_entities ?? null;
    const product_problem = facts.product_problem ?? null;
    const chosen_product = facts.chosen?.product;

    const show_section = facts.sections.length >= 2
        || (facts.chosen !== null && stored_product === null)
        || (facts.has_section && stored_product === null)
        || stored_section_entities !== null;
    const show_product = facts.products.length > 1
        || facts.chosen?.product !== undefined
        || product_problem !== null;

    if (!show_section && !show_product) return null;

    const total_machines = totalMachinesOf(facts);
    const is_partial = scope.kind === 'partial';
    const chosen_machines = scope.kind === 'partial' ? machineCountOf(facts, scope.entities, entityOf) : total_machines;
    const has_stale_section = facts.has_section && facts.chosen === null && stored_product === null;
    const section_value: Choice = scope.kind === 'whole' ? 'whole' : scope.kind === 'section' ? scope.section.key : 'partial';
    const section_options: Choice[] = [
        ...(is_partial ? ['partial' as const] : []),
        'whole',
        ...facts.sections.map(section => section.key),
    ];

    const renderSectionOption = (choice: Choice): string => {
        if (choice === 'partial') return `Part of the build (${countOf(chosen_machines, 'machine', 'machines')})`;
        if (choice === 'whole') {
            return chosen_product !== undefined || total_machines <= 0
                ? 'Whole build'
                : `Whole build (${countOf(total_machines, 'machine', 'machines')})`;
        }
        const index = facts.sections.findIndex(section => section.key === choice);
        const section = facts.sections[index];
        return section === undefined ? '' : sectionOptionLabel(section, index, entityOf, recipeLabel);
    };

    const handleSectionChange = (next: Choice) => {
        if (next === 'partial') return;
        if (next === 'whole') {
            editor.edit(asUserSectionEdit(chooseSectionEdit(null)));
            return;
        }
        const section = facts.sections.find(it => it.key === next);
        if (section !== undefined) editor.edit(asUserSectionEdit(chooseSectionEdit({ entities: section.entities })));
    };

    const in_section = stored_section_entities !== null;
    const product_by_key = new Map(facts.products.map(product => [productKeyOf(product.item), product]));
    const product_keys = facts.products.map(product => productKeyOf(product.item));
    const chosen_product_key = chosen_product !== undefined && product_by_key.has(productKeyOf(chosen_product))
        ? productKeyOf(chosen_product)
        : undefined;
    const show_product_select = facts.products.length > 1 || (facts.products.length === 1 && chosen_product !== undefined);

    const unavailableNoteOf = (key: string): string | null => {
        const product = product_by_key.get(key);
        if (product?.unavailable !== undefined) return productUnavailableNote(product.unavailable, in_section);
        const refusal = active_probe.refusals.get(key);
        if (refusal === undefined || refusal.reason === 'error') return null;
        return productUnavailableNote(refusal.reason, in_section);
    };

    const productMachinesOf = (key: string): number | undefined => {
        if (unavailableNoteOf(key) !== null) return undefined;
        const product = product_by_key.get(key);
        if (product === undefined) return undefined;
        const entity_numbers = chosen_product !== undefined && sameItem(product.item, chosen_product) && facts.chosen !== null
            ? facts.chosen.entities
            : product.entities;
        const count = entity_numbers.length > 0 ? machineCountOf(facts, entity_numbers, entityOf) : 0;
        return count > 0 ? count : undefined;
    };

    const target_missing = build_state.kind === 'problems'
        && build_state.problems.some(problem => problem.key === 'setpoint:no-target-machine');
    const clocked_other_item = chosen_product !== undefined
        && product_problem === null
        && facts.setpoint_item != null
        && !sameItem(facts.setpoint_item, chosen_product)
        && !target_missing
        ? facts.setpoint_item
        : null;

    const handleChooseProduct = (item: ItemRef) => {
        if (view === 'diagram' || sameItem(facts.chosen?.product, item)) return;
        const asked_build = build;
        const asked_epoch = current_epoch;
        const seq = ++probe_seq_ref.current;
        setProbeState(prev => ({
            epoch: asked_epoch,
            checking: item,
            refusals: prev.epoch === asked_epoch ? prev.refusals : EMPTY_REFUSALS,
            last_refusal: null,
            cancelled: null,
        }));
        const isCurrent = () =>
            mounted_ref.current
            && current_epoch_ref.current === asked_epoch
            && current_build_ref.current === asked_build
            && probe_seq_ref.current === seq;
        void askEngine({ kind: 'layout-read', build: productProbeBuild(asked_build, item) }).then(
            outcome => {
                if (!isCurrent()) return;
                const result = productProbeResultOf(outcome, item, asked_build);
                if (result.kind === 'ok') {
                    setProbeState({ epoch: asked_epoch, checking: null, refusals: EMPTY_REFUSALS, last_refusal: null, cancelled: null });
                    editor_ref.current.edit(asUserSectionEdit(chooseProductEdit(item, result.suggested)));
                    return;
                }
                const refusal: ProductRefusal = {
                    item,
                    reason: result.reason,
                    ...(result.message !== undefined && { message: result.message }),
                };
                setProbeState(prev => {
                    const next_refusals = new Map(prev.epoch === asked_epoch ? prev.refusals : EMPTY_REFUSALS);
                    next_refusals.set(productKeyOf(item), refusal);
                    return { epoch: asked_epoch, checking: null, refusals: next_refusals, last_refusal: refusal, cancelled: null };
                });
            },
            error => {
                if (!isCurrent()) return;
                const message = error instanceof Error && error.message.trim() !== ''
                    ? error.message.trim()
                    : 'the page got no answer';
                const refusal: ProductRefusal = { item, reason: 'error', message };
                setProbeState(prev => ({
                    epoch: asked_epoch,
                    checking: null,
                    refusals: prev.epoch === asked_epoch ? prev.refusals : EMPTY_REFUSALS,
                    last_refusal: refusal,
                    cancelled: null,
                }));
            },
        );
    };

    const section_control = <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        <SelectField<Choice> fullWidth label="Section to clock" value={section_value} options={section_options}
            render={renderSectionOption} disabled={choice => choice === 'partial'} onChange={handleSectionChange}
            onChooseAgain={() => { if (section_value === 'whole' && facts.has_section) handleSectionChange('whole'); }}
            sx={SELECT_SX} />
        {is_partial && <Typography variant="caption" color="textSecondary" data-section-partial="">
            The chosen entities are not one whole section. Choose a section to clock or the whole build.
        </Typography>}
        {has_stale_section && view !== 'diagram' && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
            <Typography variant="caption" color="textSecondary">An earlier section choice is still stored.</Typography>
            <Button size="small" color="inherit" variant="outlined" data-clear-section="" sx={{ textTransform: 'none' }}
                onClick={() => handleSectionChange('whole')}>
                Clear section
            </Button>
        </Box>}
        {view !== 'diagram' && connected.length > 0 && <Box>
            <Button size="small" color="inherit" variant="outlined" data-add-connected="" sx={{ textTransform: 'none' }}
                onClick={() => editor.edit(asUserSectionEdit(addToSectionEdit(connected, facts)))}>
                Add {countOf(connected.length, 'connected entity', 'connected entities')}
            </Button>
        </Box>}
    </Box>;

    const product_control = <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        {show_product_select && <SelectField<string>
            fullWidth
            select_id={ELEMENT_IDS.layoutProduct}
            label="Choose what to clock"
            placeholder="Choose a product"
            shrink
            value={chosen_product_key}
            options={product_keys}
            render={key => {
                const product = product_by_key.get(key);
                return product === undefined ? '' : <ProductLabel item={product.item} machines={productMachinesOf(key)} />;
            }}
            renderOption={key => {
                const product = product_by_key.get(key);
                if (product === undefined) return '';
                const note = unavailableNoteOf(key);
                const label = <ProductLabel item={product.item} machines={productMachinesOf(key)} />;
                return note !== null ? <OptionWithNote label={label} note={note} /> : label;
            }}
            disabled={key => unavailableNoteOf(key) !== null}
            onChange={key => {
                const product = product_by_key.get(key);
                if (product !== undefined) handleChooseProduct(product.item);
            }}
            onChooseAgain={() => {
                if (active_probe.checking !== null) {
                    probe_seq_ref.current++;
                    setProbeState(prev => ({
                        epoch: current_epoch,
                        checking: null,
                        refusals: prev.epoch === current_epoch ? prev.refusals : EMPTY_REFUSALS,
                        last_refusal: null,
                        cancelled: null,
                    }));
                }
            }}
            sx={SELECT_SX}
        />}
        {active_probe.checking !== null ? <Typography variant="caption" color="textSecondary" role="status" data-product-checking="">
            Checking {itemLabel(active_probe.checking)}…
        </Typography> : active_probe.cancelled !== null && <Typography variant="caption" color="textSecondary" role="status" data-product-cancelled="">
            {cancelledProductCheckText(active_probe.cancelled, itemLabel)}
        </Typography>}
        {clocked_other_item !== null && chosen_product !== undefined && <Typography variant="caption" color="textSecondary" data-product-clocked-item="">
            {clockedItemNote(clocked_other_item, chosen_product, itemLabel)}
        </Typography>}
        {active_probe.last_refusal !== null && <Typography variant="caption" role="alert" data-product-refusal="" sx={{ color: 'error.light' }}>
            {productRefusalText(active_probe.last_refusal, itemLabel, in_section)}
        </Typography>}
        {product_problem !== null && <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75 }}>
            <Typography variant="caption" data-product-problem="" sx={{ color: 'error.light' }}>
                {productProblemText(product_problem, itemLabel)}
            </Typography>
            {view !== 'diagram' && <Button
                id={show_product_select ? undefined : ELEMENT_IDS.layoutProduct}
                size="small"
                color="inherit"
                variant="outlined"
                data-clear-product=""
                sx={{ textTransform: 'none' }}
                onClick={() => editor.edit(asUserSectionEdit(clearProductChoiceEdit()))}
            >
                Clear product choice
            </Button>}
        </Box>}
    </Box>;

    return <>
        {show_section && <Box component="section" aria-label="Section to clock" data-section-chooser="" sx={SECTION_BOX_SX}>
            {view === 'diagram' ? <LookOnly hint="Change the section in Layout.">{section_control}</LookOnly> : section_control}
        </Box>}
        {show_product && <Box component="section" aria-label="Choose what to clock" data-product-chooser="" sx={SECTION_BOX_SX}>
            {view === 'diagram' ? <LookOnly hint="Change the product in Layout.">{product_control}</LookOnly> : product_control}
        </Box>}
    </>;
}
