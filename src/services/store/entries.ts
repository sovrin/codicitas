import {sql} from 'kysely';
import {SEARCH_LIMIT} from '#/const';
import {type Entry, MID, type Priority, type Tag, TAGS} from '../journal';
import type {Kind} from '../references';
import {atomically, db} from './database';
import {index} from './mentions';
import {all, first, NOW, queries, run} from './query';
import type {Schema} from './schema';

const COLUMNS = ['id', 'time', 'tag', 'text', 'priority', 'due', 'minutes'] as const;

type Row = Pick<Schema['entries'], (typeof COLUMNS)[number]>;

const toEntry = ({id, time, tag, text, priority, due, minutes}: Row): Entry => ({
    id,
    time,
    tag: TAGS.includes(tag as Tag) ? (tag as Tag) : 'note',
    text,
    ...(priority !== null && priority >= 1 && priority <= 4
        ? {priority: priority as Priority}
        : {}),
    ...(due ? {due} : {}),
    ...(minutes ? {minutes} : {}),
});

/**
 * Every day that has at least one entry, newest first.
 */
export const days = (): string[] =>
    all(queries.selectFrom('entries').select('day').distinct().orderBy('day', 'desc')).map(
        ({day}) => day,
    );

/**
 *
 * @param day
 */
export const load = (day: string): Entry[] =>
    // by time, so an entry written down late still lands where it happened
    all(
        queries
            .selectFrom('entries')
            .select(COLUMNS)
            .where('day', '=', day)
            .orderBy('time')
            .orderBy('id'),
    ).map(toEntry);

/**
 * The last day with entries before the given one.
 *
 * @param day
 */
export const previousDay = (day: string): string | undefined => {
    const {previous} = first(
        queries
            .selectFrom('entries')
            .select(({fn}) => fn.max('day').as('previous'))
            .where('day', '<', day),
    );

    return previous ?? undefined;
};

export type Found = Entry & {day: string};

/**
 * A row as stored, timestamps included, so a deleted entry can be put back
 * exactly as it was.
 */
export type Stored = Found & {createdAt: string; updatedAt: string};

const escape = (term: string): string => term.replace(/[\\%_]/g, (char) => `\\${char}`);

/**
 * How much an entry matters, one without a priority counting as mid.
 */
const RANK = sql<number>`COALESCE(priority, ${sql.lit(MID)})`;

/**
 * Entries holding every term, newest first. LIKE is case insensitive for
 * ASCII, which is what a journal written in English mostly is; a journal the
 * size of one person's working life stays far below where an index would pay.
 *
 * @param terms
 * @param tag
 * @param priority
 * @param limit
 */
export const search = (
    terms: string[],
    tag?: Tag,
    priority?: Priority,
    limit = SEARCH_LIMIT,
): Found[] => {
    let query = queries
        .selectFrom('entries')
        .select([...COLUMNS, 'day'])
        .orderBy('day', 'desc')
        .orderBy('time', 'desc')
        .orderBy('id', 'desc')
        .limit(limit);

    for (const term of terms) {
        query = query.where(sql<boolean>`text LIKE ${`%${escape(term)}%`} ESCAPE '\\'`);
    }

    if (tag) {
        query = query.where('tag', '=', tag);
    }

    if (priority) {
        query = query.where(RANK, '=', priority);
    }

    return all(query).map((row) => ({...toEntry(row), day: row.day}));
};

/**
 * Every todo not ticked off yet, from any day: the most urgent first, and
 * within a priority the oldest - the order they have been waiting in. What is
 * due comes first once sorted as a backlog, which needs to know what day it is.
 */
export const openTodos = (): Found[] =>
    all(
        queries
            .selectFrom('entries')
            .select([...COLUMNS, 'day'])
            .where('tag', '=', 'todo')
            .orderBy(RANK, 'desc')
            .orderBy('day')
            .orderBy('time')
            .orderBy('id'),
    ).map((row) => ({...toEntry(row), day: row.day}));

/**
 *
 * @param id
 */
