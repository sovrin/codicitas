import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {afterEach, beforeEach, describe, it} from 'node:test';
import github from '#/modules/github';
import jira from '#/modules/jira';
import type {Activity, Doing} from '#/modules/module';
import {compose, group, isSettled, QUIET, type Voices, write} from '#/services/automatic';
import * as store from '#/services/store';
import type {Kept} from '#/services/store';

const TODAY = '2026-09-29';

const YESTERDAY = '2026-09-28';

const GITHUB = 'github.com';

const JIRA = 'https://acme.atlassian.net';

/**
 * The real modules, as the scopes they keep what they find under.
 *
 * @param scope
 */
const voices: Voices = (scope) => ({[GITHUB]: github, [JIRA]: jira})[scope];

/**
 * As if Jira were turned off.
 *
 * @param scope
 */
const githubOnly: Voices = (scope) => (scope === GITHUB ? github : undefined);

/**
 * As if Jira could not put what it found into words.
 *
 * @param scope
 */
const mute: Voices = (scope) => (scope === JIRA ? {workOf: jira.workOf} : github);

/**
 * An instant on the local clock, as the days and times of entries are, so the
 * tests hold in any time zone.
 *
 * @param hours
 * @param minutes
 * @param day of September 2026
 */
const at = (hours: number, minutes: number, day = 29): string =>
    new Date(2026, 8, day, hours, minutes).toISOString();

const when = (hours: number, minutes: number, day = 29): Date =>
    new Date(2026, 8, day, hours, minutes);

let made = 0;

/**
 * Something done to a pull request, legacy#12 unless told otherwise.
 *
 * @param kind
 * @param moment
 * @param more
 */
const pull = (kind: Doing, moment: string, more: Partial<Activity> = {}): Kept => ({
    scope: GITHUB,
    id: `pull/${(made += 1)}`,
    at: moment,
    kind,
    key: 'sovrin/sonotas#12',
    reference: 'legacy#12',
    title: 'Fix login',
    ...more,
});

/**
 * Something done to a ticket, ACME-4217 unless told otherwise.
 *
 * @param kind
 * @param moment
 * @param more
 */
const ticket = (kind: Doing, moment: string, more: Partial<Activity> = {}): Kept => ({
    scope: JIRA,
    id: `ticket/${(made += 1)}`,
    at: moment,
    kind,
    key: 'ACME-4217',
    reference: 'ACME-4217',
    title: 'Login times out',
    ...more,
});

/**
 * Keeps what was done as the modules would, each under its scope.
 *
 * @param done
 */
const keep = (...done: Kept[]): void => {
    for (const scope of new Set(done.map((one) => one.scope))) {
        store.saveActivity(
            scope,
            done.filter((one) => one.scope === scope),
        );
    }
};

const day = (key: string) => store.load(key).map(({tag, text, time}) => ({tag, text, time}));

const texts = (key: string) => store.load(key).map(({text}) => text);

