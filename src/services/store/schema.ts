import type {Doing} from '#/modules/module';
import type {Tag} from '../journal';
import type {Kind} from '../references';

/**
 * The tables as the last migration leaves them, for the queries to be checked
 * against. The migrations are what makes them so; change both together. Every
 * column is given on insert, defaults included: with strictNullChecks off,
 * Kysely cannot tell which may be left out.
 */
export type Schema = {
    entries: {
        id: number;
        day: string;
        time: string;
        /**
         * Not a Tag, since an older codi may have to read what a newer one wrote.
         */
        tag: string;
        text: string;
        priority: number | null;
        due: string | null;
        minutes: number | null;
        created_at: string;
        updated_at: string;
    };
    settings: {key: string; value: string};
    mentions: {entry_id: number; kind: Kind; name: string};
    titles: {
        scope: string;
        key: string;
        title: string | null;
        status: string | null;
        asked_at: string;
    };
    activity: {
        scope: string;
        id: string;
        at: string;
        kind: Doing;
        key: string;
        reference: string;
        title: string;
        detail: string | null;
        used: number;
        entry_id: number | null;
    };
    looks: {scope: string; first: string; at: string};
    automatic: {
        entry_id: number;
        day: string;
        work: string;
        tag: Tag;
        text: string;
        time: string;
    };
};
