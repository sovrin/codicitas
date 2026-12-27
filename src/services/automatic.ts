import type {Doing, Module} from '#/modules/module';
import {toClock, toKey} from '#/utils';
import type {Tag} from './journal';
import * as store from './store';
import type {Kept} from './store';

/**
 * How long a piece of work goes without anything new before what was done to
 * it is written down, so a morning of pushes becomes one entry, not twelve.
 */
export const QUIET = 30 * 60_000;

/**
 * What a module has to say about what was done to its references.
 */
export type Voice = Pick<Module, 'said' | 'workOf'>;

/**
 * The module that found what was kept under a scope, while it is set up; what
 * no module speaks for waits until one does.
 */
export type Voices = (scope: string) => Voice | undefined;

/**
 * A piece of work on one day, like a ticket together with the pull requests
 * that name it, as each module says what belongs to what.
 */
export type Work = {
    day: string;
    /**
     * What it is known by, as the journal writes it.
     */
    work: string;
    /**
     * What was done to it, in the order it was done.
     */
    done: Kept[];
};

const byTime = (one: Kept, other: Kept): number => one.at.localeCompare(other.at);

const idOf = ({scope, id}: Kept): string => `${scope}\n${id}`;

/**
 * Things done, as the pieces of work they belong to, each on the local day
 * it was done. What no module can put into words is left out.
 *
 * @param done in the order it was done
 * @param voices
 */
export const group = (done: Kept[], voices: Voices): Work[] => {
    const found = new Map<string, Work>();

    for (const one of done) {
        const voice = voices(one.scope);

        if (voice?.said) {
            const day = toKey(new Date(one.at));
            const work = voice.workOf?.(one) ?? one.reference;
            const at = `${day} ${work}`;
            const current = found.get(at) ?? {day, work, done: []};

            found.set(at, {...current, done: [...current.done, one]});
        }
    }

    return [...found.values()];
};

/**
 * What finishes a piece of work, or a part of it, so it is written down at
 * once rather than after a quiet while.
 */
const FINISHING = new Set<Doing>(['done', 'dropped', 'reviewed']);

/**
 * Whether a piece of work is ready to be written down: something finished
 * it, or nothing new has come for a while.
 *
 * @param work
 * @param now
 */
export const isSettled = ({done}: Work, now: Date): boolean =>
    done.some(({kind}) => FINISHING.has(kind)) ||
    now.getTime() - Date.parse(done.at(-1).at) >= QUIET;

/**
 * A, b and c.
 *
 * @param phrases
 */
const listed = (phrases: string[]): string =>
    phrases.length > 1
        ? `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)}`
        : (phrases[0] ?? '');

export type Composed = {
    tag: Tag;
    text: string;
    /**
     * When the last thing was done, on the local clock.
     */
    time: string;
};

/**
 * An entry for what was done to a piece of work, in the modules' words: each
 * reference once, in the order they were first worked on, like "pushed 3
 * commits to legacy#12 and moved ACME-4217 to In Review". Blocked when any of
 * them is held up, done when any is finished, a note otherwise. Undefined
 * while a module that found some of it cannot say it.
 *
 * @param done in the order it was done
 * @param voices
 */
export const compose = (done: Kept[], voices: Voices): Composed | undefined => {
    const references = [...new Map(done.map((one) => [`${one.scope}\n${one.reference}`, one]))];
    const said = references.map(([, {scope, reference}]) =>
        voices(scope)?.said?.(
            reference,
            done.filter((one) => one.scope === scope && one.reference === reference),
        ),
    );

    if (said.length === 0 || said.some((one) => !one)) {
        return undefined;
    }

    const tags = new Set(said.map(({tag}) => tag));

    return {
        tag: tags.has('blocked') ? 'blocked' : tags.has('done') ? 'done' : 'note',
        text: listed(said.map(({text}) => text)),
        time: toClock(new Date(done.at(-1).at)),
    };
};

/**
 * Whether an entry codi wrote is no longer as it wrote it.
 *
 * @param entry
 * @param record what codi wrote
 */
const isChanged = (entry: store.Stored, record: store.Automatic): boolean =>
    entry.day !== record.day ||
    entry.tag !== record.tag ||
    entry.text !== record.text ||
    entry.time !== record.time;

/**
 * Writes one piece of work down, or leaves it out, and says which. What you
 * wrote about it that day wins, by hand or by changing, moving or retiming
 * what codi wrote, and then nothing is written; otherwise what was done goes
 * into the entry codi wrote for it, or into one of codi's that mentions it,
 * or into a new one. Either way what was done is used, so it is never written
 * again. Whatever another codi used meanwhile is left to it.
 *
 * @param work
 * @param voices
 */
const settle = ({day, work, done}: Work, voices: Voices): boolean => {
    const open = new Set(store.unused().map(idOf));
    const fresh = done.filter((one) => open.has(idOf(one)));

    if (fresh.length === 0) {
        return false;
    }

    const references = [...new Set([work, ...fresh.map(({reference}) => reference)])];
    const own = store.automatic(day, work);
    const written = own && store.get(own.id);

    if ((written && isChanged(written, own)) || store.mentioning(day, references).length > 0) {
        store.use(fresh);

        return false;
    }

    const earlier = (written && own) ?? store.automaticMentioning(day, references);
    const entry = earlier && store.get(earlier.id);

    if (entry) {
        const composed = compose([...store.usedIn(entry.id), ...fresh].toSorted(byTime), voices);

        if (!composed) {
            return false;
        }

        store.update(entry.id, composed);
        store.saveAutomatic(entry.id, day, earlier.work, composed);
        store.use(fresh, entry.id);

        return true;
    }

    const composed = compose(fresh, voices);

    if (!composed) {
        return false;
    }

    const id = store.add(day, composed);

    store.saveAutomatic(id, day, work, composed);
    store.use(fresh, id);

    return true;
};

/**
 * Writes down every piece of work that is ready, from what the account did
 * and no entry says yet. How many entries were written or grown.
 *
 * @param now
 * @param voices
 */
export const write = (now: Date, voices: Voices): number => {
    let written = 0;

    for (const work of group(store.unused(), voices)) {
        if (isSettled(work, now) && store.atomically(() => settle(work, voices))) {
            written++;
        }
    }

    return written;
};
