import { Box, CircularProgress, List, ListItemButton, ListItemIcon, ListItemText, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { itemTitle } from '@/utils/buildLibrary';
import { EXAMPLE_MANIFEST_URL, exampleSummary, readExampleManifest, type ExampleBuild } from '@/utils/exampleBuilds';
import { AppDialog } from '@/controls/AppDialog';
import { FactorioIcon } from '@/controls/FactorioIcon';
import { useGameNames } from '@/hooks/useGameNames';

const INTRO = 'Pick a sample build to see how the tool works. Your current build is not lost: Undo brings it back, or the example opens beside it.';
const INTRO_DELETED = 'Pick a sample build to see how the tool works. The build open now was deleted in another tab and is not in Your builds.';
const UNAVAILABLE = 'Examples are not available right now.';

interface ExamplesDialogProps {
    onPick: (example: ExampleBuild) => void;
    onClose: () => void;
    /** True when the open build was already deleted in another tab */
    open_build_deleted?: boolean;
}

/**
 * "Try an example": the sample builds, one per science pack, read from the list the copy script writes. Open while
 * mounted, so each opening reads the list again.
 */
export function ExamplesDialog({ onPick, onClose, open_build_deleted = false }: ExamplesDialogProps) {
    const { itemLabel } = useGameNames();
    // null while the list loads
    const [examples, setExamples] = useState<ExampleBuild[] | null>(null);

    useEffect(() => {
        let current = true;
        fetch(EXAMPLE_MANIFEST_URL)
            .then((response) => (response.ok ? response.text() : ''))
            .catch(() => '')
            .then((text) => {
                if (!current) {
                    return;
                }
                const list = readExampleManifest(text);
                if (list.length === 0) {
                    console.warn(`No example builds at ${EXAMPLE_MANIFEST_URL}: restart the dev server, which copies them into public/.`);
                }
                setExamples(list);
            });
        return () => {
            current = false;
        };
    }, []);

    return (
        <AppDialog onClose={onClose} title="Try an example" cancel="Cancel">
            <Typography variant="body2" sx={{ mb: 1 }}>
                {open_build_deleted ? INTRO_DELETED : INTRO}
            </Typography>
            {examples === null ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
                    <CircularProgress aria-label="Loading the examples" />
                </Box>
            ) : examples.length === 0 ? (
                <Typography variant="body2" sx={{ py: 2 }}>
                    {UNAVAILABLE}
                </Typography>
            ) : (
                <List dense disablePadding>
                    {examples.map((example, index) => (
                        // the focus starts on the first build once the list is there
                        <ListItemButton key={example.id} autoFocus={index === 0} onClick={() => onPick(example)}>
                            <ListItemIcon sx={{ minWidth: 40 }}>
                                <FactorioIcon name={example.item.name} size={28} alt="" />
                            </ListItemIcon>
                            {/* the space keeps the title and the summary two words apart in the row's text, as in its name */}
                            <ListItemText primary={`${itemTitle(example.item, itemLabel)} `} secondary={exampleSummary(example)} />
                        </ListItemButton>
                    ))}
                </List>
            )}
        </AppDialog>
    );
}
