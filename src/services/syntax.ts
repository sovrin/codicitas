import type {Parser} from 'unitas';
import {
    choice,
    left,
    map,
    optionalPermutation,
    refine,
    right,
    sequence,
    term,
} from 'unitas/combinators';
import {eof} from 'unitas/primitives';
import {abbreviation, char, groups, regex} from 'unitas/terminals';
import {dayOf, nextDate, nextWeekday, shiftDay, toKey} from '#/utils';
import {PRIORITIES, type Priority, type Tag, TAGS} from './journal';

/**
 * In the order Date counts them, Sunday first.
 */
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const MONTHS = [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
];

// due words: 3d and 2w, 2026-10-02, 2oct and oct2, today, tomorrow and the weekdays
const COUNT = groups(/(\d{1,3})([dw])/);
const DATE = groups(/(\d{4})-(\d{2})-(\d{2})/);
const DAY = map(regex(/\d{1,2}/), Number);
const MONTH = map(abbreviation(MONTHS, {minLength: 3}), (name) => MONTHS.indexOf(name));
const DAY_NAME = abbreviation(['today', 'tomorrow', ...WEEKDAYS]);

/**
 * A parser that takes the whole word, read as a day, so 12d and 12dec stay apart.
 *
 * @param parser
 * @param read
 */
const whole = <A>(parser: Parser<A>, read: (value: A) => string | undefined): Parser<string> =>
    refine(left(parser, eof), read);

/**
 * The day a name names, from today.
 *
 * @param name today, tomorrow or a weekday
 * @param today
 */
const namedDay = (name: string, today: string): string => {
    if (name === 'today') {
        return today;
    }

    if (name === 'tomorrow') {
        return shiftDay(today, 1);
    }

    return nextWeekday(WEEKDAYS.indexOf(name), today);
};

/**
 * The due words, counted from today.
 *
 * @param today
 */
const dueWord = (today: string): Parser<string> =>
    choice(
        whole(COUNT, ([count, unit]) => shiftDay(today, Number(count) * (unit === 'w' ? 7 : 1))),
        whole(DATE, ([year, month, day]) => dayOf(Number(year), Number(month) - 1, Number(day))),
        whole(sequence(DAY, MONTH), ([day, month]) => nextDate(day, month, today)),
        whole(sequence(MONTH, DAY), ([month, day]) => nextDate(day, month, today)),
        whole(DAY_NAME, (name) => namedDay(name, today)),
    );

/**
 * The day a word after > names, counted from today: >fri is the coming
 * Friday, a week ahead on a Friday, since today has a name of its own; >tom
 * tomorrow; >3d and >2w in three days and two weeks; >2oct and >oct2 the next
 * 2 October; >2026-10-02 that very day. A name may be cut short while it
 * stays the only one, so >f is Friday while >t stays text. Anything else
 * names no day.
 *
 * @param word
 * @param today
 */
export const resolveDue = (word: string, today: string = toKey()): string | undefined => {
    const result = dueWord(today)(word.toLowerCase());

    return result.ok ? result.value : undefined;
};

/**
 * Hours on a 24 hour clock, from what was typed: 10:30pm, 22:30 and even
 * 22:30pm mean the same, 12am is midnight, and what cannot be a time on the
 * clock it names - 13am, 25:00 - is not one.
 *
 * @param hours
 * @param suffix am or pm, when given
 */
const toHours = (hours: number, suffix: string | null): number | undefined => {
    if (suffix === null) {
        return hours <= 23 ? hours : undefined;
    }

    const isPm = suffix.toLowerCase().startsWith('p');

    if (hours >= 1 && hours <= 12) {
        return (hours % 12) + (isPm ? 12 : 0);
    }

    // written on a 24 hour clock and marked pm anyway: pm agrees, am does not
    return isPm && hours > 12 && hours <= 23 ? hours : undefined;
};

/**
 * The time a clock reading names, as hh:mm.
 *
 * @param reading the hour, its minutes and am or pm, as typed
 */
const toTime = ([hour, minutes, suffix]: (string | null)[]): string | undefined => {
    // a bare hour is too easily something else, @10 among them; it takes
    // minutes or an am/pm to be a time
    if (minutes === null && suffix === null) {
        return undefined;
    }

    const hours = toHours(Number(hour), suffix);

    if (hours === undefined || Number(minutes ?? 0) > 59) {
        return undefined;
    }

    return `${String(hours).padStart(2, '0')}:${minutes ?? '00'}`;
};

/**
 * The priority a name names.
 *
 * @param name
 */
const toPriority = (name: string): Priority =>
    PRIORITIES.find((priority) => priority.name === name).value;

// an hour, its minutes with or without a colon, and am or pm, up to the end of the word
const CLOCK = groups(/(\d{1,2}):?(\d{2})?([ap]m?)?(?=\s|$)/i);

