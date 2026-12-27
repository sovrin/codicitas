import type {DatabaseSync} from 'node:sqlite';
import {mentionsIn} from '../references';

/**
 * Writes down who and what an entry mentions. The text stays what counts;
 * this is an index of it, rebuilt whenever the text changes.
 *
 * @param db
 * @param id
 * @param text
 */
export const index = (db: DatabaseSync, id: number, text: string): void => {
    db.prepare('DELETE FROM mentions WHERE entry_id = ?').run(id);

    const insert = db.prepare('INSERT INTO mentions (entry_id, kind, name) VALUES (?, ?, ?)');

    for (const {kind, name} of mentionsIn(text)) {
        insert.run(id, kind, name);
    }
};
