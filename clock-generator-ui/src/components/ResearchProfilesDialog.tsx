import { BULK_CAPACITY_MAX, RESEARCH_TEMPLATES as TEMPLATES, laneStack, researchTemplateOf as templateOf, type ResearchTemplateId as TemplateId } from 'clock-generator/light';
import { page_local } from '@/hooks/browserStorage';
import Close from '@mui/icons-material/Close';
import { Alert, Box, Button, FormControl, FormControlLabel, FormHelperText, FormLabel, IconButton, Radio, RadioGroup, TextField, Typography } from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import { useGameNames } from '@/hooks/useGameNames';
import type { StorageLike } from '@/utils/buildLibrary';
import { PROFILES_KEY, STARTING_TEMPLATE_ID, checkBonuses, cloneBonuses, inserterHand, openProfileStore, type BonusProblem, type Outcome, type Refusal } from '@/utils/researchProfiles';
import type { ResearchBonuses as Bonuses } from 'clock-generator/browser';
import { AppDialog } from '@/controls/AppDialog';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { ItemPickerField } from '@/controls/ItemPickerField';
import { NumberField } from '@/controls/NumberField';
import { NOT_OF_BUILD } from '@/utils/unfinishedText';
import { ResearchProfileSelect } from './ResearchProfileSelect';


const REFUSALS: Record<Refusal, string> = {
    'empty-name': 'Type a name.',
    'name-in-use': 'A profile with that name exists.',
    'template-name': 'That is the name of a template.',
    'read-only': 'A template cannot be changed.',
    'no-template': 'This profile has no template to revert to.',
    'not-found': 'This profile is gone. Choose another.',
};

/** The game's names on its Bonuses screen */
const LABELS = {
    mining: 'Mining productivity',
    inserter: 'Inserter capacity',
    bulk: 'Bulk inserter capacity',
    belt: 'Belt stack size bonus',
} as const;

type NumberKey = 'mining_drill_productivity_bonus' | 'inserter_stack_size_bonus' | 'bulk_inserter_capacity_bonus' | 'belt_stack_size_bonus';

const WHOLE = 'must be a whole number, 0 or more';
const RULES: Record<BonusProblem['field'], string> = {
    mining_drill_productivity_bonus: 'must be a number, 0 or more',
    inserter_stack_size_bonus: WHOLE,
    bulk_inserter_capacity_bonus: `must be a whole number from 0 to ${BULK_CAPACITY_MAX}`,
    belt_stack_size_bonus: WHOLE,
    recipes: 'must be a number, 0 or more',
};

function sameRecipes(a: Bonuses, b: Bonuses): boolean {
    const recipes = Object.keys(a.recipes);
    return recipes.length === Object.keys(b.recipes).length
        && recipes.every(recipe => b.recipes[recipe]?.productivity_bonus === a.recipes[recipe].productivity_bonus);
}

function sameBonuses(a: Bonuses, b: Bonuses): boolean {
    return a.mining_drill_productivity_bonus === b.mining_drill_productivity_bonus
        && a.inserter_stack_size_bonus === b.inserter_stack_size_bonus
        && a.bulk_inserter_capacity_bonus === b.bulk_inserter_capacity_bonus
        && a.belt_stack_size_bonus === b.belt_stack_size_bonus
        && sameRecipes(a, b);
}

interface ResearchProfilesDialogProps {
    open: boolean;
    onClose: () => void;
    /** The recipe ids the picker offers for a recipe's productivity */
    recipe_options: string[];
    /** The name of the research profile that the open build uses; its numbers count as edits of the build */
    active_profile?: string | null;
    /** Called when a number of the profile in use changes */
    onActiveProfileNumbersChange?: () => void;
    /** Called when the chosen starting profile or its numbers change */
    onStartingResearchChange?: () => void;
    /** Where the profiles are kept; this page's localStorage by default */
    storage?: StorageLike;
    /** Makes the id of a new profile */
    newId?: () => string;
}

/** The research profiles: a list to choose from, the actions on it, and the numbers of the one chosen */
export function ResearchProfilesDialog({ open, onClose, recipe_options, active_profile = null, onActiveProfileNumbersChange, onStartingResearchChange, storage, newId }: ResearchProfilesDialogProps) {
    return <AppDialog open={open} onClose={onClose} title="Research profiles" max_width="md" cancel="Close"
        description="The research numbers of your game, kept in this browser under a name.">
        <ProfilesPanel recipe_options={recipe_options} active_profile={active_profile} onActiveProfileNumbersChange={onActiveProfileNumbersChange} onStartingResearchChange={onStartingResearchChange} storage={storage ?? page_local} newId={newId} />
    </AppDialog>;
}