// the prefixes, each a sigil and a word that ends at whitespace or the end of the text
const TAG = right(char('/'), term(abbreviation(TAGS, {ignoreCase: true})));
const TIME = right(char('@'), term(refine(CLOCK, toTime)));
const PRIORITY = right(
    char('!'),
    term(
        map(
            abbreviation(
                PRIORITIES.map(({name}) => name),
                {ignoreCase: true},
            ),
            toPriority,
        ),
    ),
);
// hours, minutes or both; a number without a unit is too easily something
// else, +1 among them, and stays text
const LENGTH = right(
    char('+'),
    term(
        map(
            groups(/(?=\d)(?:(\d{1,3})h)?(?:(\d{1,3})m)?(?=\s|$)/i),
            ([hours, minutes]) => Number(hours ?? 0) * 60 + Number(minutes ?? 0),
        ),
    ),
);
const due = (today: string) =>
    right(char('>'), term(refine(regex(/\S+/), (word) => resolveDue(word, today))));

/**
 * What a parser finds at the start of a text, if anything, and the text after it.
 *
 * @param parser
 * @param text
 */
const split = <T>(parser: Parser<T>, text: string): [T | null, string] => {
    const result = parser(text);

    return result.ok ? [result.value, text.slice(result.index)] : [null, text];
};

/**
 * "/todo call the bank" is a todo reading "call the bank". Anything that does
 * not name a tag is left as written, so a path like /etc/hosts survives. A tag
 * may be cut short while it stays the only one, so /d is done while /t stays
 * text, being todo or til.
 *
 * @param text
 */
export const splitTag = (text: string): {tag?: Tag; text: string} => {
    const [tag, after] = split(TAG, text);

    return tag ? {tag, text: after} : {text};
};

/**
 * "@10:30 fixed the login test" happened at 10:30, whenever it was written
 * down. Takes either clock - 10:30pm, 10pm, 22:30, 2230 - whichever one the
 * times are shown in; anything else is left as text.
 *
 * @param text
 */
export const splitTime = (text: string): {time?: string; text: string} => {
    const [time, after] = split(TIME, text);

    return time ? {time, text: after} : {text};
};

/**
 * "!high review the retry logic" is a todo that matters more than most. A name
 * may be cut short: !c, !h, !m, !l.
 *
 * @param text
 */
export const splitPriority = (text: string): {priority?: Priority; text: string} => {
    const [priority, after] = split(PRIORITY, text);

    return priority ? {priority, text: after} : {text};
};

/**
 * ">fri send the report" is a todo due by Friday. The day is counted from
 * today, whichever day the entry is written on, since that is when it was
 * said. What names no day - >= among them - is left as text.
 *
 * @param text
 * @param today
 */
export const splitDue = (text: string, today: string = toKey()): {due?: string; text: string} => {
    const [found, after] = split(due(today), text);

    return found ? {due: found, text: after} : {text};
};

type Prefixes = {
    tag?: Tag;
    time?: string;
    priority?: Priority;
    due?: string;
    /**
     * 0 when written as +0m, which takes a length away when editing.
     */
    minutes?: number;
    text: string;
};

/**
 * A /tag, an @time, a !priority, a >due date and a +length at the start, in
 * any order, each at most once, so a second /todo is where the text begins.
 *
 * @param text
 * @param today what a due date is counted from
 */
export const splitPrefixes = (text: string, today: string = toKey()): Prefixes => {
    const [{tag, time, priority, due: found, minutes}, after] = split(
        optionalPermutation({
            tag: TAG,
            time: TIME,
            priority: PRIORITY,
            due: due(today),
            minutes: LENGTH,
        }),
        text,
    );

    return {
        tag: tag ?? undefined,
        time: time ?? undefined,
        ...(priority ? {priority} : {}),
        ...(found ? {due: found} : {}),
        ...(minutes !== null ? {minutes} : {}),
        text: after,
    };
};

const FILTERS = optionalPermutation({tag: TAG, priority: PRIORITY});

/**
 * The /tag and !priority a search starts with, in either order. A time, a due
 * date or a length narrows no search, so there they are words to look for.
 *
 * @param text
 */
export const splitFilters = (text: string): {tag?: Tag; priority?: Priority; text: string} => {
    const [{tag, priority}, after] = split(FILTERS, text);

    return {tag: tag ?? undefined, ...(priority ? {priority} : {}), text: after};
};

/**
 * Turns what was typed into what gets stored, or nothing when there is nothing
 * to store. Blank lines around the text are a slip, but the first line's
 * indent and blank lines inside are meant.
 *
 * @param buffer
 * @param fallback the tag chosen when the text names none
 * @param today what a due date is counted from
 */
export const prepare = (
    buffer: string,
    fallback: Tag,
    today: string = toKey(),
): (Prefixes & {tag: Tag}) | undefined => {
    const {
        tag = fallback,
        time,
        priority,
        due: found,
        minutes,
        text,
    } = splitPrefixes(buffer.replace(/^\s*\n/, '').trimEnd(), today);

    if (text.trim().length === 0) {
        return undefined;
    }

    return {
        tag,
        text,
        ...(time ? {time} : {}),
        ...(priority ? {priority} : {}),
        ...(found ? {due: found} : {}),
        ...(minutes !== undefined ? {minutes} : {}),
    };
};
