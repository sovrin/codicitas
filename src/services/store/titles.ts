import type {Answer} from '#/modules/module';
import {db} from './database';

type Asked = {key: string; title: string | null; status: string | null; askedAt: string};

const answerOf = ({title, status}: Asked): Answer | null =>
    title === null ? null : {title, ...(status === null ? {} : {status})};

const rows = (scope: string): Asked[] =>
    db()
        .prepare('SELECT key, title, status, asked_at AS askedAt FROM titles WHERE scope = ?')
        .all(scope) as Asked[];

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
    status?: string,
): void => {
    db()
        .prepare(`INSERT INTO titles (scope, key, title, status) VALUES (?, ?, ?, ?)
            ON CONFLICT (scope, key) DO UPDATE SET title = excluded.title, status = excluded.status, asked_at = excluded.asked_at`)
        .run(scope, key, title, status ?? null);
};
