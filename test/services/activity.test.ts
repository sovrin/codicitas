import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, it} from 'node:test';
import type {Activity, Source} from '#/modules/module';
import {look, OVERLAP, REACH, windowOf} from '#/services/activity';
import {activity, close, looked} from '#/services/store';

// in local time, as a day's start is
const NOW = new Date(2026, 8, 29, 14, 30);

const TODAY = new Date(2026, 8, 29);

const minus = (date: Date, ms: number) => new Date(date.getTime() - ms);

const done = (id: string, at: Date): Activity => ({
    id: `sovrin/sonotas#12/${id}`,
    at: at.toISOString(),
    kind: 'committed',
    key: 'sovrin/sonotas#12',
    reference: 'legacy#12',
    title: 'Fix login',
    detail: id,
});

const source = (scope: string, found: () => Promise<Activity[]>) => {
    const asked: Date[] = [];
    const one: Source = {
        scope,
        lookup: async () => null,
        check: async () => ({account: 'ada', unseen: []}),
        link: (key) => key,
        activity: async (since) => {
            asked.push(since);

            return found();
        },
    };

    return {asked, source: one};
};

describe('windowOf', () => {
    it('asks a first look about today, from a little before it starts', () => {
        assert.deepEqual(windowOf(undefined, NOW), {since: minus(TODAY, OVERLAP), from: TODAY});
    });

    it('starts a first look at the start of today, even just after midnight', () => {
        const early = new Date(2026, 8, 29, 0, 1);

        assert.deepEqual(windowOf(undefined, early), {
            since: minus(TODAY, OVERLAP),
            from: TODAY,
        });
    });

    it('asks a later look from a little before the last one, keeping from the first', () => {
        const first = new Date(2026, 8, 27).toISOString();
        const last = new Date(2026, 8, 29, 9, 0).toISOString();

        assert.deepEqual(windowOf({first, last}, NOW), {
            since: minus(new Date(2026, 8, 29, 9, 0), OVERLAP),
            from: new Date(2026, 8, 27),
        });
    });

    it('lets a last look just after midnight reach back into the day before', () => {
        const last = new Date(2026, 8, 29, 0, 5).toISOString();

        assert.deepEqual(windowOf({first: TODAY.toISOString(), last}, NOW), {
            since: new Date(2026, 8, 28, 23, 55),
            from: TODAY,
        });
    });

    it('reaches back no further than REACH, however long ago the last look was', () => {
        const long = {
            first: new Date(2026, 5, 1).toISOString(),
            last: new Date(2026, 7, 1, 9, 0).toISOString(),
        };
        const {since, from} = windowOf(long, NOW);

        assert.equal(since.getTime(), NOW.getTime() - REACH - OVERLAP);
        // the start of that day, which summer time moving on in between leaves alone
        assert.deepEqual(from, new Date(2026, 8, 22));
    });

    it('reaches back over the end of a month and of a year', () => {
        const long = {first: '2020-01-01T00:00:00.000Z', last: '2020-01-01T00:00:00.000Z'};

        assert.deepEqual(windowOf(long, new Date(2026, 9, 3, 12)).from, new Date(2026, 8, 26));
        assert.deepEqual(windowOf(long, new Date(2027, 0, 3, 12)).from, new Date(2026, 11, 27));
    });

    it('takes a look it cannot read for none', () => {
        const readable = new Date(2026, 8, 20).toISOString();
        const none = {since: minus(TODAY, OVERLAP), from: TODAY};

        for (const [first, last] of [
            [readable, 'nonsense'],
            [readable, ''],
            ['nonsense', readable],
            ['', readable],
        ]) {
            assert.deepEqual(windowOf({first, last}, NOW), none, `${first} ${last}`);
        }
    });

    it('asks from now at the latest, whatever the clock said last time', () => {
        const ahead = {first: TODAY.toISOString(), last: new Date(2026, 8, 30).toISOString()};

        assert.deepEqual(windowOf(ahead, NOW), {since: minus(NOW, OVERLAP), from: TODAY});
    });
});

describe('look', () => {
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

    const FOUND = [
        done('yesterday', new Date(2026, 8, 28, 23, 0)),
        done('midnight', TODAY),
        done('morning', new Date(2026, 8, 29, 9, 0)),
    ];

    it('keeps what was done from the start of the window on, and says how much was new', async () => {
        const {asked, source: github} = source('github.com', async () => FOUND);

        assert.equal(await look(github, NOW), 2);
        assert.deepEqual(asked, [minus(TODAY, OVERLAP)]);
        assert.deepEqual(
            activity('2000-01-01T00:00:00.000Z').map(({detail}) => detail),
            ['midnight', 'morning'],
        );
        assert.deepEqual(
            {...looked('github.com')},
            {first: TODAY.toISOString(), last: NOW.toISOString()},
        );
    });

    it('asks again from the last look, keeping each thing once', async () => {
        const later = new Date(2026, 8, 29, 14, 35);
        const {asked, source: github} = source('github.com', async () => [
            ...FOUND,
            done('afternoon', new Date(2026, 8, 29, 14, 32)),
        ]);

        assert.equal(await look(github, later), 1);
        assert.deepEqual(asked, [minus(NOW, OVERLAP)]);
        assert.deepEqual(
            {...looked('github.com')},
            {first: TODAY.toISOString(), last: later.toISOString()},
        );
        assert.equal(activity('2000-01-01T00:00:00.000Z').length, 3);
    });

    it('asks nothing of a module that cannot tell', async () => {
        const {source: jira} = source('https://acme.atlassian.net', async () => FOUND);

        delete jira.activity;
        assert.equal(await look(jira, NOW), 0);
        assert.equal(looked('https://acme.atlassian.net'), undefined);
    });

    it('leaves the last look where it was when the module throws', async () => {
        const kept = {...looked('github.com')};
        const {source: github} = source('github.com', async () => {
            throw new Error('GitHub answered 502');
        });

        await assert.rejects(look(github, new Date(2026, 8, 29, 15, 0)), /502/);
        assert.deepEqual({...looked('github.com')}, kept);
    });

    it('keeps nothing when it was called off while asking', async () => {
        const kept = {...looked('github.com')};
        const controller = new AbortController();
        const {source: github} = source('github.com', async () => {
            controller.abort();

            return [done('aborted', new Date(2026, 8, 29, 15, 0))];
        });

        assert.equal(await look(github, new Date(2026, 8, 29, 15, 5), controller.signal), 0);
        assert.deepEqual({...looked('github.com')}, kept);
        assert.equal(activity('2000-01-01T00:00:00.000Z').length, 3);
    });
});
