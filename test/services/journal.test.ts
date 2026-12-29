import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
    count,
    type Entry,
    initial,
    type Intent,
    listDays,
    markOf,
    rank,
    reducer,
    spanOf,
    type State,
    stepDay,
    toggle,
} from '#/services/journal';

const ENTRIES: Entry[] = [
    {id: 1, time: '09:14', tag: 'todo', text: 'review the auth PR'},
    {
        id: 2,
        time: '10:02',
        tag: 'done',
        text: 'fixed the flaky login test\nroot cause was a shared mock',
    },
    {id: 3, time: '11:30', tag: 'blocked', text: 'waiting on staging creds'},
];

const opened = reducer(initial('2026-09-24'), {
    type: 'open',
    day: '2026-09-24',
    entries: ENTRIES,
    days: ['2026-09-24'],
});

const tag = (state: State) => state.mode.kind === 'compose' && state.mode.tag;
const target = (state: State) => state.mode.kind === 'move' && state.mode.target;
const due = (state: State) => state.mode.kind === 'due' && state.mode.target;

describe('reducer', () => {
    it('selects the newest entry when a day opens', () => {
        assert.equal(opened.index, 2);
    });

    it('keeps the selection inside the list', () => {
        assert.equal(reducer(opened, {type: 'move', delta: 10}).index, 2);
        assert.equal(reducer(opened, {type: 'move', delta: -10}).index, 0);
    });

    it('opens an empty prompt for a new entry', () => {
        const {mode} = reducer(opened, {type: 'compose.open'});

        assert.deepEqual(mode, {
            kind: 'compose',
            draft: {buffer: '', cursor: 0},
            tag: 'note',
            pick: 0,
        });
    });

    it('prefills the prompt when editing', () => {
        const {mode} = reducer(opened, {type: 'compose.open', index: 0});

        assert.deepEqual(mode, {
            kind: 'compose',
            draft: {buffer: 'review the auth PR', cursor: 18},
            tag: 'todo',
            index: 0,
            pick: 0,
        });
    });

    it('cycles tags in both directions, wrapping around', () => {
        const composing = reducer(opened, {type: 'compose.open'});
        const back = reducer(composing, {type: 'compose.tag', delta: -1});

        assert.equal(tag(back), 'meet');
        assert.equal(tag(reducer(back, {type: 'compose.tag', delta: 1})), 'note');
    });

    it('does not ask to delete from an empty day', () => {
        const empty = initial('2026-09-24');

        assert.equal(reducer(empty, {type: 'confirm.open'}), empty);
    });

    it('clamps the selection once entries are removed', () => {
        const next = reducer(opened, {
            type: 'entries',
            entries: ENTRIES.slice(0, 1),
            days: ['2026-09-24'],
        });

        assert.equal(next.index, 0);
        assert.equal(next.mode.kind, 'normal');
    });

    const strays: Intent[] = [
        {type: 'compose.draft', draft: {buffer: 'x', cursor: 1}},
        {type: 'compose.pick', delta: 1},
        {type: 'compose.tag', delta: 1},
        {type: 'move.step', delta: -1},
        {type: 'move.today'},
        {type: 'due.step', delta: 1},
        {type: 'due.today'},
        {type: 'due.clear'},
    ];

    for (const intent of strays) {
        it(`ignores ${intent.type} outside its mode`, () => {
            assert.equal(reducer(opened, intent), opened);
        });
    }
});

describe('views', () => {
    it('switches view, dropping whatever mode and notice there were', () => {
        const composing = reducer({...opened, notice: 'copied'}, {type: 'compose.open'});
        const next = reducer(composing, {type: 'view', view: 'standup'});

        assert.equal(next.view, 'standup');
        assert.equal(next.mode.kind, 'normal');
        assert.equal(next.notice, undefined);
    });

    it('opens a day in the journal, on the entry asked for', () => {
        const searching = reducer(opened, {type: 'view', view: 'search'});
        const next = reducer(searching, {
            type: 'open',
            day: '2026-09-20',
            entries: ENTRIES,
            days: [],
            index: 0,
        });

        assert.equal(next.view, 'journal');
        assert.equal(next.index, 0);
    });

    it('starts at the first result whenever the query changes', () => {
        const moved = reducer(opened, {type: 'found', delta: 5, total: 3});

        assert.equal(moved.found, 2);
        assert.equal(reducer(moved, {type: 'query', draft: {buffer: 'x', cursor: 1}}).found, 0);
    });
});

describe('listDays', () => {
    it('always offers today, newest first, without duplicates', () => {
        assert.deepEqual(listDays(['2026-09-20', '2026-09-24', '2026-09-22'], '2026-09-24'), [
            '2026-09-24',
            '2026-09-22',
            '2026-09-20',
        ]);
        assert.deepEqual(listDays([], '2026-09-24'), ['2026-09-24']);
    });
});

