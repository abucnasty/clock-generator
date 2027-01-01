import type { BuildValidationIssue } from '@/utils/buildValidation';
import type { FocusTarget } from '@/utils/firstProblem';
import type { EntitySelection } from '@/utils/entitySelector';
import { isRow, type EditorEntity, type RowRef } from './entities';

/** The entity that a place on the page is about; null for one that is about the whole build */
export function entityOfTarget(target: FocusTarget, entities: readonly EditorEntity[], issues: readonly BuildValidationIssue[]): EditorEntity | null {
    const rowOf = (ref: RowRef) => entities.find(entity => isRow(entity, ref)) ?? null;
    switch (target.kind) {
        case 'layout-entity':
            return entities.find(({ entity_number }) => entity_number === target.entity_number) ?? null;
        case 'layout-row':
            return rowOf(target);
        case 'machine-recipe':
        case 'machine-result-target':
            return rowOf({ type: 'machine', id: target.machine_id });
        case 'coverage-issue':
            return rowOf({ type: 'machine', id: target.issue.machine_id });
        case 'output-chest':
            return rowOf({ type: 'chest', id: target.chest_id });
        case 'validation-issue': {
            const issue = issues.find(({ id }) => id === target.id);
            if (issue?.coverage) return rowOf({ type: 'machine', id: issue.coverage.machine_id });
            if (issue?.chest) return rowOf({ type: 'chest', id: issue.chest.chest.id });
            if (issue?.advisory?.kind === 'shared-drill-slots' || issue?.advisory?.kind === 'shared-item-slots') {
                return rowOf({ type: 'chest', id: issue.advisory.shared.chest_id });
            }
            if (issue?.inserters?.length) return rowOf({ type: 'inserter', id: issue.inserters[0] });
            return issue?.field_target ? entityOfTarget(issue.field_target, entities, issues) : null;
        }
        default:
            return null;
    }
}

/** The entities of a row that another view of the build has selected: all pieces of a belt */
export const entitiesOf = (entities: readonly EditorEntity[], selection: EntitySelection | null): number[] =>
    selection === null ? [] : entities.filter(entity => isRow(entity, { type: selection.kind, id: selection.id })).map(({ entity_number }) => entity_number);

/** The row of the selected entity, for the other views of the build; null where it has none */
export const selectionOf = (entity: EditorEntity | null): EntitySelection | null =>
    entity === null || entity.id === null || entity.kind === 'beacon' || entity.kind === 'other' ? null : { kind: entity.kind, id: entity.id };
