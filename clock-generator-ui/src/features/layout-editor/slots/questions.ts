import type { EditorPart } from '../editorPart';
import { QuestionMark } from '../questions/QuestionMark';
import { IssuesBadge, IssuesTable, NoticesPanel } from '../questions/QuestionsPanel';
import { questionsLayerOf } from '../questions/questionsLayer';

/** Open questions, problems, notes and ground-pickup marks beside the picture and on it */
export const questions: EditorPart = {
    notices: [{ key: 'questions', content: NoticesPanel }],
    tables: [{ key: 'issues', label: 'Issues', order: 100, badge: IssuesBadge, content: IssuesTable }],
    marks: [{ key: 'questions', content: QuestionMark }],
    layers: [{ key: 'questions', layerOf: questionsLayerOf }],
};
