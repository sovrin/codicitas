import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {DATA_DIR, DATABASE_FILE} from '#/const';
import {migrate} from './migrations';

/**
 * CODICITAS_DIR wins, then the XDG basedir spec.
 */
export const directory = (): string => {
    const {CODICITAS_DIR, XDG_DATA_HOME} = process.env;

    if (CODICITAS_DIR) {
        return CODICITAS_DIR;
    }

    const base = XDG_DATA_HOME?.trim() ? XDG_DATA_HOME : join(homedir(), '.local', 'share');

    return join(base, DATA_DIR);
};

export const path = (): string => join(directory(), DATABASE_FILE);

let connection: {path: string; db: DatabaseSync} | undefined;

/**
 * Opened on first use and kept for the life of the process. Reopened when the
 * location changes, which only happens between tests.
 */
export const db = (): DatabaseSync => {
    const file = path();

    if (connection?.path === file) {
        return connection.db;
    }

    close();
    mkdirSync(directory(), {recursive: true});

    const opened = new DatabaseSync(file);

    opened.exec('PRAGMA journal_mode = WAL');
    // codi open in two terminals takes turns writing rather than failing
    opened.exec('PRAGMA busy_timeout = 2000');
    // off by default in SQLite; it is what takes an entry's mentions with it
    opened.exec('PRAGMA foreign_keys = ON');
    migrate(opened);
    connection = {path: file, db: opened};

    return opened;
};

let isWriting = false;

/**
 * Runs writes all at once or not at all, so what is written from several
 * places at once, like an entry and what it was written from, cannot be left
 * halfway. Whatever is read inside is what the writes go by: another codi
 * writing meanwhile waits until this is done. Inside another one it is part
 * of that, and is undone with it.
 *
 * @param work
 */
export const atomically = <T>(work: () => T): T => {
    if (isWriting) {
        return work();
    }

    db().exec('BEGIN IMMEDIATE');
    isWriting = true;

    try {
        const result = work();

        db().exec('COMMIT');

        return result;
    } catch (reason) {
        // SQLite may have rolled back already, and what went wrong is the
        // reason, not that
        try {
            db().exec('ROLLBACK');
        } catch {
            // nothing left to roll back
        }

        throw reason;
    } finally {
        isWriting = false;
    }
};

export const close = (): void => {
    connection?.db.close();
    connection = undefined;
};
