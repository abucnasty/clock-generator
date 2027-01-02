import { act } from '@testing-library/react';
import { useEffect, useState } from 'react';
import type { useConfigForm } from '@/features/configuration';
import { readSavedConfig } from '@/features/configuration/build/savedBuild';
import { buildKey, TAB_BUILD_KEY } from '@/utils/buildLibrary';
import { savedTextProblem } from '@/utils/formatProblem';

type ConfigFormHook = typeof useConfigForm;
let on_page: ReturnType<ConfigFormHook> | null = null;

/** The form that a test saved for the build of this tab, taken out of the storage so that the page does not refuse it */
function takeSavedForm() {
    const key = buildKey(sessionStorage.getItem(TAB_BUILD_KEY) ?? 'default');
    const text = localStorage.getItem(key);
    if (text === null || savedTextProblem(text) !== 'form') return null;
    const form = readSavedConfig(text);
    if (form !== null) localStorage.removeItem(key);
    return form;
}

/** For the tests of the form's screens. No saved text or file opens the form, so this puts the form that a test saved on the page. */
export const withSavedForm = (useForm: ConfigFormHook): ConfigFormHook => (...args) => {
    const [form] = useState(takeSavedForm);
    const build = useForm(...args);
    const { replaceConfig } = build;
    useEffect(() => { on_page = build; });
    useEffect(() => { if (form !== null) replaceConfig(form); }, [form, replaceConfig]);
    return build;
};

/** Puts a form in the place of the open build; the page is mounted with `withSavedForm` */
export async function showForm(config: object) {
    const form = readSavedConfig(JSON.stringify({ format: 2, ...config }));
    if (form === null || on_page === null) throw new Error('There is no form to show, or no page to show it on');
    const { replaceConfig } = on_page;
    await act(async () => { replaceConfig(form); });
}
