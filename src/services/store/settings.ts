import {db} from './database';

/**
 * Every stored setting, as stored. Values are JSON, so a number stays a
 * number; making sense of them is the settings service's job.
 */
export const loadSettings = (): Record<string, unknown> =>
    Object.fromEntries(
        (
            db().prepare('SELECT key, value FROM settings').all() as {key: string; value: string}[]
        ).map(({key, value}) => {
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
    db()
        .prepare(
            'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        )
        .run(key, JSON.stringify(value));
};
