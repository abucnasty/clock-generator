import { Tooltip, Typography } from '@mui/material';
import { FactorioIcon, ItemIcon } from '@/controls/FactorioIcon';
import { useGameNames } from '../hooks/useGameNames';
import { switchesText, type LayoutCombinator, type SummarisedCombinator } from '../utils/layoutCombinators';
import { CombinatorTag } from './CombinatorTag';

/** The combinators of a clock below the picture of its build: a press selects what one switches on */
export function CombinatorLegend({ combinators, selected, onSelect }: {
    combinators: readonly SummarisedCombinator[]; selected: LayoutCombinator | undefined; onSelect(combinator: LayoutCombinator): void;
}) {
    const { itemLabel } = useGameNames();
    return combinators.map(combinator => {
        const switches = switchesText(combinator);
        const qualified_items = combinator.items.filter(item => item.quality !== 'normal').map(itemLabel);
        return <Tooltip key={`combinator-${combinator.key}`} title={[switches, ...qualified_items].join(' · ')} describeChild>
            <Typography variant="caption" component="button" type="button" onClick={() => onSelect(combinator)}
                aria-pressed={selected === combinator} aria-description={switches} data-layout-combinator={combinator.letter.letter}
                sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, border: 0, p: 0, bgcolor: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer', textAlign: 'left',
                    fontWeight: selected === combinator ? 700 : undefined }}>
                <CombinatorTag letter={combinator.letter} />
                <FactorioIcon name="decider-combinator" size={16} />
                {combinator.items.map((item, index) => <ItemIcon key={index} item={item} size={16} />)}
                {combinator.summary}
            </Typography>
        </Tooltip>;
    });
}
