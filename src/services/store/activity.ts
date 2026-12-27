import type {Activity, Doing} from '#/modules/module';
import type {Tag} from '../journal';
import {atomically, db} from './database';

/**
 * Keeps what a module found the account did, each thing once: what is found
 * again stays as it was first found. How many were new.
 *
 * @param scope
 * @param found
 */
export const saveActivity = (scope: string, found: Activity[]): number => {
    const insert = db().prepare(
        'INSERT OR IGNORE INTO activity (scope, id, at, kind, key, reference, title, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );

    return atomically(() =>
        found.reduce(
            (added, {id, at, kind, key, reference, title, detail}) =>
                added +
                Number(
                    insert.run(scope, id, at, kind, key, reference, title, detail ?? null).changes,
                ),
            0,
        ),
    );
};

export type Kept = Activity & {scope: string};

const KEPT = 'scope, id, at, kind, key, reference, title, detail';

const toKept = ({detail, ...kept}: Omit<Kept, 'detail'> & {detail: string | null}): Kept => ({
    ...kept,
    kind: kept.kind as Doing,
    ...(detail === null ? {} : {detail}),
});

const kept = (where: string, ...values: (string | number)[]): Kept[] =>
    (
        db()
            .prepare(`SELECT ${KEPT} FROM activity WHERE ${where} ORDER BY at, scope, id`)
            .all(...values) as (Omit<Kept, 'detail'> & {detail: string | null})[]
    ).map(toKept);

/**
 * What the account did from a moment on, in the order it did it.
 *
 * @param from an ISO instant
 */
export const activity = (from: string): Kept[] => kept('at >= ?', from);

/**
 * What the account did that has gone into no entry yet, in the order it did
 * it.
 */
export const unused = (): Kept[] => kept('used = 0');

/**
 * What went into an entry, in the order it was done.
 *
 * @param entry
 */
export const usedIn = (entry: number): Kept[] => kept('entry_id = ?', entry);

/**
 * Says these things were used, never to be used again: gone into an entry,
 * or, without one, left out.
 *
 * @param done
 * @param entry
 */
export const use = (done: Pick<Kept, 'scope' | 'id'>[], entry?: number): void => {
    const mark = db().prepare(
        'UPDATE activity SET used = 1, entry_id = ? WHERE scope = ? AND id = ?',
    );

    for (const {scope, id} of done) {
        mark.run(entry ?? null, scope, id);
    }
};

export type Automatic = {
    id: number;
    day: string;
    work: string;
    tag: Tag;
    text: string;
    time: string;
};

const AUTOMATIC = 'a.entry_id AS id, a.day, a.work, a.tag, a.text, a.time';

const toAutomatic = ({id, day, work, tag, text, time}: Automatic): Automatic => ({
    id,
    day,
    work,
    tag,
    text,
    time,
});

/**
 * The entry codi wrote for a piece of work on a day, as it wrote it, if it
 * did.
 *
 * @param day
 * @param work
 */
export const automatic = (day: string, work: string): Automatic | undefined => {
    const row = db()
        .prepare(`SELECT ${AUTOMATIC} FROM automatic a WHERE a.day = ? AND a.work = ?`)
        .get(day, work) as Automatic | undefined;

    return row && toAutomatic(row);
};

/**
 * An entry codi wrote on a day that mentions any of these topics and is
 * still as codi wrote it, if there is one: where more of the same work goes
 * when it came to be known by another name, like a pull request that was
 * given a ticket in its title.
 *
 * @param day
 * @param names
 */
export const automaticMentioning = (day: string, names: string[]): Automatic | undefined => {
    if (names.length === 0) {
        return undefined;
    }

    const row = db()
        .prepare(
            `SELECT ${AUTOMATIC} FROM automatic a
            JOIN entries e ON e.id = a.entry_id AND e.day = a.day AND e.tag = a.tag AND e.text = a.text AND e.time = a.time
            JOIN mentions m ON m.entry_id = e.id AND m.kind = 'topic'
            WHERE a.day = ? AND m.name COLLATE NOCASE IN (${names.map(() => '?').join(', ')})
            ORDER BY a.entry_id`,
        )
        .get(day, ...names) as Automatic | undefined;

    return row && toAutomatic(row);
};

/**
 * Says codi wrote an entry for a piece of work, and what it wrote. The work
 * it was first written for stays what it is known by.
 *
 * @param entry
 * @param day
 * @param work
 * @param written
 */
export const saveAutomatic = (
    entry: number,
    day: string,
    work: string,
    {tag, text, time}: Pick<Automatic, 'tag' | 'text' | 'time'>,
): void => {
    db()
        .prepare(
            'INSERT INTO automatic (entry_id, day, work, tag, text, time) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (entry_id) DO UPDATE SET tag = excluded.tag, text = excluded.text, time = excluded.time',
        )
        .run(entry, day, work, tag, text, time);
};

/**
 * The entries of a day that mention any of these topics, regardless of case,
 * that are yours: written by hand, or written by codi and changed since.
 *
 * @param day
 * @param names
 */
export const mentioning = (day: string, names: string[]): number[] =>
    names.length === 0
        ? []
        : (
              db()
                  .prepare(
                      `SELECT DISTINCT e.id FROM entries e
                      JOIN mentions m ON m.entry_id = e.id
                      LEFT JOIN automatic a ON a.entry_id = e.id AND a.day = e.day AND a.tag = e.tag AND a.text = e.text AND a.time = e.time
                      WHERE e.day = ? AND a.entry_id IS NULL AND m.kind = 'topic' AND m.name COLLATE NOCASE IN (${names.map(() => '?').join(', ')})`,
                  )
                  .all(day, ...names) as {id: number}[]
          ).map(({id}) => id);

export type Looked = {
    /**
     * From when the first look kept what was done, as an ISO instant.
     */
    first: string;
    /**
     * When the last look was, as an ISO instant.
     */
    last: string;
};

/**
 * When a scope was first and last looked at for activity, if ever.
 *
 * @param scope
 */
export const looked = (scope: string): Looked | undefined => {
    const row = db().prepare('SELECT first, at FROM looks WHERE scope = ?').get(scope) as
        | {first: string; at: string}
        | undefined;

    return row && {first: row.first, last: row.at};
};

/**
 * Says a scope was looked at. What the first look kept from stays, however
 * often it is looked at again.
 *
 * @param scope
 * @param first from when the first look kept what was done, as an ISO instant
 * @param at an ISO instant
 */
export const saveLook = (scope: string, first: string, at: string): void => {
    db()
        .prepare(
            'INSERT INTO looks (scope, first, at) VALUES (?, ?, ?) ON CONFLICT (scope) DO UPDATE SET at = excluded.at',
        )
        .run(scope, first, at);
};