export const get = (id: number): Stored | undefined => {
    const row = first(
        queries
            .selectFrom('entries')
            .select([...COLUMNS, 'day', 'created_at as createdAt', 'updated_at as updatedAt'])
            .where('id', '=', id),
    );

    if (!row) {
        return undefined;
    }

    const {day, createdAt, updatedAt} = row;

    return {...toEntry(row), day, createdAt, updatedAt};
};

/**
 * Puts a removed row back under its old id, so it returns to its old place in
 * the day.
 *
 * @param row
 */
export const restore = ({
    id,
    day,
    time,
    tag,
    text,
    priority = null,
    due = null,
    minutes = null,
    createdAt,
    updatedAt,
}: Stored): void =>
    atomically(() => {
        run(
            queries.insertInto('entries').values({
                id,
                day,
                time,
                tag,
                text,
                priority,
                due,
                minutes,
                created_at: createdAt,
                updated_at: updatedAt,
            }),
        );

        index(db(), id, text);
    });

/**
 *
 * @param day
 * @param entry
 */
export const add = (
    day: string,
    {time, tag, text, priority = null, due = null, minutes}: Omit<Entry, 'id'>,
): number =>
    atomically(() => {
        const {lastInsertRowid} = run(
            queries.insertInto('entries').values({
                // the next free one
                id: null,
                day,
                time,
                tag,
                text,
                priority,
                due,
                minutes: minutes || null,
                created_at: NOW,
                updated_at: NOW,
            }),
        );
        const id = Number(lastInsertRowid);

        index(db(), id, text);

        return id;
    });

type Change = Pick<Entry, 'tag' | 'text'> & {
    time?: string;
    /**
     * Left alone when missing; null takes it away, back to mid.
     */
    priority?: Priority | null;
    /**
     * Left alone when missing; null takes it away.
     */
    due?: string | null;
    /**
     * Left alone when missing; null or 0 takes it away.
     */
    minutes?: number | null;
};

/**
 * Changes an entry's tag and text, and its time, priority, due date and length
 * when given.
 *
 * @param id
 * @param change
 */
export const update = (id: number, {tag, text, time, priority, due, minutes}: Change): void =>
    atomically(() => {
        // what is undefined is left out of the statement, and so left alone
        run(
            queries
                .updateTable('entries')
                .set({
                    tag,
                    text,
                    time,
                    priority,
                    due,
                    minutes: minutes === 0 ? null : minutes,
                    updated_at: NOW,
                })
                .where('id', '=', id),
        );

        index(db(), id, text);
    });

/**
 * Moves an entry to another day, keeping its time.
 *
 * @param id
 * @param day
 */
export const move = (id: number, day: string): void => {
    run(queries.updateTable('entries').set({day, updated_at: NOW}).where('id', '=', id));
};

/**
 *
 * @param id
 */
export const remove = (id: number): void => {
    run(queries.deleteFrom('entries').where('id', '=', id));
};

/**
 * The colleagues or topics mentioned so far, the most used first and, among
 * equals, the most recent. Spelled the way they were last written, so a
 * mention written @Anna once and @anna since is offered as @anna.
 *
 * @param kind
 */
export const known = (kind: Kind): string[] =>
    all(
        queries
            .selectFrom('mentions as m')
            .innerJoin('entries as e', 'e.id', 'm.entry_id')
            .select(({fn}) => [
                'm.name',
                fn.countAll().as('uses'),
                sql`MAX(e.day || ' ' || e.time)`.as('last'),
            ])
            .where('m.kind', '=', kind)
            .groupBy(sql`m.name COLLATE NOCASE`)
            .orderBy('uses', 'desc')
            .orderBy('last', 'desc'),
    ).map(({name}) => name);

/**
 * Every topic mentioned so far, as written, for the modules to pick theirs
 * from.
 */
export const topics = (): string[] =>
    all(queries.selectFrom('mentions').select('name').distinct().where('kind', '=', 'topic')).map(
        ({name}) => name,
    );
