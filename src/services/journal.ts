import {type Draft, draft} from './editor';
import {shiftDay, toDuration} from '#/utils';

export type Tag = 'note' | 'done' | 'todo' | 'blocked' | 'til' | 'meet';

export const TAGS: Tag[] = ['note', 'done', 'todo', 'blocked', 'til', 'meet'];

/**
 * 1 low, 2 mid, 3 high, 4 critical. Higher is more urgent, so sorting by it
 * puts what burns first.
 */
export type Priority = 1 | 2 | 3 | 4;

export const PRIORITIES: {value: Priority; name: string}[] = [
    {value: 1, name: 'low'},
    {value: 2, name: 'mid'},
    {value: 3, name: 'high'},
    {value: 4, name: 'critical'},
];

/**
 * What a todo without a priority counts as. Only a difference from it is
 * worth marking.
 */
export const MID: Priority = 2;

export type Entry = {
    id: number;
    /**
     * HH:MM, local.
     */
    time: string;
    tag: Tag;
    /**
     * May span several lines.
     */
    text: string;
    /**
     * Only set when chosen; a todo without one is mid.
     */
    priority?: Priority;
    /**
     * YYYY-MM-DD, the day a todo is due by. Only set when chosen.
     */
    due?: string;
    /**
     * How long it took, for a meeting or a call. Only set when given.
     */
    minutes?: number;
};

export type View = 'journal' | 'standup' | 'search' | 'open' | 'keys' | 'settings' | 'modules';

export type Mode =
    | {kind: 'normal'}
    /**
     * Writing a line. With an index it replaces that entry instead of adding
     * one, so editing is the same prompt prefilled.
     */
    | {
          kind: 'compose';
          draft: Draft;
          tag: Tag;
          index?: number;
          /**
           * Which completion is offered, when there is more than one. Back to
           * the first whenever the text changes.
           */
          pick: number;
      }
    | {kind: 'confirm'; index: number}
    /**
     * Choosing a day to move an entry to. Any calendar day up to today, not
     * only days with entries - moving is how a day gets its first one.
     */
    | {kind: 'move'; index: number; target: string}
    /**
     * Choosing the day a todo is due, or none. The todo is held rather than
     * pointed at, since the open todos choose from every day.
     */
    | {kind: 'due'; entry: Entry; day: string; target?: string};

export type State = {
    view: View;
    today: string;
    /**
     * The day on screen.
     */
    day: string;
    /**
     * Every day with entries, plus today, newest first.
     */
    days: string[];
    entries: Entry[];
    /**
     * The selected entry.
     */
    index: number;
    mode: Mode;
    /**
     * The search line. Kept when leaving the search, so coming back picks up
     * where it was.
     */
    query: Draft;
    /**
     * The selected search result.
     */
    found: number;
    /**
     * A one line message in place of the key hints, gone with the next key.
     */
    notice?: string;
};

export type Intent =
    | {type: 'view'; view: View}
    | {type: 'today'; today: string; days: string[]}
    | {type: 'open'; day: string; entries: Entry[]; days: string[]; index?: number}
    | {type: 'entries'; entries: Entry[]; days: string[]; index?: number}
    | {type: 'move'; delta: number}
    | {type: 'compose.open'; index?: number; tag?: Tag}
    | {type: 'compose.draft'; draft: Draft}
    | {type: 'compose.tag'; delta: number}
    | {type: 'compose.pick'; delta: number}
    | {type: 'confirm.open'}
    | {type: 'move.open'}
    | {type: 'move.step'; delta: number}
    | {type: 'move.today'}
    | {type: 'due.open'; entry: Entry; day: string}
    | {type: 'due.step'; delta: number}
    | {type: 'due.today'}
    | {type: 'due.clear'}
    | {type: 'close'}
    | {type: 'query'; draft: Draft}
    | {type: 'found'; delta: number; total: number}
    | {type: 'notice'; text?: string};

const clamp = (value: number, min: number, max: number): number =>
    Math.max(min, Math.min(max, value));

const wrap = (value: number, length: number): number => ((value % length) + length) % length;

/**
 *
 * @param today
 */
export const initial = (today: string): State => ({
    view: 'journal',
    today,
    day: today,
    days: [today],
    entries: [],
    index: 0,
    mode: {kind: 'normal'},
    query: draft(),
    found: 0,
});

/**
 *
 * @param state
 * @param intent
 */
