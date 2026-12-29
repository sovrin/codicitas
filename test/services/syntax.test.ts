import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
    prepare,
    resolveDue,
    splitDue,
    splitPrefixes,
    splitPriority,
    splitTag,
    splitTime,
} from '#/services/syntax';

// a Thursday
const TODAY = '2026-09-24';

describe('splitTag', () => {
    it('takes a tag by name, in any case', () => {
        assert.deepEqual(splitTag('/todo x'), {tag: 'todo', text: 'x'});
        assert.deepEqual(splitTag('/TIL x'), {tag: 'til', text: 'x'});
    });

    it('takes the start of exactly one tag', () => {
        assert.deepEqual(splitTag('/d x'), {tag: 'done', text: 'x'});
        assert.deepEqual(splitTag('/bl x'), {tag: 'blocked', text: 'x'});
        assert.deepEqual(splitTag('/to x'), {tag: 'todo', text: 'x'});
    });

    it('works across a line break', () => {
        assert.deepEqual(splitTag('/b\nwaiting on ops'), {tag: 'blocked', text: 'waiting on ops'});
    });

    it('leaves text that does not start with a tag alone', () => {
        for (const text of [
            '/t is ambiguous',
            '/etc/hosts was wrong',
            '/etc x',
            'fix /todo later',
        ]) {
            assert.deepEqual(splitTag(text), {text});
        }
    });
});

describe('prepare', () => {
    it('reads the tag off and keeps the first line indented', () => {
        assert.deepEqual(prepare('\n\n/d shipped\n', 'note'), {tag: 'done', text: 'shipped'});
        assert.deepEqual(prepare('\n  indented\n  more\n\n', 'note'), {
            tag: 'note',
            text: '  indented\n  more',
        });
    });

    it('gives nothing for text that is only a tag or blank', () => {
        assert.equal(prepare('/todo', 'note'), undefined);
        assert.equal(prepare(' \n \n', 'note'), undefined);
    });
});

describe('splitTime', () => {
    it('reads an @time at the start, in any of its shapes', () => {
        assert.deepEqual(splitTime('@10:30 fixed it'), {time: '10:30', text: 'fixed it'});
        assert.deepEqual(splitTime('@9:05 standup'), {time: '09:05', text: 'standup'});
        assert.deepEqual(splitTime('@1745 wrap up'), {time: '17:45', text: 'wrap up'});
    });

    it('reads a 12 hour time too, with or without minutes', () => {
        assert.deepEqual(splitTime('@10:30pm deploy'), {time: '22:30', text: 'deploy'});
        assert.deepEqual(splitTime('@9:05am standup'), {time: '09:05', text: 'standup'});
        assert.deepEqual(splitTime('@10pm wrap up'), {time: '22:00', text: 'wrap up'});
        assert.deepEqual(splitTime('@930p call'), {time: '21:30', text: 'call'});
        assert.deepEqual(splitTime('@10:30PM loud'), {time: '22:30', text: 'loud'});
    });

    it('knows midnight and noon', () => {
        assert.equal(splitTime('@12:15am x').time, '00:15');
        assert.equal(splitTime('@12pm x').time, '12:00');
        assert.equal(splitTime('@12am x').time, '00:00');
    });

    it('lets pm agree with a 24 hour time, but not am', () => {
        assert.equal(splitTime('@22:30pm x').time, '22:30');
        assert.deepEqual(splitTime('@22:30am x'), {text: '@22:30am x'});
        assert.deepEqual(splitTime('@13am x'), {text: '@13am x'});
        assert.deepEqual(splitTime('@0pm x'), {text: '@0pm x'});
    });

    it('does not take a bare hour, or a word after the time, for a time', () => {
        assert.deepEqual(splitTime('@10 things'), {text: '@10 things'});
        assert.deepEqual(splitTime('@10:30 pm review'), {time: '10:30', text: 'pm review'});
        assert.deepEqual(splitTime('@10:30pmx no'), {text: '@10:30pmx no'});
    });

    it('leaves what is not a time as text', () => {
        assert.deepEqual(splitTime('@25:00 nope'), {text: '@25:00 nope'});
        assert.deepEqual(splitTime('@ops ping'), {text: '@ops ping'});
        assert.deepEqual(splitTime('meet @10:30'), {text: 'meet @10:30'});
    });
});

