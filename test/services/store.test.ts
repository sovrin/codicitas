import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after, before, describe, it} from 'node:test';
import {
    activity,
    add,
    asked,
    atomically,
    automatic,
    automaticMentioning,
    close,
    days,
    get,
    known,
    load,
    loadSettings,
    looked,
    mentioning,
    move,
    openTodos,
    path,
    previousDay,
    remove,
    restore,
    saveActivity,
    saveAutomatic,
    saveLook,
    saveSetting,
    saveTitle,
    search,
    topics,
    titles,
    unused,
    update,
    use,
    usedIn,
} from '#/services/store';

const doing = (id: string, at: string, kind: 'opened' | 'committed' = 'committed') => ({
    id,
    at,
    kind,
    key: 'sovrin/sonotas#12',
    reference: 'legacy#12',
    title: 'Fix login',
});

const ids = (kept: {scope: string; id: string}[]) => kept.map(({scope, id}) => `${scope} ${id}`);

const change = (sql: string) => {
    const db = new DatabaseSync(path());

    db.exec(sql);
    db.close();
};

/**
 * Makes writing mentions fail, as a crash halfway through would.
 *
 * @param work
 */
const failing = (work: () => void) => {
    change(
        "CREATE TRIGGER halfway BEFORE INSERT ON mentions BEGIN SELECT RAISE(ABORT, 'halfway'); END",
    );

    try {
        assert.throws(work, /halfway/);
    } finally {
        change('DROP TRIGGER halfway');
    }
};

