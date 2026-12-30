import { AlertTitle, Box, Button, Typography } from '@mui/material';
import { beltBufferItemsOf, ChestType } from 'clock-generator/light';
import {
    CHEST_TYPE_LABELS,
    chestTypeIcon,
    isBufferChest,
    isInfinityChest,
    isRocketSilo,
    type BeltFormData,
    type ChestFormData,
    type InserterFormData,
    type ContainerChestFormData,
} from '@/utils/configForm/formData';
import { outputChestIssues, outputChestIssueTitle, type OutputChestIssue } from '../utils/outputChestIssues';
import { chestLabel } from '../utils/entityLabel';
import type { Suppliers } from '../utils/inferInserterItems';
import { EntityBadge } from './EntityBadge';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { useGameNames } from '../hooks/useGameNames';
import { chestValidationIssue } from '../utils/buildValidation';
import { ValidationPanel } from './ValidationPanel';

interface Props {
    chests: ChestFormData[];
    inserters: InserterFormData[];
    belts: BeltFormData[];
    /** The build that fills the chests, for what a rocket silo gets */
    suppliers?: Suppliers;
    /** The issues to show, where they are known already */
    issues?: OutputChestIssue[];
    onSwitchType: (index: number, type: ChestType, disposal?: boolean) => void;
    onEnableRemoval: (index: number) => void;
    focus_targets?: boolean;
    embedded?: boolean;
}

/** The repair of each issue, as the button says it and as its accessible name does */
const ACTIONS: Record<OutputChestIssue['kind'], { text: string; name: string }> = {
    finite: { text: 'Use infinity chest', name: 'Use infinity chest' },
    'silo-cargo': { text: 'Take cargo out', name: 'Take cargo out continuously' },
    'removal-disabled': { text: 'Enable removal', name: 'Enable Remove unfiltered items' },
};

/** Why a car, a tank, a cargo wagon or a rocket silo at the end of a line can stop production */
function containerText(chest: ContainerChestFormData, cargo_removable: boolean): string {
    if (isRocketSilo(chest)) {
        return 'No inserter takes items out of this rocket silo. A silo at the end of a line launches rockets, which the simulator does not model yet: it builds no rocket, so once the silo fills up, production can stop. ' + (cargo_removable
            ? 'Turn on continuous cargo removal to clock the production alone.'
            : 'Use an infinity chest with Remove unfiltered items enabled to model output being taken away continuously.');
    }
    const name = CHEST_TYPE_LABELS[chest.type].toLowerCase();
    return `No inserter takes items out of this ${name}. The simulator does not empty it${chest.type === 'cargo-wagon' ? ' or swap it at a station' : ''}, so once it fills up, production can stop. Use an infinity chest with Remove unfiltered items enabled to model output being taken away continuously.`;
}

/** The same warning and repair in list, diagram, fullscreen, and chest drafts. */
export function OutputChestAlert({ chests, inserters, belts, suppliers, issues = outputChestIssues(chests, inserters, belts, suppliers), onSwitchType, onEnableRemoval, focus_targets = true, embedded = false }: Props) {
    const { itemLabel } = useGameNames();
    const beltItem = (id: number) => beltBufferItemsOf({ inserters, belts }, id)[0];
    const renderIssue = (issue: OutputChestIssue) => {
        const { chest, index, kind } = issue;
        const content = <>
            <AlertTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box component="span" aria-hidden sx={{ display: 'inline-flex' }}>
                    <EntityBadge id={chest.id} size="small"><FactorioIcon name={chestTypeIcon(chest.type)} size={22} alt="" /></EntityBadge>
                </Box>
                <span>{outputChestIssueTitle(issue)}</span>
            </AlertTitle>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
                <Typography variant="body2" sx={{ flex: '1 1 280px' }}>
                    {kind === 'finite' && isInfinityChest(chest)
                        // a chest a belt pickup fills: removing items would refuse the pickup, so the fix is a taker
                        ? `No inserter takes ${beltItem(chest.id) ? itemLabel(beltItem(chest.id)!).toLowerCase() : 'items'} out of this infinity chest. A belt pickup fills it, and the simulator does not empty it, so once it fills up, production can stop. Add an inserter that takes items out of it.`
                        : kind !== 'removal-disabled' && !isBufferChest(chest) ? containerText(chest as ContainerChestFormData, kind === 'silo-cargo') : isBufferChest(chest)
                        ? `No inserter takes ${chest.item_filter ? itemLabel(chest.item_filter).toLowerCase() : 'items'} out of this buffer chest. The simulator does not empty it, so once it fills up, production can stop. Use an infinity chest with Remove unfiltered items enabled to model output being taken away continuously.`
                        : 'An inserter already delivers to this infinity chest, but it has no filters and Remove unfiltered items is off. Enable it to remove all incoming items and accept output through the existing connection.'}
                </Typography>
                {!(kind === 'finite' && isInfinityChest(chest)) && <Button size="small" color="inherit" variant="outlined" aria-label={`${ACTIONS[kind].name} for ${chestLabel(chest)}`}
                    onClick={() => kind === 'finite' ? onSwitchType(index, ChestType.INFINITY_CHEST, true) : onEnableRemoval(index)}>
                    {ACTIONS[kind].text}
                </Button>}
            </Box>
        </>;
        return <Box key={chest.id}>{content}</Box>;
    };
    return embedded ? <>{issues.map(renderIssue)}</> : <ValidationPanel issues={issues.map(chestValidationIssue)} focus_targets={focus_targets}>
        {issue => renderIssue(issue.chest!)}
    </ValidationPanel>;
}