describe('stepDay', () => {
    const days = ['2026-09-24', '2026-09-22', '2026-09-20'];

    it('goes back in time on a positive step', () => {
        assert.equal(stepDay(days, '2026-09-24', 1), '2026-09-22');
        assert.equal(stepDay(days, '2026-09-22', -1), '2026-09-24');
    });

    it('stops at either end', () => {
        assert.equal(stepDay(days, '2026-09-20', 1), '2026-09-20');
        assert.equal(stepDay(days, '2026-09-24', -1), '2026-09-24');
    });

    it('steps from the newest day when the day is not listed', () => {
        assert.equal(stepDay(days, '2026-09-23', 1), '2026-09-22');
    });

    it('stays where it is when there are no days', () => {
        assert.equal(stepDay([], '2026-09-24', 1), '2026-09-24');
    });
});

describe('toggle', () => {
    it('ticks a todo off and back', () => {
        assert.equal(toggle(ENTRIES[0]).tag, 'done');
        assert.equal(toggle(toggle(ENTRIES[0])).tag, 'todo');
    });

    it('leaves other tags alone', () => {
        assert.equal(toggle(ENTRIES[2]), ENTRIES[2]);
    });
});

describe('count', () => {
    it('counts entries per tag', () => {
        assert.deepEqual(count(ENTRIES), {todo: 1, done: 1, blocked: 1});
    });
});

describe('moving', () => {
    it('has nothing to move on an empty day', () => {
        const empty = initial('2026-09-24');

        assert.equal(reducer(empty, {type: 'move.open'}), empty);
    });

    it('offers the day before, never past today, and today on t', () => {
        const moving = reducer(opened, {type: 'move.open'});

        assert.deepEqual(moving.mode, {kind: 'move', index: 2, target: '2026-09-23'});
        assert.equal(
            target(
                reducer(reducer(moving, {type: 'move.step', delta: 1}), {
                    type: 'move.step',
                    delta: 1,
                }),
            ),
            '2026-09-24',
        );
        assert.equal(target(reducer(moving, {type: 'move.step', delta: -7})), '2026-09-16');
        assert.equal(
            target(reducer(reducer(moving, {type: 'move.step', delta: -7}), {type: 'move.today'})),
            '2026-09-24',
        );
    });
});

describe('today', () => {
    it('moves on without leaving the day on screen', () => {
        const next = reducer(opened, {
            type: 'today',
            today: '2026-09-25',
            days: ['2026-09-25', '2026-09-24'],
        });

        assert.equal(next.today, '2026-09-25');
        assert.equal(next.day, '2026-09-24');
    });
});

describe('priority', () => {
    it('steps up and down, stopping at either end, mid when unset', () => {
        const todo: Entry = {id: 1, time: '09:00', tag: 'todo', text: 'x'};

        assert.equal(rank(todo, 1), 3);
        assert.equal(rank(todo, -1), 1);
        assert.equal(rank({...todo, priority: 4}, 1), 4);
        assert.equal(rank({...todo, priority: 1}, -1), 1);
    });

    it('marks urgent open todos only', () => {
        assert.equal(markOf({tag: 'todo', priority: 4}), '!! ');
        assert.equal(markOf({tag: 'todo', priority: 3}), '! ');
        assert.equal(markOf({tag: 'todo'}), '');
        assert.equal(markOf({tag: 'todo', priority: 1}), '');
        assert.equal(markOf({tag: 'done', priority: 4}), '');
    });
});

describe('due dates', () => {
    // a Thursday
    const today = '2026-09-24';

    it("chooses a todo's due date from where it stands, never before today", () => {
        const todo: Entry = {id: 1, time: '09:00', tag: 'todo', text: 'x'};
        const planned = reducer(opened, {type: 'due.open', entry: todo, day: today});

        assert.equal(due(planned), today);
        assert.equal(due(reducer(planned, {type: 'due.step', delta: -1})), today);
        assert.equal(due(reducer(planned, {type: 'due.step', delta: 7})), '2026-10-01');
        assert.equal(due(reducer(planned, {type: 'due.clear'})), undefined);

        const later = reducer(opened, {
            type: 'due.open',
            entry: {...todo, due: '2026-10-02'},
            day: today,
        });

        assert.equal(due(later), '2026-10-02');
        assert.equal(due(reducer(later, {type: 'due.today'})), today);
        assert.equal(
            due(reducer(reducer(later, {type: 'due.clear'}), {type: 'due.step', delta: 1})),
            '2026-09-25',
        );
    });
});

describe('spanOf', () => {
    it('says how long it took, only when it took any time', () => {
        assert.equal(spanOf({minutes: 95}), '1h 35m · ');
        assert.equal(spanOf({minutes: 0}), '');
        assert.equal(spanOf({}), '');
    });
});
