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
    close,
    days,
    get,
    known,
    load,
    loadSettings,
    looked,
    move,
    openTodos,
    path,
    previousDay,
    remove,
    restore,
    saveActivity,
    saveLook,
    saveSetting,
    saveTitle,
    search,
    topics,
    titles,
    update,
} from '#/services/store';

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

        assert.deepEqual({...db.prepare('PRAGMA user_version').get()}, {user_version: 14});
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
});