describe('splitPrefixes', () => {
    it('takes a tag and a time in either order', () => {
        assert.deepEqual(splitPrefixes('/done @10:30 fixed it'), {
            tag: 'done',
            time: '10:30',
            text: 'fixed it',
        });
        assert.deepEqual(splitPrefixes('@10:30 /done fixed it'), {
            tag: 'done',
            time: '10:30',
            text: 'fixed it',
        });
    });

    it('keeps a colleague at the start as text, telling it from a time', () => {
        assert.deepEqual(splitPrefixes('@anna paired on #auth'), {
            tag: undefined,
            time: undefined,
            text: '@anna paired on #auth',
        });
        assert.deepEqual(splitPrefixes('@10:30 @anna paired'), {
            tag: undefined,
            time: '10:30',
            text: '@anna paired',
        });
    });

    it('takes each once', () => {
        assert.deepEqual(splitPrefixes('/done /todo x'), {
            tag: 'done',
            time: undefined,
            text: '/todo x',
        });
    });

    it('carries the time through prepare', () => {
        assert.deepEqual(prepare('@9:30 /todo ask ops', 'note'), {
            tag: 'todo',
            text: 'ask ops',
            time: '09:30',
        });
        assert.equal(prepare('@9:30', 'note'), undefined);
    });
});

describe('splitPriority', () => {
    it('names a priority by any unambiguous start', () => {
        assert.equal(splitPriority('!critical x').priority, 4);
        assert.equal(splitPriority('!c x').priority, 4);
        assert.equal(splitPriority('!H x').priority, 3);
        assert.equal(splitPriority('!m x').priority, 2);
        assert.equal(splitPriority('!low x').priority, 1);
        assert.deepEqual(splitPriority('!urgent x'), {text: '!urgent x'});
    });

    it('reads a !priority at the start only', () => {
        assert.deepEqual(splitPriority('!h review'), {priority: 3, text: 'review'});
        assert.deepEqual(splitPriority('wow! nice'), {text: 'wow! nice'});
        assert.deepEqual(splitPriority('!important note'), {text: '!important note'});
    });

    it('combines with a tag and a time, in any order', () => {
        assert.deepEqual(splitPrefixes('!c /todo @9:30 hotfix'), {
            tag: 'todo',
            time: '09:30',
            priority: 4,
            text: 'hotfix',
        });
        assert.deepEqual(prepare('/todo !l someday', 'note'), {
            tag: 'todo',
            text: 'someday',
            priority: 1,
        });
        assert.deepEqual(prepare('/todo plain', 'note'), {tag: 'todo', text: 'plain'});
    });
});

describe('splitDue', () => {
    it('takes a >day at the start, counted from today', () => {
        assert.deepEqual(splitDue('>fri send the report', TODAY), {
            due: '2026-09-25',
            text: 'send the report',
        });
        assert.deepEqual(splitDue('>2oct', TODAY), {due: '2026-10-02', text: ''});
    });

    it('leaves what names no day as text, a quote among them', () => {
        assert.deepEqual(splitDue('> quoted', TODAY), {text: '> quoted'});
        assert.deepEqual(splitDue('>=5 retries', TODAY), {text: '>=5 retries'});
        assert.deepEqual(splitDue('ship >fri', TODAY), {text: 'ship >fri'});
    });

    it('comes in any order with the other prefixes', () => {
        assert.deepEqual(splitPrefixes('>fri !h /todo @10:30 review', TODAY), {
            tag: 'todo',
            time: '10:30',
            priority: 3,
            due: '2026-09-25',
            text: 'review',
        });
        assert.deepEqual(prepare('/todo >tom call the bank', 'note', TODAY), {
            tag: 'todo',
            text: 'call the bank',
            due: '2026-09-25',
        });
        assert.equal('due' in prepare('/todo call the bank', 'note', TODAY), false);
    });
});

