import { createContext, useContext } from 'react';

/** The saved configuration's inserters, which an inserter's row of the full histories draws by its entity id */
const HistoryInsertersContext = createContext<readonly { id?: number; prototype?: string; quality?: string }[]>([]);
export const HistoryInserters = HistoryInsertersContext.Provider;
export const useHistoryInserters = () => useContext(HistoryInsertersContext);