type Action = 'new' | 'rename' | 'remove' | 'revert' | null;

function ProfilesPanel({ recipe_options, active_profile, onActiveProfileNumbersChange, onStartingResearchChange, storage, newId }: {
    recipe_options: string[];
    active_profile: string | null;
    onActiveProfileNumbersChange?: () => void;
    onStartingResearchChange?: () => void;
    storage: StorageLike;
    newId?: () => string;
}) {
    const { recipeLabel } = useGameNames();
    const [store] = useState(() => openProfileStore(storage, newId));
    // the store changes in place: a counter makes the panel read it again
    const [, setReads] = useState(0);
    const refresh = () => setReads(reads => reads + 1);
    const [chosen, setChosen] = useState(() => store.startingId());
    const [action, setAction] = useState<Action>(null);
    const [draft_name, setDraftName] = useState('');
    const [draft_template, setDraftTemplate] = useState<TemplateId>('all-finite-research');
    const [refusal, setRefusal] = useState<string | null>(null);
    const [problems, setProblems] = useState<Record<string, string>>({});
    const [adding, setAdding] = useState(false);

    // another tab wrote or cleared the profiles
    useEffect(() => {
        const read = (event: StorageEvent) => {
            if (event.key !== null && event.key !== PROFILES_KEY) return;
            store.reload();
            refresh();
        };
        window.addEventListener('storage', read);
        return () => window.removeEventListener('storage', read);
    }, [store]);

    const entries = store.entries();
    const entry = store.find(chosen) ?? store.find(STARTING_TEMPLATE_ID)!;
    const template = entry.template === null ? undefined : templateOf(entry.template);
    // the template whose numbers the rows show: the chosen one, or the one the chosen profile was made from
    const shown = entry.is_template ? templateOf(entry.id) : template;
    const read_only = entry.is_template;
    const profile_in_use = !read_only && active_profile !== null && entry.name === active_profile;
    const numbers_mark = profile_in_use ? undefined : NOT_OF_BUILD;

    const choose = (id: string) => {
        store.select(id);
        setChosen(id);
        setProblems({});
        setAdding(false);
        onStartingResearchChange?.();
        refresh();
    };
    const finish = (outcome: Outcome, then?: (id: string) => void): boolean => {
        refresh();
        if (!outcome.ok) {
            setRefusal(outcome.reason === 'invalid' ? 'Check the numbers.' : REFUSALS[outcome.reason]);
            return false;
        }
        setRefusal(null);
        then?.(outcome.profile.id);
        onStartingResearchChange?.();
        return true;
    };
    const closeAction = () => {
        setAction(null);
        setRefusal(null);
    };
    const start = (next: Exclude<Action, null>) => {
        setDraftName(next === 'rename' ? entry.name : '');
        setDraftTemplate(entry.is_template ? templateOf(entry.id)!.id : entry.template ?? 'all-finite-research');
        setRefusal(null);
        setAction(next);
    };

    const change = (key: string, next: Bonuses, name: string) => {
        const problem = checkBonuses(next);
        if (problem) {
            setProblems(shown => ({ ...shown, [key]: `${name} ${RULES[problem.field]}.` }));
            return;
        }
        setProblems(shown => Object.fromEntries(Object.entries(shown).filter(([shown_key]) => shown_key !== key)));
        if (store.setBonuses(entry.id, next).ok) {
            if (profile_in_use) onActiveProfileNumbersChange?.();
            onStartingResearchChange?.();
        }
        refresh();
    };
    const setNumber = (field: NumberKey, label: string) => (value: number | null) => {
        if (value === null) return;
        change(field, { ...cloneBonuses(entry.bonuses), [field]: value }, label);
    };
    const setRecipe = (recipe: string, value: number | null) => {
        if (value === null) return;
        const next = cloneBonuses(entry.bonuses);
        next.recipes[recipe] = { productivity_bonus: value };
        change(`recipe:${recipe}`, next, recipeLabel(recipe));
    };
    const addRecipe = (recipe: string | null) => {
        setAdding(false);
        if (recipe === null || recipe in entry.bonuses.recipes) return;
        const next = cloneBonuses(entry.bonuses);
        next.recipes[recipe] = { productivity_bonus: 0 };
        if (store.setBonuses(entry.id, next).ok) {
            if (profile_in_use) onActiveProfileNumbersChange?.();
            onStartingResearchChange?.();
        }
        refresh();
    };
    const removeRecipe = (recipe: string) => {
        const next = cloneBonuses(entry.bonuses);
        delete next.recipes[recipe];
        if (store.setBonuses(entry.id, next).ok) {
            if (profile_in_use) onActiveProfileNumbersChange?.();
            onStartingResearchChange?.();
        }
        refresh();
    };

    const bonuses = entry.bonuses;
    const recipes = Object.keys(bonuses.recipes);
    const at_template = template !== undefined && sameBonuses(bonuses, template.bonuses);
    const mark_yours = {
        mining: shown?.set_yours.mining === true && bonuses.mining_drill_productivity_bonus === shown.bonuses.mining_drill_productivity_bonus,
        recipes: shown?.set_yours.recipes === true && sameRecipes(bonuses, shown.bonuses),
    };
    const yours = (<Typography component="span" variant="caption" color="textSecondary" sx={{ ml: 1 }}>Set yours</Typography>);

    return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {!store.saved && <Alert severity="warning">These profiles are not saved. The browser blocks the storage of this page, or a newer version of the page wrote it. They last until the page closes.</Alert>}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            <Box {...NOT_OF_BUILD} sx={{ flex: '1 1 240px', minWidth: 0 }}>
                <ResearchProfileSelect entries={entries} value={entry.id} onChange={choose} />
            </Box>
            <Button onClick={() => start('new')}>New</Button>
            <Button onClick={() => start('rename')} disabled={read_only}>Rename</Button>
            <Button onClick={() => finish(store.copy(entry.id), choose)} disabled={read_only}>Copy</Button>
            <Button onClick={() => start('remove')} disabled={read_only} color="error">Remove</Button>
        </Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="body2" color="textSecondary">
                {read_only ? 'A template. Its numbers cannot be changed.'
                    : template ? `Started from the template: ${template.name}` : 'Not started from a template.'}
            </Typography>
            {read_only
                ? <Button onClick={() => start('new')}>New profile from this template</Button>
                : null}
            <Button onClick={() => start('revert')} disabled={read_only || template === undefined || at_template}>Revert to template</Button>
        </Box>

        <Box key={entry.id} {...numbers_mark} sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 18rem) auto', justifyContent: 'start', columnGap: 1.5, rowGap: 1.5, alignItems: 'start' }}>
            <ForceRow icon="electric-mining-drill" label={LABELS.mining} note={mark_yours.mining ? yours : null}>
                <NumberField input_aria_label={LABELS.mining} value={bonuses.mining_drill_productivity_bonus} readOnly={read_only} min={0} step={1} size="small" display_decimals={4}
                    onValueCommitted={setNumber('mining_drill_productivity_bonus', LABELS.mining)} problem={problems.mining_drill_productivity_bonus} sx={{ width: 140 }} />
                <Unit>%</Unit>
            </ForceRow>
            <ForceRow icon="inserter" label={LABELS.inserter} note={<Gives>{`gives an inserter ${inserterHand('inserter', bonuses)}`}</Gives>}>
                <NumberField input_aria_label={LABELS.inserter} value={bonuses.inserter_stack_size_bonus} readOnly={read_only} min={0} step={1} size="small"
                    onValueCommitted={setNumber('inserter_stack_size_bonus', LABELS.inserter)} problem={problems.inserter_stack_size_bonus} sx={{ width: 140 }} />
            </ForceRow>
            <ForceRow icon="bulk-inserter" label={LABELS.bulk}
                note={<Gives>{`gives a bulk inserter ${inserterHand('bulk-inserter', bonuses)}, a stack inserter ${inserterHand('stack-inserter', bonuses)}`}</Gives>}>
                <NumberField input_aria_label={LABELS.bulk} value={bonuses.bulk_inserter_capacity_bonus} readOnly={read_only} min={0} max={BULK_CAPACITY_MAX} step={1} size="small"
                    onValueCommitted={setNumber('bulk_inserter_capacity_bonus', LABELS.bulk)} problem={problems.bulk_inserter_capacity_bonus} sx={{ width: 140 }} />
            </ForceRow>
            <ForceRow icon="transport-belt" label={LABELS.belt} note={<Gives>{`gives stacks of ${laneStack(bonuses)}`}</Gives>}>
                <NumberField input_aria_label={LABELS.belt} value={bonuses.belt_stack_size_bonus} readOnly={read_only} min={0} step={1} size="small"
                    onValueCommitted={setNumber('belt_stack_size_bonus', LABELS.belt)} problem={problems.belt_stack_size_bonus} sx={{ width: 140 }} />
            </ForceRow>
        </Box>

        <Box component="section" aria-labelledby="research-profile-recipes" {...numbers_mark} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography id="research-profile-recipes" variant="subtitle2" component="h3">
                Recipe productivity{mark_yours.recipes && yours}
            </Typography>
            {recipes.map(recipe => <Box key={recipe} sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flex: '0 1 18rem', width: '18rem', minWidth: 0 }}>
                    <FactorioIcon name={recipe} recipe size={24} alt="" />
                    <Typography variant="body2" noWrap>{recipeLabel(recipe)}</Typography>
                </Box>
                <NumberField input_aria_label={recipeLabel(recipe)} value={bonuses.recipes[recipe].productivity_bonus} readOnly={read_only} min={0} step={1} size="small"
                    display_decimals={4} onValueCommitted={value => setRecipe(recipe, value)} problem={problems[`recipe:${recipe}`]} sx={{ width: 140 }} />
                <Unit>%</Unit>
                {!read_only && <IconButton size="small" aria-label={`Remove ${recipeLabel(recipe)}`} onClick={() => removeRecipe(recipe)}><Close fontSize="small" /></IconButton>}
            </Box>)}
            {recipes.length === 0 && <Typography variant="body2" color="textSecondary">No recipe has research productivity.</Typography>}
            {!read_only && (adding
                ? <ItemPickerField kind="recipe-name" label="Recipe to add" input_aria_label="Recipe to add" value={null} options={recipe_options.filter(recipe => !(recipe in bonuses.recipes))}
                    onChange={addRecipe} sx={{ minWidth: 200 }} />
                : <Box><Button onClick={() => setAdding(true)}>Add a recipe</Button></Box>)}
        </Box>

        {(action === 'new' || action === 'rename') && <AppDialog onClose={closeAction} max_width="xs" cancel="Cancel"
            title={action === 'new' ? 'New research profile' : 'Rename research profile'}
            onSubmit={() => {
                if (action === 'new') finish(store.create(draft_name, draft_template), id => { closeAction(); choose(id); });
                else if (finish(store.rename(entry.id, draft_name))) closeAction();
            }}
            actions={<Button type="submit" variant="contained">{action === 'new' ? 'Create' : 'Rename'}</Button>}>
            <Box {...NOT_OF_BUILD} sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
                <TextField label="Name" value={draft_name} onChange={event => { setDraftName(event.target.value); setRefusal(null); }} autoFocus size="small" fullWidth
                    error={refusal !== null} helperText={refusal ?? undefined} />
                {action === 'new' && <FormControl>
                    <FormLabel id="research-profile-start">Start from</FormLabel>
                    <RadioGroup aria-labelledby="research-profile-start" value={draft_template} onChange={event => setDraftTemplate(event.target.value as TemplateId)}>
                        {TEMPLATES.map(choice => <FormControlLabel key={choice.id} value={choice.id} control={<Radio size="small" />} label={choice.name} />)}
                    </RadioGroup>
                    <FormHelperText>You can change every number after.</FormHelperText>
                </FormControl>}
            </Box>
        </AppDialog>}

        {action === 'remove' && <AppDialog onClose={closeAction} max_width="xs" title={`Remove "${entry.name}"?`} focus_cancel cancel="Cancel"
            description="The profile is deleted from this browser. This cannot be undone."
            actions={<Button color="error" onClick={() => {
                finish(store.remove(entry.id), () => { setChosen(store.startingId()); setProblems({}); setAdding(false); });
                closeAction();
            }}>Remove</Button>} />}

        {action === 'revert' && template && <AppDialog onClose={closeAction} max_width="xs" title={`Revert "${entry.name}" to "${template.name}"?`} focus_cancel cancel="Cancel"
            description="Every number goes back to the template's. A recipe you added is removed."
            actions={<Button color="error" onClick={() => { if (finish(store.revert(entry.id)) && profile_in_use) onActiveProfileNumbersChange?.(); closeAction(); }}>Revert</Button>} />}
    </Box>;
}

function ForceRow({ icon, label, note, children }: { icon: string; label: string; note: ReactNode; children: ReactNode }) {
    return <>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }}>
            <Box sx={{ pt: 0.5 }}><FactorioIcon name={icon} size={24} alt="" /></Box>
            <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" sx={{ pt: 0.75 }}>{label}</Typography>
                {note}
            </Box>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>{children}</Box>
    </>;
}

const Unit = ({ children }: { children: ReactNode }) => <Typography variant="body2" color="textSecondary" sx={{ pt: 1 }} aria-hidden>{children}</Typography>;
const Gives = ({ children }: { children: ReactNode }) => <Typography variant="caption" color="textSecondary" component="p">{children}</Typography>;