describe('+length', () => {
    it('reads minutes, hours, or both, in any order with the other prefixes', () => {
        assert.equal(splitPrefixes('+22m huddle').minutes, 22);
        assert.equal(splitPrefixes('+1h planning').minutes, 60);
        assert.equal(splitPrefixes('+1H30M pairing').minutes, 90);
        assert.deepEqual(splitPrefixes('+22m /meet @14:30 huddle with @anna'), {
            tag: 'meet',
            time: '14:30',
            minutes: 22,
            text: 'huddle with @anna',
        });
    });

    it('leaves what names no length as text', () => {
        for (const text of ['+1 on that', '+ 22m', '+22min', '+hm', '+', '+1000m x', 'x +22m']) {
            assert.deepEqual(splitPrefixes(text), {tag: undefined, time: undefined, text});
        }
    });

    it('keeps 0, so an edit can take a length away', () => {
        assert.deepEqual(prepare('+0m huddle', 'note'), {tag: 'note', text: 'huddle', minutes: 0});
        assert.equal('minutes' in prepare('huddle', 'note'), false);
        assert.equal(prepare('/meet +22m', 'note'), undefined);
    });
});

describe('resolveDue', () => {
    it('takes a weekday by its name or the start of it, next week on the day itself', () => {
        assert.equal(resolveDue('fri', TODAY), '2026-09-25');
        assert.equal(resolveDue('friday', TODAY), '2026-09-25');
        assert.equal(resolveDue('f', TODAY), '2026-09-25');
        assert.equal(resolveDue('FRI', TODAY), '2026-09-25');
        assert.equal(resolveDue('thu', TODAY), '2026-10-01');
        assert.equal(resolveDue('wed', TODAY), '2026-09-30');
        assert.equal(resolveDue('tu', TODAY), '2026-09-29');
    });

    it('takes today and tomorrow, but not a start that could be either', () => {
        assert.equal(resolveDue('today', TODAY), TODAY);
        assert.equal(resolveDue('tod', TODAY), TODAY);
        assert.equal(resolveDue('tom', TODAY), '2026-09-25');
        assert.equal(resolveDue('t', TODAY), undefined);
        assert.equal(resolveDue('to', TODAY), undefined);
        assert.equal(resolveDue('s', TODAY), undefined);
    });

    it('counts days and weeks from today', () => {
        assert.equal(resolveDue('0d', TODAY), TODAY);
        assert.equal(resolveDue('3d', TODAY), '2026-09-27');
        assert.equal(resolveDue('2w', TODAY), '2026-10-08');
    });

    it('takes a date in whichever year comes next, the month either side', () => {
        assert.equal(resolveDue('2oct', TODAY), '2026-10-02');
        assert.equal(resolveDue('oct2', TODAY), '2026-10-02');
        assert.equal(resolveDue('24sept', TODAY), TODAY);
        assert.equal(resolveDue('1sep', TODAY), '2027-09-01');
        assert.equal(resolveDue('29feb', TODAY), '2028-02-29');
        assert.equal(resolveDue('2026-10-02', TODAY), '2026-10-02');
        // starts like 12d, twelve days, but the rest of the word makes it a date
        assert.equal(resolveDue('12dec', TODAY), '2026-12-12');
    });

    it('names no day for what is not one', () => {
        for (const word of ['31feb', '2026-02-30', '2ma', 'soon', '=', '12', '', '1234d', '3d2']) {
            assert.equal(resolveDue(word, TODAY), undefined, word);
        }
    });
});
