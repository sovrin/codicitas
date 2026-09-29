import {useEffect} from 'react';
import {Refused, type Source} from '#/modules/module';
import {look} from '#/services/activity';

/**
 * Often enough that what was done this morning is kept by lunch, seldom
 * enough to be no burden on the service asked.
 */
const EVERY = 5 * 60_000;

/**
 * Keeps what the account does in a module while codi is open: a look when
 * it opens or the module is set up anew, then one every so often. A sign in
 * turned down is not asked again until the setup changes; a service out of
 * reach is at the next look.
 *
 * @param source the module as set up, if it is
 * @param on whether activity is kept at all
 */
const useActivity = (source: Source | undefined, on: boolean): void => {
    useEffect(() => {
        if (!on || !source?.activity) {
            return undefined;
        }

        const controller = new AbortController();
        let busy = false;
        let refused = false;

        const run = async () => {
            if (busy || refused) {
                return;
            }

            busy = true;

            try {
                await look(source, new Date(), controller.signal);
            } catch (reason) {
                refused = reason instanceof Refused;
            } finally {
                busy = false;
            }
        };

        void run();

        const timer = setInterval(() => void run(), EVERY);

        return () => {
            controller.abort();
            clearInterval(timer);
        };
    }, [source, on]);
};

export default useActivity;
