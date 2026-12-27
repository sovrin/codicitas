import {sql} from 'kysely';
import type {Activity} from '#/modules/module';
import type {Tag} from '../journal';
import {atomically} from './database';
import {all, first, queries, run} from './query';
import type {Schema} from './schema';

/**
 * Keeps what a module found the account did, each thing once: what is found
 * again stays as it was first found. How many were new.
 *
 * @param scope
 * @param found
 */
export const saveActivity = (scope: string, found: Activity[]): number =>
    atomically(() =>
        found.reduce(
            (added, {id, at, kind, key, reference, title, detail = null}) =>
                added +
                Number(
                    run(
                        queries.insertInto('activity').orIgnore().values({
                            scope,
                            id,
                            at,
                            kind,
                            key,
                            reference,
                            title,
                            detail,
                            used: 0,
                            entry_id: null,
                        }),
                    ).changes,
                ),
            0,
        ),
    );

export type Kept = Activity & {scope: string};

const KEPT = ['scope', 'id', 'at', 'kind', 'key', 'reference', 'title', 'detail'] as const;

const toKept = ({detail, ...done}: Pick<Schema['activity'], (typeof KEPT)[number]>): Kept => ({
    ...done,
    ...(detail === null ? {} : {detail}),
});

const kept = queries
    .selectFrom('activity')
    .select(KEPT)
    .orderBy('at')
    .orderBy('scope')
    .orderBy('id');

/**
 * What the account did from a moment on, in the order it did it.
 *
 * @param from an ISO instant
 */
export const activity = (from: string): Kept[] => all(kept.where('at', '>=', from)).map(toKept);

/**
 * What the account did that has gone into no entry yet, in the order it did
 * it.
 */
export const unused = (): Kept[] => all(kept.where('used', '=', 0)).map(toKept);

/**
 * What went into an entry, in the order it was done.
 *
 * @param entry
 */
export const usedIn = (entry: number): Kept[] =>
    all(kept.where('entry_id', '=', entry)).map(toKept);

/**
 * Says these things were used, never to be used again: gone into an entry,
 * or, without one, left out.
 *
 * @param done
 * @param entry
 */
export const use = (done: Pick<Kept, 'scope' | 'id'>[], entry: number | null = null): void => {
    for (const {scope, id} of done) {
        run(
            queries
                .updateTable('activity')
                .set({used: 1, entry_id: entry})
                .where('scope', '=', scope)
                .where('id', '=', id),
        );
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

const AUTOMATIC = ['a.entry_id as id', 'a.day', 'a.work', 'a.tag', 'a.text', 'a.time'] as const;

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
    const row = first(
        queries
            .selectFrom('automatic as a')
            .select(AUTOMATIC)
            .where('a.day', '=', day)
            .where('a.work', '=', work),
    );

    return row && toAutomatic(row);
};

/**
 * What is mentioned, regardless of case.
 */
const NAME = sql<string>`m.name COLLATE NOCASE`;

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

    const row = first(
        queries
            .selectFrom('automatic as a')
            .innerJoin('entries as e', (join) =>
                join
                    .onRef('e.id', '=', 'a.entry_id')
                    .onRef('e.day', '=', 'a.day')
                    .onRef('e.tag', '=', 'a.tag')
                    .onRef('e.text', '=', 'a.text')
                    .onRef('e.time', '=', 'a.time'),
            )
            .innerJoin('mentions as m', 'm.entry_id', 'e.id')
            .select(AUTOMATIC)
            .where('a.day', '=', day)
            .where('m.kind', '=', 'topic')
            .where(NAME, 'in', names)
            .orderBy('a.entry_id'),
    );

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
    run(
        queries
            .insertInto('automatic')
            .values({entry_id: entry, day, work, tag, text, time})
            .onConflict((conflict) =>
                conflict.column('entry_id').doUpdateSet(({ref}) => ({
                    tag: ref('excluded.tag'),
                    text: ref('excluded.text'),
                    time: ref('excluded.time'),
                })),
            ),
    );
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
        : all(
              queries
                  .selectFrom('entries as e')
                  .innerJoin('mentions as m', 'm.entry_id', 'e.id')
                  .leftJoin('automatic as a', (join) =>
                      join
                          .onRef('a.entry_id', '=', 'e.id')
                          .onRef('a.day', '=', 'e.day')
                          .onRef('a.tag', '=', 'e.tag')
                          .onRef('a.text', '=', 'e.text')
                          .onRef('a.time', '=', 'e.time'),
                  )
                  .select('e.id')
                  .distinct()
                  .where('e.day', '=', day)
                  .where('a.entry_id', 'is', null)
                  .where('m.kind', '=', 'topic')
                  .where(NAME, 'in', names),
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
    const row = first(
        queries.selectFrom('looks').select(['first', 'at']).where('scope', '=', scope),
    );

    return row && {first: row.first, last: row.at};
};

/**
 * Says a scope was looked at. What the first look kept from stays, however
 * often it is looked at again.
 *
 * @param scope
 * @param start from when the first look kept what was done, as an ISO instant
 * @param at an ISO instant
 */
export const saveLook = (scope: string, start: string, at: string): void => {
    run(
        queries
            .insertInto('looks')
            .values({scope, first: start, at})
            .onConflict((conflict) =>
                conflict.column('scope').doUpdateSet(({ref}) => ({at: ref('excluded.at')})),
            ),
    );
};
