import type {DatabaseSync} from 'node:sqlite';
import {index} from './mentions';

/**
 * Applied in order, each exactly once; PRAGMA user_version records how far a
 * database has come. Append to change the schema, never edit a shipped step.
 * A step is SQL, or code where it has to read what is already there.
 */
const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
    `CREATE TABLE entries (
        id INTEGER PRIMARY KEY,
        day TEXT NOT NULL,
        time TEXT NOT NULL,
        tag TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE INDEX entries_day ON entries (day, id);`,
    `CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );`,
    (db) => {
        db.exec(`CREATE TABLE mentions (
            entry_id INTEGER NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            PRIMARY KEY (entry_id, kind, name)
        );
        CREATE INDEX mentions_name ON mentions (kind, name COLLATE NOCASE);`);

        // everything written before there was an index
        for (const {id, text} of db.prepare('SELECT id, text FROM entries').all() as {
            id: number;
            text: string;
        }[]) {
            index(db, id, text);
        }
    },
    // empty for every entry so far, which is what mid is
    'ALTER TABLE entries ADD COLUMN priority INTEGER;',
    // what Jira said about each ticket, per site, so a new site starts over;
    // a null title is a ticket Jira did not know
    `CREATE TABLE tickets (
        site TEXT NOT NULL,
        key TEXT NOT NULL,
        title TEXT,
        asked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (site, key)
    );`,
    // the titles are every module's now, kept under whatever each one says
    // they belong to; Jira, which is a module now and starts out off, stays
    // on for a journal it was set up in
    `ALTER TABLE tickets RENAME TO titles;
    ALTER TABLE titles RENAME COLUMN site TO scope;
    INSERT OR IGNORE INTO settings (key, value)
        SELECT 'jira', 'true' FROM settings WHERE key = 'jiraSite' AND value <> '""';`,
    // what else a module made of a reference, like a pull request's checks
    'ALTER TABLE titles ADD COLUMN status TEXT;',
    // legacy#12 is a topic now, in entries written before it was one too
    (db) => {
        for (const {id, text} of db.prepare('SELECT id, text FROM entries').all() as {
            id: number;
            text: string;
        }[]) {
            index(db, id, text);
        }
    },
    // GitHub's colours are a setting of their own now, apart from its titles:
    // coloured titles keep their colours, plain ones lose them, and hidden
    // ones leave the colour to the pull request
    `INSERT OR REPLACE INTO settings (key, value)
        SELECT 'githubColours', CASE value WHEN '"plain"' THEN '"off"' ELSE '"state"' END
        FROM settings WHERE key = 'githubTitles';
    UPDATE settings SET value = CASE value WHEN '"hidden"' THEN 'false' ELSE 'true' END
        WHERE key = 'githubTitles';`,
    // only badges have a colour now, so there are no colours to set
    "DELETE FROM settings WHERE key = 'githubColours';",
    // GitHub's badges are only its checks now, shown or not
    `UPDATE settings SET value = CASE value WHEN '"none"' THEN 'false' ELSE 'true' END
        WHERE key = 'githubBadges';`,
    // the day a todo is due by, YYYY-MM-DD; empty for every entry so far
    'ALTER TABLE entries ADD COLUMN due TEXT;',
    // what is in backticks is code now, and mentions no one
    (db) => {
        for (const {id, text} of db
            .prepare("SELECT id, text FROM entries WHERE text LIKE '%`%'")
            .all() as {
            id: number;
            text: string;
        }[]) {
            index(db, id, text);
        }
    },
    // what the signed in account did, as each module found it, kept under the
    // module's scope like the titles; and when each scope was first and last
    // looked at, so a look after codi was closed starts where the last one
    // ended, and none reaches back before the first
    `CREATE TABLE activity (
        scope TEXT NOT NULL,
        id TEXT NOT NULL,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        reference TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT,
        PRIMARY KEY (scope, id)
    );
    CREATE INDEX activity_at ON activity (at);
    CREATE TABLE looks (
        scope TEXT PRIMARY KEY,
        first TEXT NOT NULL,
        at TEXT NOT NULL
    );`,
    // what became of each thing done: used once it went into an entry, or
    // was left out for one you wrote yourself, and so never used again, even
    // once that entry is gone; and what codi wrote for each automatic entry,
    // to tell whether you have changed it since
    `ALTER TABLE activity ADD COLUMN used INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE activity ADD COLUMN entry_id INTEGER REFERENCES entries (id) ON DELETE SET NULL;
    CREATE INDEX activity_entry ON activity (entry_id);
    CREATE TABLE automatic (
        entry_id INTEGER PRIMARY KEY REFERENCES entries (id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        work TEXT NOT NULL,
        tag TEXT NOT NULL,
        text TEXT NOT NULL,
        time TEXT NOT NULL
    );
    CREATE INDEX automatic_work ON automatic (day, work);`,
    // how long an entry took, like a call, in minutes
    'ALTER TABLE entries ADD COLUMN minutes INTEGER;',
];

export const migrate = (db: DatabaseSync): void => {
    const {user_version: version} = db.prepare('PRAGMA user_version').get() as {
        user_version: number;
    };

    for (let step = version; step < MIGRATIONS.length; step++) {
        db.exec('BEGIN');

        try {
            const migration = MIGRATIONS[step];

            if (typeof migration === 'string') {
                db.exec(migration);
            } else {
                migration(db);
            }

            db.exec(`PRAGMA user_version = ${step + 1}`);
            db.exec('COMMIT');
        } catch (reason) {
            db.exec('ROLLBACK');
            throw reason;
        }
    }
};
