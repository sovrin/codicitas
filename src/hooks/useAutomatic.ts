import {useEffect, useRef} from 'react';
import {MODULES} from '#/modules';
import type {Module} from '#/modules/module';
import {type Voices, write} from '#/services/automatic';
import type {Settings} from '#/services/settings';

/**
 * Every module turned on and set up, by the scope it keeps what it finds
 * under.
 *
 * @param settings
 */
const voicesOf = (settings: Settings): Voices => {
    const found = new Map<string, Module>(
        MODULES.flatMap((module) => {
            const source =
                settings[module.id as keyof Settings] === true
                    ? module.connect(settings)
                    : undefined;

            return source ? [[source.scope, module] as const] : [];
        }),
    );

    return (scope) => found.get(scope);
};

/**
 * Writes down, while codi is open, what the account did in Jira and GitHub
 * once each piece of work is ready, looking again as the clock moves on. Not
 * while the journal is halfway through something, like an edit of the very
 * entry that would grow; it goes on once that is done.
 *
 * @param settings whether automatic entries are written, and which modules
 * speak for what was kept
 * @param now
 * @param paused whether the journal is halfway through something
 * @param onWritten told how many entries were written or grown, when any were
 */
const useAutomatic = (
    settings: Settings,
    now: Date,
    paused: boolean,
    onWritten: (count: number) => void,
): void => {
    const told = useRef(onWritten);

    // read when something is written, so a new callback is not another look
    useEffect(() => {
        told.current = onWritten;
    });

    useEffect(() => {
        if (!settings.activity || paused) {
            return;
        }

        try {
            const count = write(now, voicesOf(settings));

            if (count > 0) {
                told.current(count);
            }
        } catch {
            // another codi holding the journal too long, or one that cannot
            // be written to: the next tick tries again
        }
    }, [settings, now, paused]);
};

export default useAutomatic;
