import { createContext, useContext } from 'react';

/** Whether the settings around a control are only shown. For the controls that neither a disabled fieldset nor the theme reaches. */
export const LookOnlyContext = createContext(false);
export const useLookOnly = () => useContext(LookOnlyContext);
