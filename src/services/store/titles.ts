import type {Answer} from '#/modules/module';
import {all, NOW, queries, run} from './query';

type Asked = {key: string; title: string | null; status: string | null; askedAt: string};

const answerOf = ({title, status}: Asked): Answer | null =>
    title === null ? null : {title, ...(status === null ? {} : {status})};

const rows = (scope: string): Asked[] =>
    all(
        queries
            .selectFrom('titles')
            .select(['key', 'title', 'status', 'asked_at as askedAt'])
            .where('scope', '=', scope),
    );

/**
 * What is known about the references under a scope, like a Jira site.
 *
 * @param scope
 */
export const titles = (scope: string): Map<string, Answer> =>
    new Map(
        rows(scope)
            .filter(({title}) => title !== null)
            .map((row) => [row.key, answerOf(row)]),
    );

/**
 * When each reference under a scope was last asked about, and what came of
 * it, found or not.
 *
 * @param scope
 */
export const asked = (scope: string): Map<string, {at: string; answer: Answer | null}> =>
    new Map(rows(scope).map((row) => [row.key, {at: row.askedAt, answer: answerOf(row)}]));

/**
 * What a module said about a reference; a null title for one it does not
 * know.
 *
 * @param scope
 * @param key
 * @param title
 * @param status
 */
export const saveTitle = (
    scope: string,
    key: string,
    title: string | null,
    status: string | null = null,
): void => {
    run(
        queries
            .insertInto('titles')
            .values({scope, key, title, status, asked_at: NOW})
            .onConflict((conflict) =>
                conflict.columns(['scope', 'key']).doUpdateSet(({ref}) => ({
                    title: ref('excluded.title'),
                    status: ref('excluded.status'),
                    asked_at: ref('excluded.asked_at'),
                })),
            ),
    );
};
