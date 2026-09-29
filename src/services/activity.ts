import type {Source} from '#/modules/module';
import {fromKey, toKey} from '#/utils';
import * as store from './store';

const MINUTE = 60_000;

const DAY = 24 * 60 * MINUTE;

/**
 * How far back a look after codi was closed reaches at most, so a journal
 * picked up again after a holiday does not ask for all of it.
 */
export const REACH = 7 * DAY;

/**
 * GitHub's search takes a while to see what changed, so each look asks from
 * a little before the last one ended; what is found twice is kept once.
 */
export const OVERLAP = 10 * MINUTE;

export type Window = {
    /**
     * What changed since then is asked about.
     */
    since: Date;
    /**
     * What was done to it from then on is kept, however long before the
     * last look: a commit made yesterday may only have been pushed now. The
     * start of the first look's day, so turning this on does not bring in
     * the days before it.
     */
    from: Date;
};

const dayOf = (at: number): Date => fromKey(toKey(new Date(at)));

/**
 * What a look asks about: since the last look, or since the start of today
 * for a first one, and never further back than REACH.
 *
 * @param looked when the scope was first and last looked at, if ever
 * @param now
 */
export const windowOf = (looked: store.Looked | undefined, now: Date): Window => {
    const last = looked ? Date.parse(looked.last) : Number.NaN;
    const first = looked ? Date.parse(looked.first) : Number.NaN;

    if (Number.isNaN(last) || Number.isNaN(first)) {
        const today = dayOf(now.getTime());

        return {since: new Date(today.getTime() - OVERLAP), from: today};
    }

    const reach = now.getTime() - REACH;
    const since = Math.min(now.getTime(), Math.max(last, reach));

    return {
        since: new Date(since - OVERLAP),
        from: new Date(Math.max(first, dayOf(reach).getTime())),
    };
};

/**
 * Asks a module what the account did since it was last asked, and keeps it.
 * How many things were new; none for a module that cannot tell. Throws as
 * the module does, and then leaves the last look where it was, so the next
 * one asks again.
 *
 * @param source
 * @param now
 * @param signal
 */
export const look = async (source: Source, now: Date, signal?: AbortSignal): Promise<number> => {
    if (!source.activity) {
        return 0;
    }

    const {since, from} = windowOf(store.looked(source.scope), now);
    const found = await source.activity(since, signal);

    if (signal?.aborted) {
        return 0;
    }

    const start = from.toISOString();
    const added = store.saveActivity(
        source.scope,
        found.filter(({at}) => at >= start),
    );

    store.saveLook(source.scope, start, now.toISOString());

    return added;
};
