import type { FormatProblem } from '@/utils/formatProblem';
import { REFUSED_CONFIG_ERRORS } from '@/worker/types';

/** Why a failed `config-file` query was refused for the file's format; null when it failed for another reason */
export function refusedConfigOf(error: unknown): FormatProblem | null {
    const message = error instanceof Error ? error.message : null;
    return (Object.keys(REFUSED_CONFIG_ERRORS) as FormatProblem[]).find(problem => REFUSED_CONFIG_ERRORS[problem] === message) ?? null;
}
