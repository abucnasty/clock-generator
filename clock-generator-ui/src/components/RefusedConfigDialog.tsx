import { Button } from '@mui/material';
import { configFormatMessage } from 'clock-generator/light';
import { AppDialog } from '@/controls/AppDialog';
import type { BuildProblem } from '@/utils/formatProblem';

/** Why an opened file or a paste is not opened: its format, or it is an export of the Sidecar mod. `link`: any share link */
type RefusedKind = BuildProblem | 'sidecar' | 'link';

export interface RefusedConfig {
    kind: RefusedKind;
    /** What is said of this build alone (`formatSentence`), before what the user can do */
    sentence?: string | null;
}

const NOT_SUPPORTED = 'This build is no longer supported';

const MESSAGES: Record<RefusedKind, { title: string; lines: string[] }> = {
    old: {
        title: NOT_SUPPORTED,
        lines: [configFormatMessage('old')],
    },
    form: {
        title: NOT_SUPPORTED,
        lines: ['It was made before the Layout view. Copy the build as a blueprint in Factorio and paste it here.'],
    },
    link: {
        title: NOT_SUPPORTED,
        lines: ['This link holds a build that was made before the Layout view. Ask for its blueprint, or copy the build as a blueprint in Factorio, and paste it here.'],
    },
    sidecar: {
        title: 'Sidecar exports are no longer supported',
        lines: [
            'The Clock Generator Sidecar mod is deprecated, and this site no longer reads its exports. You do not need the mod.',
            'Copy your build as a blueprint in Factorio and paste it here.',
        ],
    },
    newer: {
        title: 'This build was made by a newer version of the site',
        lines: ['Reload the page, then open it again. Or copy your build as a blueprint in Factorio and paste it here.'],
    },
    // its sentence says what to do
    draft: { title: 'Drafts from a preview of the Layout view are not opened', lines: [] },
    wrong: {
        title: 'This build cannot be opened',
        lines: ['Copy your build as a blueprint in Factorio and paste it here.'],
    },
};

interface RefusedConfigDialogProps {
    /** Null closes it */
    refused: RefusedConfig | null;
    /** Paste a blueprint: the page's paste, which reads the clipboard first */
    onPaste: () => void;
    onClose: () => void;
}

/** What the page says in place of a configuration it does not read, with the way on: paste a blueprint */
export function RefusedConfigDialog({ refused, onPaste, onClose }: RefusedConfigDialogProps) {
    const message = MESSAGES[refused?.kind ?? 'old'];
    const lines = refused?.sentence ? [refused.sentence, ...message.lines] : message.lines;
    return (
        <AppDialog
            open={refused !== null}
            onClose={onClose}
            title={message.title}
            description={lines.join(' ')}
            cancel="Close"
            actions={<Button variant="contained" onClick={() => { onClose(); onPaste(); }}>Paste a blueprint</Button>}
        />
    );
}
