import { createContext } from 'react';

/** Opening an editor registers it with this page until it closes or unmounts. */
export const EditingDialogContext = createContext<(() => () => void) | null>(null);
