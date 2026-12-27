import type {SQLInputValue, StatementResultingChanges} from 'node:sqlite';
import {
    type Compilable,
    DummyDriver,
    Kysely,
    sql,
    SqliteAdapter,
    SqliteIntrospector,
    SqliteQueryCompiler,
} from 'kysely';
import {db} from './database';
import type {Schema} from './schema';

/**
 * Builds queries and runs none: Kysely only runs them asynchronously, and the
 * hooks read the store while rendering. What it builds goes to all, first or
 * run.
 */
export const queries = new Kysely<Schema>({
    dialect: {
        createAdapter: () => new SqliteAdapter(),
        createDriver: () => new DummyDriver(),
        createIntrospector: (kysely) => new SqliteIntrospector(kysely),
        createQueryCompiler: () => new SqliteQueryCompiler(),
    },
});

/**
 * This moment, the way the tables' defaults write it.
 */
export const NOW = sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;

/**
 * Every row a query finds.
 *
 * @param query
 */
export const all = <T>(query: Compilable<T>): T[] => {
    const {sql: text, parameters} = query.compile();

    return db()
        .prepare(text)
        .all(...(parameters as SQLInputValue[])) as T[];
};

/**
 * The first row a query finds, if any.
 *
 * @param query
 */
export const first = <T>(query: Compilable<T>): T | undefined => {
    const {sql: text, parameters} = query.compile();

    return db()
        .prepare(text)
        .get(...(parameters as SQLInputValue[])) as T | undefined;
};

/**
 * Runs a query that writes, and says what it changed.
 *
 * @param query
 */
export const run = (query: Compilable): StatementResultingChanges => {
    const {sql: text, parameters} = query.compile();

    return db()
        .prepare(text)
        .run(...(parameters as SQLInputValue[]));
};