describe('automatic entries', () => {
    describe('group', () => {
        it('keeps a ticket and the pull requests that name it in their title together', () => {
            const moved = ticket('moved', at(9, 0), {detail: 'In Progress'});
            const opened = pull('opened', at(9, 30), {title: 'ACME-4217 fix login'});
            const alone = pull('opened', at(10, 0), {
                key: 'sovrin/sonotas#13',
                reference: 'legacy#13',
                title: 'Bump the linter',
            });
            const pushed = pull('committed', at(10, 30), {title: 'ACME-4217 fix login'});

            assert.deepEqual(group([moved, opened, alone, pushed], voices), [
                {day: TODAY, work: 'ACME-4217', done: [moved, opened, pushed]},
                {day: TODAY, work: 'legacy#13', done: [alone]},
            ]);
        });

        it('puts a pull request under the first ticket its title names, even without its own', () => {
            const opened = pull('opened', at(9, 0), {title: 'ACME-7 and ACME-8: one fix'});

            assert.deepEqual(group([opened], voices), [
                {day: TODAY, work: 'ACME-7', done: [opened]},
            ]);
        });

        it('leaves a ticket in backticks out, as code', () => {
            const opened = pull('opened', at(9, 0), {title: 'rename `ACME-7` constant'});

            assert.deepEqual(group([opened], voices), [
                {day: TODAY, work: 'legacy#12', done: [opened]},
            ]);
        });

        it('splits a pull request by what its title named when each thing was done', () => {
            const opened = pull('opened', at(9, 0), {title: 'WIP fix login'});
            const pushed = pull('committed', at(10, 0), {title: 'ACME-4217 fix login'});

            assert.deepEqual(group([opened, pushed], voices), [
                {day: TODAY, work: 'legacy#12', done: [opened]},
                {day: TODAY, work: 'ACME-4217', done: [pushed]},
            ]);
        });

        it('splits the same work by the local day it was done on', () => {
            const late = pull('committed', at(23, 59, 28));
            const early = pull('committed', at(0, 0, 29));
            const later = pull('committed', at(0, 1, 29));

            assert.deepEqual(group([late, early, later], voices), [
                {day: YESTERDAY, work: 'legacy#12', done: [late]},
                {day: TODAY, work: 'legacy#12', done: [early, later]},
            ]);
        });

        it('leaves out what no module can put into words', () => {
            const moved = ticket('moved', at(9, 0), {detail: 'In Progress'});
            const opened = pull('opened', at(9, 30), {title: 'ACME-4217 fix login'});

            assert.deepEqual(group([moved, opened], githubOnly), [
                {day: TODAY, work: 'ACME-4217', done: [opened]},
            ]);
            assert.deepEqual(group([moved, opened], mute), [
                {day: TODAY, work: 'ACME-4217', done: [opened]},
            ]);
            assert.deepEqual(
                group([moved, opened], () => undefined),
                [],
            );
        });

        it('makes nothing of nothing', () => {
            assert.deepEqual(group([], voices), []);
        });
    });

    describe('isSettled', () => {
        const pushed = pull('committed', at(9, 0));
        const quiet = new Date(Date.parse(pushed.at) + QUIET);

        it('waits half an hour after the last thing done, to the millisecond', () => {
            const work = {day: TODAY, work: 'legacy#12', done: [pushed]};

            assert.equal(QUIET, 30 * 60_000);
            assert.equal(isSettled(work, new Date(quiet.getTime() - 1)), false);
            assert.equal(isSettled(work, quiet), true);
        });

        it('counts from the last thing, not the first', () => {
            const work = {
                day: TODAY,
                work: 'legacy#12',
                done: [pushed, pull('committed', at(9, 20))],
            };

            assert.equal(isSettled(work, quiet), false);
            assert.equal(isSettled(work, when(9, 50)), true);
        });

        for (const kind of ['done', 'dropped', 'reviewed'] as const) {
            it(`writes down at once what was ${kind}`, () => {
                const work = {day: TODAY, work: 'legacy#12', done: [pushed, pull(kind, at(9, 1))]};

                assert.equal(isSettled(work, when(9, 1)), true);
            });
        }

        for (const kind of ['opened', 'committed', 'moved'] as const) {
            it(`waits on what was only ${kind}`, () => {
                const work = {day: TODAY, work: 'legacy#12', done: [pull(kind, at(9, 0))]};

                assert.equal(isSettled(work, when(9, 1)), false);
            });
        }
    });

    describe('compose', () => {
        const cases: [string, Kept[], string][] = [
            ['merged', [pull('opened', at(9, 0)), pull('done', at(9, 5))], 'merged legacy#12'],
            [
                'approved and merged',
                [pull('reviewed', at(9, 0), {detail: 'approved'}), pull('done', at(9, 5))],
                'approved and merged legacy#12',
            ],
            [
                'merged after the last review asked for changes',
                [
                    pull('reviewed', at(9, 0), {detail: 'approved'}),
                    pull('reviewed', at(9, 1), {detail: 'changes requested'}),
                    pull('done', at(9, 5)),
                ],
                'merged legacy#12',
            ],
            [
                'closed',
                [pull('opened', at(9, 0)), pull('dropped', at(9, 5))],
                'closed legacy#12 without merging',
            ],
            [
                'opened, over pushed',
                [pull('opened', at(9, 0)), pull('committed', at(9, 5))],
                'opened legacy#12',
            ],
            ['one commit', [pull('committed', at(9, 0))], 'pushed a commit to legacy#12'],
            [
                'commits',
                [
                    pull('committed', at(9, 0)),
                    pull('committed', at(9, 1)),
                    pull('committed', at(9, 2)),
                ],
                'pushed 3 commits to legacy#12',
            ],
            [
                'pushed, over a review',
                [pull('committed', at(9, 0)), pull('reviewed', at(9, 1), {detail: 'approved'})],
                'pushed a commit to legacy#12',
            ],
            ['approved', [pull('reviewed', at(9, 0), {detail: 'approved'})], 'approved legacy#12'],
            [
                'asked for changes',
                [pull('reviewed', at(9, 0), {detail: 'changes requested'})],
                'asked for changes on legacy#12',
            ],
            [
                'commented',
                [pull('reviewed', at(9, 0), {detail: 'commented'})],
                'reviewed legacy#12',
            ],
            [
                'the last review',
                [
                    pull('reviewed', at(9, 0), {detail: 'changes requested'}),
                    pull('reviewed', at(9, 1), {detail: 'approved'}),
                ],
                'approved legacy#12',
            ],
            ['written up', [ticket('opened', at(9, 0))], 'wrote up ACME-4217'],
            [
                'moved',
                [ticket('moved', at(9, 0), {detail: 'In Progress'})],
                'moved ACME-4217 to In Progress',
            ],
            [
                'moved, where it went last',
                [
                    ticket('moved', at(9, 0), {detail: 'In Progress'}),
                    ticket('moved', at(9, 5), {detail: 'In Review'}),
                ],
                'moved ACME-4217 to In Review',
            ],
            [
                'moved to done',
                [ticket('done', at(9, 0), {detail: 'Done'})],
                'moved ACME-4217 to Done',
            ],
            [
                'written up and moved',
                [ticket('opened', at(9, 0)), ticket('moved', at(9, 5), {detail: 'In Progress'})],
                'wrote up ACME-4217 and moved it to In Progress',
            ],
        ];

        for (const [name, done, text] of cases) {
            it(`says ${name}`, () => {
                assert.equal(compose(done, voices).text, text);
            });
        }

        it('joins each reference once, in the order first worked on: a, b and c', () => {
            const other = {key: 'sovrin/sonotas#13', reference: 'legacy#13', title: 'ACME-4217 b'};
            const done = [
                pull('committed', at(9, 0), {title: 'ACME-4217 a'}),
                ticket('moved', at(9, 1), {detail: 'In Review'}),
                pull('committed', at(9, 2), {title: 'ACME-4217 a'}),
                pull('opened', at(9, 3), other),
            ];

            assert.equal(
                compose(done, voices).text,
                'pushed 2 commits to legacy#12, moved ACME-4217 to In Review and opened legacy#13',
            );
            assert.equal(
                compose(done.slice(0, 2), voices).text,
                'pushed a commit to legacy#12 and moved ACME-4217 to In Review',
            );
        });

        it('says when on the local clock the last thing was done', () => {
            assert.equal(
                compose([pull('committed', at(0, 0)), pull('committed', at(9, 7))], voices).time,
                '09:07',
            );
            assert.equal(compose([pull('committed', at(23, 59, 30))], voices).time, '23:59');
        });

        const tags: [string, Kept[], string][] = [
            ['note while it goes on', [pull('committed', at(9, 0))], 'note'],
            [
                'note for a ticket moved on',
                [ticket('moved', at(9, 0), {detail: 'In Review'})],
                'note',
            ],
            ['note for a ticket written up', [ticket('opened', at(9, 0))], 'note'],
            ['done once merged', [pull('committed', at(9, 0)), pull('done', at(9, 1))], 'done'],
            ['done once the ticket is', [ticket('done', at(9, 0), {detail: 'Done'})], 'done'],
            [
                'note for a ticket moved on after it was done',
                [
                    ticket('done', at(9, 0), {detail: 'Done'}),
                    ticket('moved', at(9, 1), {detail: 'Reopened'}),
                ],
                'note',
            ],
            [
                'done for only reviews',
                [pull('reviewed', at(9, 0), {detail: 'changes requested'})],
                'done',
            ],
            [
                'note for a review beside a push',
                [pull('reviewed', at(9, 0), {detail: 'approved'}), pull('committed', at(9, 1))],
                'note',
            ],
            ['note for a pull request closed', [pull('dropped', at(9, 0))], 'note'],
            [
                'done when any part is: a ticket moved on and a pull request merged',
                [
                    ticket('moved', at(9, 0), {detail: 'In Review'}),
                    pull('done', at(9, 1), {title: 'ACME-4217'}),
                ],
                'done',
            ],
            [
                'done for a ticket moved on beside a review',
                [
                    ticket('moved', at(9, 0), {detail: 'In Review'}),
                    pull('reviewed', at(9, 1), {title: 'ACME-4217', detail: 'approved'}),
                ],
                'done',
            ],
            [
                'blocked while the ticket is',
                [ticket('moved', at(9, 0), {detail: 'Blocked'}), pull('committed', at(9, 1))],
                'blocked',
            ],
            [
                'blocked for any status saying so',
                [ticket('moved', at(9, 0), {detail: 'waiting, BLOCKED by ops'})],
                'blocked',
            ],
            [
                'blocked over a merge',
                [ticket('moved', at(9, 0), {detail: 'Blocked'}), pull('done', at(9, 1))],
                'blocked',
            ],
            [
                'no longer blocked once moved on',
                [
                    ticket('moved', at(9, 0), {detail: 'Blocked'}),
                    ticket('moved', at(9, 1), {detail: 'In Progress'}),
                ],
                'note',
            ],
        ];

        for (const [name, done, tag] of tags) {
            it(`tags ${name}`, () => {
                assert.equal(compose(done, voices).tag, tag);
            });
        }

        it('says nothing while a module that found some of it cannot say it', () => {
            const done = [ticket('moved', at(9, 0), {detail: 'In Review'}), pull('done', at(9, 1))];

            assert.equal(compose(done, githubOnly), undefined);
            assert.equal(
                compose(done, () => undefined),
                undefined,
            );
            assert.equal(compose([], voices), undefined);
            assert.deepEqual(compose(done.slice(1), githubOnly), {
                tag: 'done',
                text: 'merged legacy#12',
                time: '09:01',
            });
        });

        it('says each reference in the words of the module that found it', () => {
            const said: [string, Kept[]][] = [];
            const listening: Voices = (scope) => ({
                said: (reference, done) => {
                    said.push([reference, done as Kept[]]);

                    return {text: `${scope}: ${reference}`, tag: 'note'};
                },
            });
            const one = pull('committed', at(9, 0));
            const two = ticket('moved', at(9, 1), {detail: 'In Review'});
            const three = pull('committed', at(9, 2));

            assert.equal(
                compose([one, two, three], listening).text,
                `${GITHUB}: legacy#12 and ${JIRA}: ACME-4217`,
            );
            assert.deepEqual(said, [
                ['legacy#12', [one, three]],
                ['ACME-4217', [two]],
            ]);
        });
    });

    describe('write', () => {
        let root: string;

        beforeEach(() => {
            root = mkdtempSync(join(tmpdir(), 'codicitas-'));
            process.env.CODICITAS_DIR = root;
        });

        afterEach(() => {
            store.close();
            delete process.env.CODICITAS_DIR;
            rmSync(root, {recursive: true, force: true});
        });

        it('writes an entry for work gone quiet, on its day, and uses what it was written from', () => {
            keep(
                ticket('moved', at(9, 0), {detail: 'In Progress'}),
                pull('opened', at(9, 10), {title: 'ACME-4217 fix login'}),
                pull('committed', at(9, 20), {title: 'ACME-4217 fix login'}),
            );

            assert.equal(write(when(9, 50), voices), 1);
            assert.deepEqual(day(TODAY), [
                {
                    tag: 'note',
                    text: 'moved ACME-4217 to In Progress and opened legacy#12',
                    time: '09:20',
                },
            ]);

            const [{id}] = store.load(TODAY);

            assert.deepEqual(store.unused(), []);
            assert.equal(store.usedIn(id).length, 3);
            assert.deepEqual(store.automatic(TODAY, 'ACME-4217'), {
                id,
                day: TODAY,
                work: 'ACME-4217',
                tag: 'note',
                text: 'moved ACME-4217 to In Progress and opened legacy#12',
                time: '09:20',
            });
            // as codi wrote it, it is not one of yours
            assert.deepEqual(store.mentioning(TODAY, ['acme-4217', 'LEGACY#12']), []);
        });

        it('writes nothing for work still going on, until it goes quiet', () => {
            keep(pull('committed', at(9, 0)), pull('committed', at(9, 20)));

            assert.equal(write(when(9, 49), voices), 0);
            assert.deepEqual(day(TODAY), []);
            assert.equal(store.unused().length, 2);

            assert.equal(write(when(9, 50), voices), 1);
            assert.deepEqual(day(TODAY), [
                {tag: 'note', text: 'pushed 2 commits to legacy#12', time: '09:20'},
            ]);
        });

        it('writes only what is ready, one entry for each piece of work', () => {
            keep(
                pull('committed', at(9, 0)),
                pull('done', at(9, 5), {
                    key: 'sovrin/sonotas#13',
                    reference: 'legacy#13',
                    title: 'Bump',
                }),
                ticket('opened', at(9, 10), {key: 'ACME-9', reference: 'ACME-9', title: 'Later'}),
            );

            assert.equal(write(when(9, 15), voices), 1);
            assert.deepEqual(day(TODAY), [{tag: 'done', text: 'merged legacy#13', time: '09:05'}]);

            assert.equal(write(when(9, 40), voices), 2);
            assert.deepEqual(texts(TODAY), [
                'pushed a commit to legacy#12',
                'merged legacy#13',
                'wrote up ACME-9',
            ]);
        });

        it('grows its own note into a done entry once the work is finished', () => {
            keep(
                ticket('moved', at(9, 0), {detail: 'In Progress'}),
                pull('opened', at(9, 10), {title: 'ACME-4217 fix login'}),
            );
            assert.equal(write(when(9, 40), voices), 1);

            const [{id}] = store.load(TODAY);

            keep(
                pull('reviewed', at(11, 0), {title: 'ACME-4217 fix login', detail: 'approved'}),
                pull('done', at(11, 5), {title: 'ACME-4217 fix login'}),
                ticket('done', at(11, 6), {detail: 'Done'}),
            );

            const text = 'moved ACME-4217 to Done and approved and merged legacy#12';

            assert.equal(write(when(11, 6), voices), 1);
            assert.deepEqual(store.load(TODAY), [{id, tag: 'done', text, time: '11:06'}]);
            assert.equal(store.usedIn(id).length, 5);
            assert.deepEqual(store.automatic(TODAY, 'ACME-4217'), {
                id,
                day: TODAY,
                work: 'ACME-4217',
                tag: 'done',
                text,
                time: '11:06',
            });
        });

        it('keeps growing the entry as it now reads', () => {
            keep(pull('committed', at(9, 0)));
            assert.equal(write(when(9, 30), voices), 1);
            keep(pull('committed', at(10, 0)));
            assert.equal(write(when(10, 30), voices), 1);
            assert.deepEqual(day(TODAY), [
                {tag: 'note', text: 'pushed 2 commits to legacy#12', time: '10:00'},
            ]);
            keep(pull('done', at(11, 0)));
            assert.equal(write(when(11, 0), voices), 1);

            assert.deepEqual(day(TODAY), [{tag: 'done', text: 'merged legacy#12', time: '11:00'}]);
        });

        it('grows its own entry no more once you wrote about the work by hand', () => {
            keep(pull('opened', at(9, 0), {title: 'ACME-4217 fix login'}));
            assert.equal(write(when(9, 30), voices), 1);

            const [{id}] = store.load(TODAY);
            const hand = store.add(TODAY, {
                time: '10:00',
                tag: 'note',
                text: 'paired on ACME-4217',
            });

            keep(pull('done', at(11, 0), {title: 'ACME-4217 fix login'}));
            assert.equal(write(when(11, 0), voices), 0);
            assert.equal(store.get(id).text, 'opened legacy#12');
            assert.equal(store.usedIn(id).length, 1);
            assert.deepEqual(store.unused(), []);

            store.remove(hand);
        });

        it('grows its own entry no more once you changed it, whatever it mentions now', () => {
            keep(pull('opened', at(9, 0)));
            assert.equal(write(when(9, 30), voices), 1);

            const [{id}] = store.load(TODAY);

            store.update(id, {tag: 'note', text: 'started on the login fix'});
            keep(pull('done', at(11, 0)));
            assert.equal(write(when(11, 0), voices), 0);
            assert.equal(store.get(id).text, 'started on the login fix');
            assert.equal(store.load(TODAY).length, 1);
        });

        it('grows the entry of a pull request once its title names a ticket, under its first name', () => {
            keep(pull('opened', at(9, 0), {title: 'WIP fix login'}));
            assert.equal(write(when(9, 30), voices), 1);

            const [{id}] = store.load(TODAY);

            keep(
                pull('committed', at(10, 0), {title: 'ACME-1 fix login'}),
                ticket('moved', at(10, 5), {
                    key: 'ACME-1',
                    reference: 'ACME-1',
                    detail: 'In Review',
                }),
            );

            assert.equal(write(when(10, 35), voices), 1);
            assert.deepEqual(store.load(TODAY), [
                {
                    id,
                    tag: 'note',
                    text: 'opened legacy#12 and moved ACME-1 to In Review',
                    time: '10:05',
                },
            ]);
            assert.equal(store.automatic(TODAY, 'legacy#12').id, id);
            assert.equal(store.automatic(TODAY, 'legacy#12').work, 'legacy#12');
            assert.equal(store.automatic(TODAY, 'ACME-1'), undefined);

            // and on, found by the ticket it now mentions
            keep(ticket('done', at(11, 0), {key: 'ACME-1', reference: 'ACME-1', detail: 'Done'}));

            assert.equal(write(when(11, 0), voices), 1);
            assert.deepEqual(day(TODAY), [
                {tag: 'done', text: 'opened legacy#12 and moved ACME-1 to Done', time: '11:00'},
            ]);
        });

        it('writes a retitled pull request into one entry when it is all found at once', () => {
            keep(
                pull('opened', at(9, 0), {title: 'WIP fix login'}),
                pull('committed', at(10, 0), {title: 'ACME-4217 fix login'}),
                ticket('moved', at(10, 5), {detail: 'In Review'}),
            );

            assert.equal(write(when(11, 0), voices), 2);
            assert.deepEqual(texts(TODAY), ['opened legacy#12 and moved ACME-4217 to In Review']);
            assert.deepEqual(store.unused(), []);
        });

        const changes: [string, (id: number) => void][] = [
            [
                'its text',
                (id) => store.update(id, {tag: 'note', text: 'opened legacy#12, the hard part'}),
            ],
            ['its tag', (id) => store.update(id, {tag: 'todo', text: 'opened legacy#12'})],
            [
                'its time',
                (id) => store.update(id, {tag: 'note', text: 'opened legacy#12', time: '08:00'}),
            ],
            ['its day', (id) => store.move(id, YESTERDAY)],
        ];

        for (const [name, change] of changes) {
            it(`leaves an entry alone once you changed ${name}, using what is new`, () => {
                keep(pull('opened', at(9, 0)));
                assert.equal(write(when(9, 30), voices), 1);

                const [{id}] = store.load(TODAY);
                const before = store.get(id);

                change(id);

                const changed = store.get(id);

                keep(pull('done', at(10, 0)));

                assert.equal(write(when(10, 0), voices), 0);
                assert.deepEqual(store.get(id), changed);
                assert.notDeepEqual(changed, before);
                assert.equal(store.load(TODAY).length, name === 'its day' ? 0 : 1);
                assert.deepEqual(store.unused(), []);
                // what is new is left out, not said to be in it
                assert.equal(store.usedIn(id).length, 1);
            });
        }

        it('does not grow an entry of its own by another name once you changed it', () => {
            keep(pull('opened', at(9, 0), {title: 'WIP fix login'}));
            write(when(9, 30), voices);

            const [{id}] = store.load(TODAY);

            store.update(id, {tag: 'note', text: 'opened legacy#12, finally'});
            keep(pull('committed', at(10, 0), {title: 'ACME-4217 fix login'}));

            assert.equal(write(when(10, 30), voices), 0);
            assert.deepEqual(texts(TODAY), ['opened legacy#12, finally']);
            assert.deepEqual(store.unused(), []);
        });

        it('writes nothing where you wrote about the work yourself that day', () => {
            const own = store.add(TODAY, {
                time: '08:30',
                tag: 'todo',
                text: 'look into acme login, ACME-4217',
            });

            keep(
                ticket('moved', at(9, 0), {detail: 'In Progress'}),
                pull('opened', at(9, 10), {title: 'ACME-4217 fix login'}),
            );

            assert.equal(write(when(9, 40), voices), 0);
            assert.deepEqual(
                store.load(TODAY).map(({id}) => id),
                [own],
            );
            assert.deepEqual(store.unused(), []);
            assert.deepEqual(store.usedIn(own), []);
            assert.equal(store.automatic(TODAY, 'ACME-4217'), undefined);

            // nor for what comes later that day, while your entry says it
            keep(pull('done', at(12, 0), {title: 'ACME-4217 fix login'}));
            assert.equal(write(when(12, 0), voices), 0);
            assert.deepEqual(
                store.load(TODAY).map(({id}) => id),
                [own],
            );
        });

        it('knows your entry by any reference of the work, in any case', () => {
            store.add(TODAY, {time: '08:30', tag: 'note', text: 'pairing on LEGACY#12'});
            keep(pull('opened', at(9, 10), {title: 'ACME-4217 fix login'}));

            assert.equal(write(when(9, 40), voices), 0);
            assert.equal(store.load(TODAY).length, 1);
        });

        it('writes all the same where your entry is from another day, or has the ticket as code', () => {
            store.add(YESTERDAY, {time: '17:00', tag: 'note', text: 'ACME-4217 tomorrow'});
            store.add(TODAY, {time: '08:00', tag: 'note', text: 'the `ACME-4217` constant'});
            keep(ticket('moved', at(9, 0), {detail: 'In Progress'}));

            assert.equal(write(when(9, 30), voices), 1);
            assert.equal(store.load(TODAY).length, 2);
        });

        it('does not bring back an entry you deleted, but writes one for what is new', () => {
            keep(pull('opened', at(9, 0)), pull('committed', at(9, 5)));
            assert.equal(write(when(9, 35), voices), 1);

            const [{id}] = store.load(TODAY);

            store.remove(id);

            assert.equal(write(when(9, 40), voices), 0);
            assert.deepEqual(day(TODAY), []);
            assert.deepEqual(store.unused(), []);

            keep(pull('done', at(10, 0)));

            assert.equal(write(when(10, 0), voices), 1);
            assert.deepEqual(day(TODAY), [{tag: 'done', text: 'merged legacy#12', time: '10:00'}]);
        });

        it('catches up on a day gone by, writing to that day', () => {
            keep(pull('committed', at(17, 0, 28)), pull('committed', at(9, 0)));

            assert.equal(write(when(9, 30), voices), 2);
            assert.deepEqual(day(YESTERDAY), [
                {tag: 'note', text: 'pushed a commit to legacy#12', time: '17:00'},
            ]);
            assert.deepEqual(day(TODAY), [
                {tag: 'note', text: 'pushed a commit to legacy#12', time: '09:00'},
            ]);
        });

        it('grows the entry of its own day only, not the one of the day before', () => {
            keep(pull('committed', at(17, 0, 28)));
            write(when(18, 0, 28), voices);
            keep(pull('done', at(9, 0)));

            assert.equal(write(when(9, 0), voices), 1);
            assert.deepEqual(day(YESTERDAY), [
                {tag: 'note', text: 'pushed a commit to legacy#12', time: '17:00'},
            ]);
            assert.deepEqual(day(TODAY), [{tag: 'done', text: 'merged legacy#12', time: '09:00'}]);
        });

        it('leaves what no module speaks for unused, until one does', () => {
            keep(ticket('moved', at(9, 0), {detail: 'In Progress'}), pull('committed', at(9, 5)));

            assert.equal(write(when(10, 0), githubOnly), 1);
            assert.deepEqual(texts(TODAY), ['pushed a commit to legacy#12']);
            assert.deepEqual(
                store.unused().map(({reference}) => reference),
                ['ACME-4217'],
            );
            assert.equal(
                write(when(11, 0), () => undefined),
                0,
            );
            assert.equal(store.unused().length, 1);

            assert.equal(write(when(11, 0), voices), 1);
            assert.deepEqual(texts(TODAY), [
                'moved ACME-4217 to In Progress',
                'pushed a commit to legacy#12',
            ]);
            assert.deepEqual(store.unused(), []);
        });

        it('waits to grow an entry while a module that wrote part of it is off', () => {
            keep(
                ticket('moved', at(9, 0), {detail: 'In Progress'}),
                pull('committed', at(9, 5), {title: 'ACME-4217 fix'}),
            );
            write(when(9, 35), voices);
            keep(pull('done', at(10, 0), {title: 'ACME-4217 fix'}));

            assert.equal(write(when(10, 0), githubOnly), 0);
            assert.deepEqual(texts(TODAY), [
                'moved ACME-4217 to In Progress and pushed a commit to legacy#12',
            ]);
            assert.equal(store.unused().length, 1);

            assert.equal(write(when(10, 1), voices), 1);
            assert.deepEqual(day(TODAY), [
                {
                    tag: 'done',
                    text: 'moved ACME-4217 to In Progress and merged legacy#12',
                    time: '10:00',
                },
            ]);
        });

        it('writes nothing of what another codi used between looking and writing', () => {
            keep(pull('committed', at(9, 0)), pull('done', at(9, 5)));

            // the other codi, on its own connection, once this one has grouped
            let others = 0;
            const racing: Voices = (scope) => ({
                ...voices(scope),
                workOf: (done) => {
                    others++;

                    const other = new DatabaseSync(store.path());

                    other.exec('UPDATE activity SET used = 1');
                    other.close();

                    return github.workOf(done);
                },
            });

            assert.equal(write(when(10, 0), racing), 0);
            assert.equal(others, 2);
            assert.deepEqual(store.days(), []);
            assert.deepEqual(store.unused(), []);
        });

        it('writes only what another codi left, into one entry', () => {
            const first = pull('committed', at(9, 0));

            keep(first, pull('committed', at(9, 5)));

            let raced = false;
            const racing: Voices = (scope) => ({
                ...voices(scope),
                workOf: (done) => {
                    if (!raced) {
                        raced = true;

                        const other = new DatabaseSync(store.path());

                        other.prepare('UPDATE activity SET used = 1 WHERE id = ?').run(first.id);
                        other.close();
                    }

                    return github.workOf(done);
                },
            });

            assert.equal(write(when(10, 0), racing), 1);
            assert.deepEqual(texts(TODAY), ['pushed a commit to legacy#12']);
            assert.equal(store.usedIn(store.load(TODAY)[0].id).length, 1);
        });

        it('writes the same once, however often it runs', () => {
            const done = [
                ticket('opened', at(9, 0)),
                pull('committed', at(9, 5), {title: 'ACME-4217 fix'}),
                pull('done', at(9, 6), {key: 'o/r#2', reference: 'other#2', title: 'Bump'}),
            ];

            keep(...done);
            assert.equal(write(when(10, 0), voices), 2);

            const once = store.load(TODAY);

            assert.equal(write(when(10, 0), voices), 0);
            assert.equal(write(when(23, 0), voices), 0);
            // the same things found again are kept once, and stay used
            keep(...done);
            assert.equal(write(when(23, 0), voices), 0);
            assert.deepEqual(store.load(TODAY), once);
            assert.deepEqual(
                once.map(({text}) => text),
                ['wrote up ACME-4217 and pushed a commit to legacy#12', 'merged other#2'],
            );
        });

        it('writes nothing where nothing was done', () => {
            assert.equal(write(when(9, 0), voices), 0);
            assert.deepEqual(store.days(), []);
        });
    });
});