export const reducer = (state: State, intent: Intent): State => {
    switch (intent.type) {
        case 'view':
            return {...state, view: intent.view, mode: {kind: 'normal'}, notice: undefined};

        case 'today':
            return {...state, today: intent.today, days: intent.days};

        case 'open':
            // the newest line is the one you are most likely to act on, unless
            // a search result named another
            return {
                ...state,
                view: 'journal',
                day: intent.day,
                days: intent.days,
                entries: intent.entries,
                index: clamp(
                    intent.index ?? intent.entries.length - 1,
                    0,
                    Math.max(0, intent.entries.length - 1),
                ),
                mode: {kind: 'normal'},
            };

        case 'entries':
            return {
                ...state,
                days: intent.days,
                entries: intent.entries,
                index: clamp(
                    intent.index ?? state.index,
                    0,
                    Math.max(0, intent.entries.length - 1),
                ),
                mode: {kind: 'normal'},
            };

        case 'move':
            return {
                ...state,
                index: clamp(state.index + intent.delta, 0, Math.max(0, state.entries.length - 1)),
            };

        case 'compose.open': {
            const entry = state.entries[intent.index];

            return {
                ...state,
                mode: entry
                    ? {
                          kind: 'compose',
                          draft: draft(entry.text),
                          tag: entry.tag,
                          index: intent.index,
                          pick: 0,
                      }
                    : {kind: 'compose', draft: draft(), tag: intent.tag ?? 'note', pick: 0},
            };
        }

        case 'compose.draft':
            if (state.mode.kind !== 'compose') {
                return state;
            }

            return {...state, mode: {...state.mode, draft: intent.draft, pick: 0}};

        case 'compose.pick':
            if (state.mode.kind !== 'compose') {
                return state;
            }

            return {...state, mode: {...state.mode, pick: state.mode.pick + intent.delta}};

        case 'compose.tag': {
            if (state.mode.kind !== 'compose') {
                return state;
            }

            const tag = TAGS[wrap(TAGS.indexOf(state.mode.tag) + intent.delta, TAGS.length)];

            return {...state, mode: {...state.mode, tag}};
        }

        case 'confirm.open':
            if (state.entries.length === 0) {
                return state;
            }

            return {...state, mode: {kind: 'confirm', index: state.index}};

        case 'move.open':
            if (state.entries.length === 0) {
                return state;
            }

            // most often it was yesterday's, written down this morning
            return {
                ...state,
                mode: {
                    kind: 'move',
                    index: state.index,
                    target: shiftDay(state.day, state.day > state.today ? 0 : -1),
                },
            };

        case 'move.step': {
            if (state.mode.kind !== 'move') {
                return state;
            }

            const target = shiftDay(state.mode.target, intent.delta);

            return {
                ...state,
                mode: {...state.mode, target: target > state.today ? state.today : target},
            };
        }

        case 'move.today':
            if (state.mode.kind !== 'move') {
                return state;
            }

            return {...state, mode: {...state.mode, target: state.today}};

        case 'due.open':
            // where it stands, or today for a todo that had no date yet
            return {
                ...state,
                mode: {
                    kind: 'due',
                    entry: intent.entry,
                    day: intent.day,
                    target: intent.entry.due ?? state.today,
                },
            };

        case 'due.step': {
            if (state.mode.kind !== 'due') {
                return state;
            }

            // a due date is set for what is ahead, so choosing stops at today
            const target = shiftDay(state.mode.target ?? state.today, intent.delta);

            return {
                ...state,
                mode: {...state.mode, target: target < state.today ? state.today : target},
            };
        }

        case 'due.today':
            if (state.mode.kind !== 'due') {
                return state;
            }

            return {...state, mode: {...state.mode, target: state.today}};

        case 'due.clear':
            if (state.mode.kind !== 'due') {
                return state;
            }

            return {...state, mode: {...state.mode, target: undefined}};

        case 'close':
            return {...state, mode: {kind: 'normal'}};

        case 'query':
            return {...state, query: intent.draft, found: 0};

        case 'found':
            return {
                ...state,
                found: clamp(state.found + intent.delta, 0, Math.max(0, intent.total - 1)),
            };

        case 'notice':
            return {...state, notice: intent.text};
    }
};

/**
 * The days offered in the sidebar. Today is always there, even before anything
 * was written, so there is somewhere to start.
 *
 * @param stored
 * @param today
 */
export const listDays = (stored: string[], today: string): string[] =>
    [...new Set([...stored, today])].toSorted().toReversed();

/**
 * The neighbouring day in the list. The list runs newest first, so a positive
 * delta goes back in time - which is what "previous" means everywhere else.
 *
 * @param days
 * @param day
 * @param delta
 */
export const stepDay = (days: string[], day: string, delta: number): string => {
    const index = days.indexOf(day);

    return days[clamp((index === -1 ? 0 : index) + delta, 0, days.length - 1)] ?? day;
};

/**
 * A todo becomes done and back again. Anything else is left alone, since
 * ticking off a note means nothing.
 *
 * @param entry
 */
export const toggle = (entry: Entry): Entry => {
    switch (entry.tag) {
        case 'todo':
            return {...entry, tag: 'done'};

        case 'done':
            return {...entry, tag: 'todo'};

        default:
            return entry;
    }
};

/**
 * A priority one step up or down, stopping at critical and low.
 *
 * @param entry
 * @param delta
 */
export const rank = ({priority = MID}: Entry, delta: number): Priority =>
    Math.max(1, Math.min(4, priority + delta)) as Priority;

/**
 * What goes in front of an open todo's text: !! for critical, ! for high,
 * nothing otherwise - low shows in its glyph instead.
 *
 * @param entry
 */
export const markOf = ({tag, priority = MID}: Pick<Entry, 'tag' | 'priority'>): string => {
    if (tag !== 'todo') {
        return '';
    }

    return priority === 4 ? '!! ' : priority === 3 ? '! ' : '';
};

/**
 * What goes in front of an entry's text for how long it took: "22m · ".
 *
 * @param entry
 */
export const spanOf = ({minutes}: Pick<Entry, 'minutes'>): string =>
    minutes ? `${toDuration(minutes)} · ` : '';

/**
 *
 * @param entries
 */
export const count = (entries: Entry[]): Partial<Record<Tag, number>> => {
    const counts: Partial<Record<Tag, number>> = {};

    for (const {tag} of entries) {
        counts[tag] = (counts[tag] ?? 0) + 1;
    }

    return counts;
};
