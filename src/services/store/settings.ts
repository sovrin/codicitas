import {all, queries, run} from './query';

/**
 * Every stored setting, as stored. Values are JSON, so a number stays a
 * number; making sense of them is the settings service's job.
 */
export const loadSettings = (): Record<string, unknown> =>
    Object.fromEntries(
        all(queries.selectFrom('settings').select(['key', 'value'])).map(({key, value}) => {
            try {
                return [key, JSON.parse(value)];
            } catch {
                return [key, undefined];
            }
        }),
    );

/**
 *
 * @param key
 * @param value
 */
export const saveSetting = (key: string, value: unknown): void => {
    run(
        queries
            .insertInto('settings')
            .values({key, value: JSON.stringify(value)})
            .onConflict((conflict) =>
                conflict.column('key').doUpdateSet(({ref}) => ({value: ref('excluded.value')})),
            ),
    );
};