describe('store', () => {
    let root: string;

    before(() => {
        root = mkdtempSync(join(tmpdir(), 'codicitas-'));
        process.env.CODICITAS_DIR = root;
    });

    after(() => {
        close();
        delete process.env.CODICITAS_DIR;
        rmSync(root, {recursive: true, force: true});
    });

    it('keeps one database file where it is told to', () => {
        assert.equal(path(), join(root, 'journal.db'));
        assert.deepEqual(load('2026-01-01'), []);
        assert.equal(existsSync(path()), true);
    });

    it('stores entries per day, in the order they were written', () => {
        const first = add('2026-09-24', {
            time: '09:00',
            tag: 'done',
            text: 'deployed\nno rollback needed',
        });
        const second = add('2026-09-24', {
            time: '10:00',
            tag: 'todo',
            text: 'write the postmortem',
        });

        add('2026-09-23', {time: '17:00', tag: 'note', text: 'yesterday'});

        assert.deepEqual(load('2026-09-24'), [
            {id: first, time: '09:00', tag: 'done', text: 'deployed\nno rollback needed'},
            {id: second, time: '10:00', tag: 'todo', text: 'write the postmortem'},
        ]);
    });

    it('lists days with entries, newest first', () => {
        assert.deepEqual(days(), ['2026-09-24', '2026-09-23']);
    });

    it('updates and removes by id', () => {
        const [first, second] = load('2026-09-24');

        update(second.id, {tag: 'done', text: 'wrote the postmortem'});
        remove(first.id);

        assert.deepEqual(load('2026-09-24'), [
            {...second, tag: 'done', text: 'wrote the postmortem'},
        ]);
    });

    it('drops a day from the list once its last entry is gone', () => {
        const [only] = load('2026-09-23');

        remove(only.id);

        assert.deepEqual(days(), ['2026-09-24']);
    });

    it('finds the last day with entries before another', () => {
        add('2026-09-18', {time: '09:00', tag: 'note', text: 'friday'});

        assert.equal(previousDay('2026-09-24'), '2026-09-18');
        assert.equal(previousDay('2026-09-18'), undefined);
    });

    it('searches every day for entries holding all terms, newest first', () => {
        add('2026-09-25', {time: '09:00', tag: 'todo', text: 'Review the Postmortem draft'});

        assert.deepEqual(
            search(['postmortem']).map(({day, text}) => [day, text]),
            [
                ['2026-09-25', 'Review the Postmortem draft'],
                ['2026-09-24', 'wrote the postmortem'],
            ],
        );
        assert.deepEqual(
            search(['postmortem', 'draft']).map(({day}) => day),
            ['2026-09-25'],
        );
    });

    it('narrows by tag, with or without words', () => {
        assert.deepEqual(
            search([], 'todo').map(({day}) => day),
            ['2026-09-25'],
        );
        assert.deepEqual(
            search(['postmortem'], 'done').map(({day}) => day),
            ['2026-09-24'],
        );
    });

    it('takes % and _ literally', () => {
        add('2026-09-25', {time: '10:00', tag: 'note', text: 'coverage at 80%'});

        assert.equal(search(['0%']).length, 1);
        assert.equal(search(['%']).length, 1);
        assert.equal(search(['_']).length, 0);
    });

    it('lists open todos from every day, oldest first', () => {
        add('2026-09-01', {time: '09:00', tag: 'todo', text: 'the oldest'});

        assert.deepEqual(
            openTodos().map(({day, text}) => [day, text]),
            [
                ['2026-09-01', 'the oldest'],
                ['2026-09-25', 'Review the Postmortem draft'],
            ],
        );
    });

    it('puts a removed entry back exactly as it was', () => {
        const [entry] = load('2026-09-01');
        const row = get(entry.id);

        remove(entry.id);
        assert.equal(get(entry.id), undefined);

        restore(row);
        assert.deepEqual(get(entry.id), row);
        assert.match(row.createdAt, /^\d{4}-\d{2}-\d{2}T/);
    });

    it('orders a day by time, so a late entry lands where it happened', () => {
        const late = add('2026-08-01', {time: '15:00', tag: 'note', text: 'afternoon'});

        add('2026-08-01', {time: '09:00', tag: 'note', text: 'morning, written later'});
        assert.deepEqual(
            load('2026-08-01').map(({text}) => text),
            ['morning, written later', 'afternoon'],
        );

        update(late, {tag: 'note', text: 'early after all', time: '08:00'});
        assert.deepEqual(
            load('2026-08-01').map(({time, text}) => [time, text]),
            [
                ['08:00', 'early after all'],
                ['09:00', 'morning, written later'],
            ],
        );
    });

    it('moves an entry to another day, time and all', () => {
        const [first] = load('2026-08-01');

        move(first.id, '2026-08-02');
        assert.deepEqual(load('2026-08-02'), [first]);
        assert.equal(load('2026-08-01').length, 1);
    });

    it('keeps an index of who and what entries mention, in step with every write', () => {
        const first = add('2026-07-01', {
            time: '09:00',
            tag: 'meet',
            text: '1:1 with @anna about #auth',
        });
        const second = add('2026-07-02', {
            time: '10:00',
            tag: 'done',
            text: 'paired with @Anna and @bo',
        });

        assert.deepEqual(known('person'), ['@Anna', '@bo']);
        assert.deepEqual(
            known('topic').filter((name) => name === '#auth'),
            ['#auth'],
        );

        update(second, {tag: 'done', text: 'paired with @bo'});
        assert.deepEqual(known('person'), ['@bo', '@anna']);

        const row = get(first);

        remove(first);
        assert.deepEqual(known('person'), ['@bo']);

        restore(row);
        move(first, '2026-07-03');
        assert.deepEqual(known('person'), ['@anna', '@bo']);
    });

    it('ranks the most used first, the most recent among equals', () => {
        add('2026-07-04', {time: '09:00', tag: 'note', text: '@bo again'});

        assert.deepEqual(known('person'), ['@bo', '@anna']);
    });

    it('keeps a priority only where one was chosen', () => {
        const plain = add('2026-06-01', {time: '09:00', tag: 'todo', text: 'plain'});
        const urgent = add('2026-06-01', {time: '09:05', tag: 'todo', text: 'urgent', priority: 4});

        assert.deepEqual(
            load('2026-06-01').map(({id, priority}) => [id, priority]),
            [
                [plain, undefined],
                [urgent, 4],
            ],
        );
        assert.equal('priority' in load('2026-06-01')[0], false);

        // left alone unless given, taken away with null
        update(urgent, {tag: 'todo', text: 'urgent, reworded'});
        assert.equal(get(urgent).priority, 4);
        update(urgent, {tag: 'todo', text: 'urgent, reworded', priority: null});
        assert.equal(get(urgent).priority, undefined);
        update(urgent, {tag: 'todo', text: 'urgent, reworded', priority: 3});

        const row = get(urgent);

        remove(urgent);
        restore(row);
        assert.equal(get(urgent).priority, 3);
    });

    it('lists open todos by priority first, oldest first within one', () => {
        const open = openTodos()
            .filter(({day}) => day === '2026-06-01' || day === '2026-09-01')
            .map(({text}) => text);

        // plain was written in June, "the oldest" in September
        assert.deepEqual(open, ['urgent, reworded', 'plain', 'the oldest']);
    });

    it('narrows a search by priority, no priority counting as mid', () => {
        assert.deepEqual(
            search([], 'todo', 3).map(({text}) => text),
            ['urgent, reworded'],
        );
        assert.ok(search([], 'todo', 2).some(({text}) => text === 'plain'));
    });

    it('keeps a due date only where one was chosen', () => {
        const id = add('2026-05-01', {time: '09:00', tag: 'note', text: 'due', due: '2026-05-08'});

        assert.equal(get(id).due, '2026-05-08');

        // left alone unless given, taken away with null
        update(id, {tag: 'note', text: 'due, reworded'});
        assert.equal(get(id).due, '2026-05-08');
        update(id, {tag: 'note', text: 'due, reworded', due: null});
        assert.equal('due' in get(id), false);
        update(id, {tag: 'note', text: 'due, reworded', due: '2026-05-09'});

        const row = get(id);

        remove(id);
        restore(row);
        assert.equal(get(id).due, '2026-05-09');
    });

    it('keeps a length only where one was given, and takes it away with 0', () => {
        const id = add('2026-05-01', {time: '14:30', tag: 'meet', text: 'huddle', minutes: 22});

        assert.equal(get(id).minutes, 22);

        update(id, {tag: 'meet', text: 'huddle, reworded'});
        assert.equal(get(id).minutes, 22);
        update(id, {tag: 'meet', text: 'huddle, reworded', minutes: 0});
        assert.equal('minutes' in get(id), false);
        update(id, {tag: 'meet', text: 'huddle, reworded', minutes: 45});

        const row = get(id);

        remove(id);
        restore(row);
        assert.equal(get(id).minutes, 45);
        assert.equal(
            'minutes' in get(add('2026-05-01', {time: '15:00', tag: 'note', text: 'x'})),
            false,
        );
    });

    it('keeps settings as JSON, overwriting on change', () => {
        saveSetting('gap', 45);
        saveSetting('quiet', false);
        saveSetting('gap', 60);

        assert.deepEqual(loadSettings(), {gap: 60, quiet: false});
    });

    it('lists the topics mentioned, tickets among them, each once', () => {
        add('2026-09-25', {time: '09:00', tag: 'done', text: 'ACME-4217 and #auth, then ACME-7'});
        add('2026-09-26', {time: '09:00', tag: 'done', text: 'ACME-7 with @anna'});

        const found = topics();

        assert.deepEqual(
            found.filter((name) => ['ACME-4217', 'ACME-7', '#auth'].includes(name)).toSorted(),
            ['#auth', 'ACME-4217', 'ACME-7'],
        );
        assert.equal(found.filter((name) => name === 'ACME-7').length, 1);
        assert.ok(!found.includes('@anna'));
    });

    it('keeps what a module said about a reference per scope, unknown ones included', () => {
        saveTitle('https://acme.atlassian.net', 'ACME-4217', 'Download times out');
        saveTitle('https://acme.atlassian.net', 'UTF-8', null);
        saveTitle('https://other.example', 'ACME-4217', 'Something else entirely');

        assert.deepEqual(
            [...titles('https://acme.atlassian.net')],
            [['ACME-4217', {title: 'Download times out'}]],
        );
        assert.deepEqual([...asked('https://acme.atlassian.net').keys()].toSorted(), [
            'ACME-4217',
            'UTF-8',
        ]);

        saveTitle('https://acme.atlassian.net', 'ACME-4217', 'Download times out on Safari');
        assert.deepEqual(titles('https://acme.atlassian.net').get('ACME-4217'), {
            title: 'Download times out on Safari',
        });
    });

    it('keeps what else a module made of a reference, and when it asked', () => {
        saveTitle('github.com', 'sovrin/sonotas#12', 'Fix login', 'passing');
        saveTitle('github.com', 'sovrin/sonotas#13', null);

        assert.deepEqual(titles('github.com').get('sovrin/sonotas#12'), {
            title: 'Fix login',
            status: 'passing',
        });
        assert.equal(asked('github.com').get('sovrin/sonotas#13').answer, null);
        assert.deepEqual(asked('github.com').get('sovrin/sonotas#12').answer, {
            title: 'Fix login',
            status: 'passing',
        });

        saveTitle('github.com', 'sovrin/sonotas#12', 'Fix login', 'merged');
        assert.equal(titles('github.com').get('sovrin/sonotas#12').status, 'merged');
    });

    it('keeps what a module found the account did, each thing once as first found', () => {
        const opened = {
            id: 'sovrin/sonotas#12/opened',
            at: '2026-09-29T08:00:00.000Z',
            kind: 'opened' as const,
            key: 'sovrin/sonotas#12',
            reference: 'legacy#12',
            title: 'Fix login',
        };
        const review = {
            ...opened,
            id: 'sovrin/sonotas#12/review/R1',
            at: '2026-09-29T10:00:00.000Z',
            kind: 'reviewed' as const,
            detail: 'approved',
        };

        assert.equal(saveActivity('github.com', [review, opened]), 2);
        assert.equal(
            saveActivity('github.com', [
                {...opened, title: 'Fix login, renamed', at: '2026-09-29T09:00:00.000Z'},
                {...review, id: 'sovrin/sonotas#12/merged', kind: 'done', detail: undefined},
            ]),
            1,
        );
        // the same id under another scope is another thing
        assert.equal(saveActivity('https://acme.atlassian.net', [{...opened, key: 'ACME-7'}]), 1);
        assert.equal(saveActivity('github.com', []), 0);

        assert.deepEqual(activity('2026-09-29T08:00:00.000Z'), [
            {...opened, scope: 'github.com'},
            {...opened, key: 'ACME-7', scope: 'https://acme.atlassian.net'},
            // at the same moment, by scope and then by id
            {
                ...opened,
                id: 'sovrin/sonotas#12/merged',
                at: '2026-09-29T10:00:00.000Z',
                kind: 'done',
                scope: 'github.com',
            },
            {...review, scope: 'github.com'},
        ]);
    });

    it('tells activity from a moment on, that moment included, in the order it happened', () => {
        saveActivity('github.com', [
            {
                id: 'sovrin/sonotas#13/opened',
                at: '2026-09-28T23:59:59.999Z',
                kind: 'opened',
                key: 'sovrin/sonotas#13',
                reference: 'legacy#13',
                title: 'Late last night',
            },
        ]);

        assert.deepEqual(
            activity('2026-09-29T10:00:00.000Z').map(({id}) => id),
            ['sovrin/sonotas#12/merged', 'sovrin/sonotas#12/review/R1'],
        );
        assert.deepEqual(activity('2026-09-29T10:00:00.001Z'), []);
        assert.equal(activity('2026-09-28T00:00:00.000Z')[0].id, 'sovrin/sonotas#13/opened');
        assert.equal('detail' in activity('2026-09-28T00:00:00.000Z')[0], false);
    });

    it('keeps when each scope was first and last looked at for activity', () => {
        const FIRST = '2026-09-28T22:00:00.000Z';

        assert.equal(looked('github.com'), undefined);

        saveLook('github.com', FIRST, '2026-09-29T08:00:00.000Z');
        saveLook(
            'https://acme.atlassian.net',
            '2026-09-27T22:00:00.000Z',
            '2026-09-29T07:00:00.000Z',
        );
        assert.deepEqual(
            {...looked('github.com')},
            {first: FIRST, last: '2026-09-29T08:00:00.000Z'},
        );

        // what the first look kept from stays; only the last look moves on
        saveLook('github.com', '2026-09-29T22:00:00.000Z', '2026-09-29T08:05:00.000Z');
        assert.deepEqual(
            {...looked('github.com')},
            {first: FIRST, last: '2026-09-29T08:05:00.000Z'},
        );
        assert.deepEqual(
            {...looked('https://acme.atlassian.net')},
            {first: '2026-09-27T22:00:00.000Z', last: '2026-09-29T07:00:00.000Z'},
        );
    });

    it('records how far the schema has migrated', () => {
        const db = new DatabaseSync(path(), {readOnly: true});

        assert.deepEqual({...db.prepare('PRAGMA user_version').get()}, {user_version: 16});
        db.close();
    });

    it('upgrades a database from before settings, keeping its entries', () => {
        close();

        const old = join(root, 'old');

        process.env.CODICITAS_DIR = old;
        mkdirSync(old);

        const db = new DatabaseSync(join(old, 'journal.db'));

        db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, day TEXT NOT NULL, time TEXT NOT NULL, tag TEXT NOT NULL, text TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
            CREATE INDEX entries_day ON entries (day, id);
            INSERT INTO entries (day, time, tag, text) VALUES ('2026-09-01', '09:00', 'done', 'written before settings, with @carla');
            PRAGMA user_version = 1;`);
        db.close();

        assert.deepEqual(
            load('2026-09-01').map(({text}) => text),
            ['written before settings, with @carla'],
        );
        assert.deepEqual(loadSettings(), {});
        // the mentions index is filled from what was already written
        assert.deepEqual(known('person'), ['@carla']);

        close();
        process.env.CODICITAS_DIR = root;
    });

    it('keeps Jira on, and what it said, for a journal it was set up in', () => {
        close();

        const old = join(root, 'jira');

        process.env.CODICITAS_DIR = old;
        mkdirSync(old);

        const db = new DatabaseSync(join(old, 'journal.db'));

        db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, day TEXT NOT NULL, time TEXT NOT NULL, tag TEXT NOT NULL, text TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), priority INTEGER);
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE mentions (entry_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (entry_id, kind, name));
            CREATE TABLE tickets (site TEXT NOT NULL, key TEXT NOT NULL, title TEXT,
                asked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), PRIMARY KEY (site, key));
            INSERT INTO settings (key, value) VALUES ('jiraSite', '"acme.atlassian.net"');
            INSERT INTO tickets (site, key, title) VALUES ('https://acme.atlassian.net', 'ACME-4217', 'Download times out');
            PRAGMA user_version = 5;`);
        db.close();

        assert.deepEqual(loadSettings(), {jiraSite: 'acme.atlassian.net', jira: true});
        assert.deepEqual(
            [...titles('https://acme.atlassian.net')],
            [['ACME-4217', {title: 'Download times out'}]],
        );

        close();
        process.env.CODICITAS_DIR = root;
    });

    it("carries GitHub's titles over, leaving no colours behind", () => {
        const cases: [string, Record<string, unknown>][] = [
            ['coloured', {githubTitles: true}],
            ['plain', {githubTitles: true}],
            ['hidden', {githubTitles: false}],
        ];

        for (const [setting, expected] of cases) {
            close();

            const old = join(root, `titles-${setting}`);

            process.env.CODICITAS_DIR = old;
            mkdirSync(old);

            const db = new DatabaseSync(join(old, 'journal.db'));

            db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, day TEXT NOT NULL, time TEXT NOT NULL, tag TEXT NOT NULL, text TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), priority INTEGER);
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE mentions (entry_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (entry_id, kind, name));
                INSERT INTO settings (key, value) VALUES ('githubTitles', '"${setting}"');
                PRAGMA user_version = 8;`);
            db.close();

            assert.deepEqual(loadSettings(), expected, setting);
        }

        close();
        process.env.CODICITAS_DIR = root;
    });

    it("turns GitHub's badges into its checks, shown or hidden", () => {
        const cases: [string, boolean][] = [
            ['all', true],
            ['checks', true],
            ['none', false],
        ];

        for (const [setting, expected] of cases) {
            close();

            const old = join(root, `badges-${setting}`);

            process.env.CODICITAS_DIR = old;
            mkdirSync(old);

            const db = new DatabaseSync(join(old, 'journal.db'));

            db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, day TEXT NOT NULL, time TEXT NOT NULL, tag TEXT NOT NULL, text TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), priority INTEGER);
                CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE mentions (entry_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (entry_id, kind, name));
                INSERT INTO settings (key, value) VALUES ('githubBadges', '"${setting}"');
                PRAGMA user_version = 10;`);
            db.close();

            assert.deepEqual(loadSettings(), {githubBadges: expected}, setting);
        }

        close();
        process.env.CODICITAS_DIR = root;
    });

    it('forgets who was mentioned in code before it was code', () => {
        close();

        const old = join(root, 'code');

        process.env.CODICITAS_DIR = old;
        mkdirSync(old);

        const db = new DatabaseSync(join(old, 'journal.db'));

        db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, day TEXT NOT NULL, time TEXT NOT NULL, tag TEXT NOT NULL, text TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), priority INTEGER, due TEXT);
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE mentions (entry_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (entry_id, kind, name));
            INSERT INTO entries (id, day, time, tag, text) VALUES (1, '2026-09-01', '09:00', 'note', 'mark it \`@Override\` with @carla');
            INSERT INTO mentions (entry_id, kind, name) VALUES (1, 'person', '@Override'), (1, 'person', '@carla');
            PRAGMA user_version = 12;`);
        db.close();

        assert.deepEqual(known('person'), ['@carla']);

        close();
        process.env.CODICITAS_DIR = root;
    });

    it('leaves Jira off where it was never set up', () => {
        close();

        const old = join(root, 'unset');

        process.env.CODICITAS_DIR = old;
        mkdirSync(old);

        const db = new DatabaseSync(join(old, 'journal.db'));

        db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, day TEXT NOT NULL, time TEXT NOT NULL, tag TEXT NOT NULL, text TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), priority INTEGER);
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE mentions (entry_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (entry_id, kind, name));
            CREATE TABLE tickets (site TEXT NOT NULL, key TEXT NOT NULL, title TEXT,
                asked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), PRIMARY KEY (site, key));
            INSERT INTO settings (key, value) VALUES ('jiraSite', '""');
            PRAGMA user_version = 5;`);
        db.close();

        assert.deepEqual(loadSettings(), {jiraSite: ''});

        close();
        process.env.CODICITAS_DIR = root;
    });

    describe('what was done, as it goes into entries', () => {
        const DAY = '2026-09-29';

        before(() => {
            close();

            const own = join(root, 'automatic');

            process.env.CODICITAS_DIR = own;
            mkdirSync(own);
        });

        after(() => {
            close();
            process.env.CODICITAS_DIR = root;
        });

        it('tells what went into no entry yet, in the order it was done', () => {
            saveActivity('github.com', [
                doing('b', '2026-09-29T09:00:00.000Z'),
                doing('a', '2026-09-29T08:00:00.000Z', 'opened'),
            ]);
            saveActivity('jira', [doing('a', '2026-09-29T09:00:00.000Z')]);

            assert.deepEqual(ids(unused()), ['github.com a', 'github.com b', 'jira a']);
            assert.deepEqual(unused()[0], {
                ...doing('a', '2026-09-29T08:00:00.000Z', 'opened'),
                scope: 'github.com',
            });
        });

        it('uses things by scope and id, into an entry or left out, and never again', () => {
            const entry = add(DAY, {time: '09:00', tag: 'note', text: 'pushed to legacy#12'});

            use([{scope: 'github.com', id: 'b'}], entry);
            use([{scope: 'jira', id: 'a'}]);

            assert.deepEqual(ids(unused()), ['github.com a']);
            assert.deepEqual(ids(usedIn(entry)), ['github.com b']);
            assert.deepEqual(usedIn(entry + 1), []);

            // found again, it is kept as it was, used
            assert.equal(saveActivity('github.com', [doing('b', '2026-09-29T09:00:00.000Z')]), 0);
            assert.deepEqual(ids(unused()), ['github.com a']);

            use([{scope: 'github.com', id: 'a'}], entry);

            assert.deepEqual(unused(), []);
            assert.deepEqual(ids(usedIn(entry)), ['github.com a', 'github.com b']);
            // an id under another scope is another thing
            assert.deepEqual(ids(activity('2026-09-29T00:00:00.000Z')), [
                'github.com a',
                'github.com b',
                'jira a',
            ]);
        });

        it('keeps what codi wrote for a piece of work on a day, under the work first written for', () => {
            const entry = add(DAY, {time: '10:00', tag: 'note', text: 'opened legacy#12'});

            assert.equal(automatic(DAY, 'legacy#12'), undefined);

            saveAutomatic(entry, DAY, 'legacy#12', {
                tag: 'note',
                text: 'opened legacy#12',
                time: '10:00',
            });
            assert.deepEqual(automatic(DAY, 'legacy#12'), {
                id: entry,
                day: DAY,
                work: 'legacy#12',
                tag: 'note',
                text: 'opened legacy#12',
                time: '10:00',
            });

            // grown under another name, it is still known by the first
            saveAutomatic(entry, DAY, 'ACME-1', {
                tag: 'done',
                text: 'merged legacy#12 for ACME-1',
                time: '11:00',
            });
            assert.deepEqual(automatic(DAY, 'legacy#12'), {
                id: entry,
                day: DAY,
                work: 'legacy#12',
                tag: 'done',
                text: 'merged legacy#12 for ACME-1',
                time: '11:00',
            });
            assert.equal(automatic(DAY, 'ACME-1'), undefined);
            assert.equal(automatic('2026-09-28', 'legacy#12'), undefined);
            assert.equal(automatic(DAY, 'legacy#13'), undefined);
        });

        it("finds codi's own entry that mentions some work, while it is as codi wrote it", () => {
            const LATER = '2026-09-30';
            const written = {tag: 'note' as const, text: 'opened legacy#12', time: '09:00'};
            const own = add(LATER, written);
            const hand = add(LATER, {time: '08:00', tag: 'note', text: 'ACME-1 by hand'});

            saveAutomatic(own, LATER, 'legacy#12', written);

            const found = {id: own, day: LATER, work: 'legacy#12', ...written};

            assert.deepEqual(automaticMentioning(LATER, ['LEGACY#12']), found);
            assert.deepEqual(automaticMentioning(LATER, ['ACME-1', 'legacy#12']), found);
            // one you wrote is not codi's
            assert.equal(automaticMentioning(LATER, ['ACME-1']), undefined);
            assert.equal(automaticMentioning(LATER, []), undefined);
            assert.equal(automaticMentioning(DAY, ['legacy#12']), undefined);
            // codi's, as it wrote it, is not one of yours
            assert.deepEqual(mentioning(LATER, ['ACME-1', 'legacy#12']), [hand]);

            const edits: [string, () => void][] = [
                ['text', () => update(own, {...written, text: 'opened legacy#12 at last'})],
                ['tag', () => update(own, {...written, tag: 'todo'})],
                ['time', () => update(own, {...written, time: '09:01'})],
                ['day', () => move(own, '2026-10-01')],
            ];

            for (const [name, edit] of edits) {
                edit();
                assert.equal(automaticMentioning(LATER, ['legacy#12']), undefined, name);
                assert.equal(automaticMentioning('2026-10-01', ['legacy#12']), undefined, name);
                // and back as codi wrote it, found again
                move(own, LATER);
                update(own, written);
                assert.deepEqual(automaticMentioning(LATER, ['legacy#12']), found, name);
            }

            remove(own);
            remove(hand);
        });

        it('finds the entries of a day that mention a topic, in any case, leaving code out', () => {
            const ticket = add(DAY, {
                time: '12:00',
                tag: 'todo',
                text: 'ask about ACME-4217 and #login',
            });

            add(DAY, {time: '12:30', tag: 'note', text: 'the `ACME-4217` constant'});
            add('2026-09-28', {time: '12:00', tag: 'note', text: 'ACME-4217 yesterday'});
            add(DAY, {time: '13:00', tag: 'note', text: 'with @acme-4217'});

            assert.deepEqual(mentioning(DAY, ['acme-4217']), [ticket]);
            assert.deepEqual(mentioning(DAY, ['#LOGIN', 'nothing']), [ticket]);
            assert.deepEqual(mentioning(DAY, ['ACME-4217', '#login']), [ticket]);
            assert.deepEqual(mentioning(DAY, ['ACME-4218']), []);
            assert.deepEqual(mentioning(DAY, []), []);
            assert.deepEqual(mentioning('2026-09-27', ['ACME-4217']), []);
        });

        it('writes all at once, or nothing where it throws', () => {
            const earlier = load(DAY);
            let lost: number;

            assert.equal(
                atomically(() => add(DAY, {time: '14:00', tag: 'note', text: 'kept'})) > 0,
                true,
            );
            assert.throws(
                () =>
                    atomically(() => {
                        lost = add(DAY, {time: '15:00', tag: 'note', text: 'lost ACME-9'});

                        saveAutomatic(lost, DAY, 'ACME-9', {
                            tag: 'note',
                            text: 'lost ACME-9',
                            time: '15:00',
                        });
                        use([{scope: 'jira', id: 'a'}], lost);
                        throw new Error('halfway');
                    }),
                /halfway/,
            );

            assert.deepEqual(
                load(DAY).map(({text}) => text),
                [...earlier.map(({text}) => text), 'kept'],
            );
            assert.equal(automatic(DAY, 'ACME-9'), undefined);
            assert.deepEqual(mentioning(DAY, ['ACME-9']), []);
            assert.deepEqual(usedIn(lost), []);
            // and the next write goes through, no transaction left open
            add(DAY, {time: '16:00', tag: 'note', text: 'after'});
            close();
            assert.equal(load(DAY).at(-1).text, 'after');
        });

        it('tells why it could not write, even where rolling back fails too', () => {
            const count = load(DAY).length;

            assert.throws(
                () =>
                    atomically(() => {
                        add(DAY, {time: '15:30', tag: 'note', text: 'lost with the connection'});
                        // gone with what was begun, so there is nothing to roll back
                        close();
                        throw new Error('the reason');
                    }),
                /the reason/,
            );
            assert.equal(load(DAY).length, count);
            assert.equal(
                atomically(() => add(DAY, {time: '15:45', tag: 'note', text: 'next'})) > 0,
                true,
            );
            assert.equal(load(DAY).length, count + 1);
        });

        it('leaves what went into an entry used once the entry is deleted, and forgets writing it', () => {
            const entry = add(DAY, {time: '17:00', tag: 'note', text: 'pushed to legacy#12'});

            saveActivity('github.com', [doing('c', '2026-09-29T17:00:00.000Z')]);
            use([{scope: 'github.com', id: 'c'}], entry);
            saveAutomatic(entry, DAY, 'legacy#13', {
                tag: 'note',
                text: 'pushed to legacy#12',
                time: '17:00',
            });

            remove(entry);

            assert.deepEqual(usedIn(entry), []);
            assert.deepEqual(unused(), []);
            assert.equal(automatic(DAY, 'legacy#13'), undefined);

            const db = new DatabaseSync(path(), {readOnly: true});

            assert.deepEqual(
                {...db.prepare("SELECT used, entry_id FROM activity WHERE id = 'c'").get()},
                {used: 1, entry_id: null},
            );
            db.close();
        });
    });

    describe('an entry whose mentions cannot be written', () => {
        const DAY = '2026-11-02';
        const ENTRY = {time: '09:00', tag: 'note', text: 'saw ACME-1'} as const;

        it('is not added', () => {
            failing(() => add(DAY, ENTRY));

            assert.deepEqual(load(DAY), []);
        });

        it('stays as it was when changed, and still mentions what it did', () => {
            const id = add(DAY, ENTRY);
            const earlier = get(id);

            failing(() => update(id, {tag: 'todo', text: 'saw ACME-2', priority: 3}));

            assert.deepEqual(get(id), earlier);
            assert.deepEqual(mentioning(DAY, ['ACME-1']), [id]);
            remove(id);
        });

        it('is not put back', () => {
            const id = add(DAY, ENTRY);
            const removed = get(id);

            remove(id);
            failing(() => restore(removed));

            assert.equal(get(id), undefined);
        });
    });
});
