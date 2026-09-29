import React, {useCallback} from 'react';
import {
    ModulesContext,
    TintContext,
    useAutomatic,
    useJournal,
    useModules,
    useNow,
    useSettings,
} from '#/hooks';
import type {Journal as State} from '#/hooks/useJournal';
import type {Change} from '#/hooks/useModules';
import type {Preferences} from '#/hooks/useSettings';
import type {Module} from '#/modules/module';
import {ring} from '#/services/bell';
import type {View} from '#/services/journal';
import {toKey} from '#/utils';
import Journal from '#/views/Journal';
import Keys from '#/views/Keys';
import Modules from '#/views/Modules';
import Open from '#/views/Open';
import Search from '#/views/Search';
import Settings from '#/views/Settings';
import Standup from '#/views/Standup';

export type ViewProps = {
    journal: State;
    preferences: Preferences;
};

const VIEWS: Record<View, (props: ViewProps) => React.JSX.Element> = {
    journal: Journal,
    standup: Standup,
    search: Search,
    open: Open,
    keys: Keys,
    settings: Settings,
    modules: Modules,
};

/**
 * What the status row says when a module found a reference different: what
 * it now is if its status changed, else that it was retitled; a count for
 * several, so a busy poll does not scroll past.
 *
 * @param module
 * @param changes
 */
const changed = ({name, noun}: Module, changes: Change[]): string => {
    if (changes.length > 1) {
        return `${name} changed ${changes.length} ${noun}s`;
    }

    const [{key, status, restatus}] = changes;

    return restatus && status ? `${key} is now ${status}` : `${key} was retitled`;
};

/**
 * What the status row says when codi wrote down what you did.
 *
 * @param count how many entries were written or grown
 */
const written = (count: number): string =>
    count === 1
        ? 'Wrote down what you did in an entry'
        : `Wrote down what you did in ${count} entries`;

type Props = {
    /**
     * Pins today, for tests; otherwise it follows the clock.
     */
    today?: string;
    /**
     * What code is drawn on, from the terminal's answer; nothing without one.
     */
    tint?: string;
};

/**
 * One journal, several ways of looking at it. Only the current view is
 * mounted, so only its keyboard reader is listening.
 *
 * @param today
 * @param tint
 * @constructor
 */
const App = ({today, tint}: Props) => {
    const now = useNow();
    const journal = useJournal(today ?? toKey(now));
    const preferences = useSettings();
    const {dispatch, refresh} = journal;
    const {sound} = preferences.settings;
    const modules = useModules(
        preferences.settings,
        journal.revision,
        journal.state.view === 'modules',
        useCallback(
            (module, changes) => {
                dispatch({type: 'notice', text: changed(module, changes)});

                if (sound) {
                    ring();
                }
            },
            [dispatch, sound],
        ),
    );
    useAutomatic(
        preferences.settings,
        now,
        journal.state.mode.kind !== 'normal',
        useCallback(
            (count) => {
                refresh();
                dispatch({type: 'notice', text: written(count)});
            },
            [refresh, dispatch],
        ),
    );
    const Current = VIEWS[journal.state.view];

    return (
        <ModulesContext.Provider value={modules}>
            <TintContext.Provider value={tint}>
                <Current journal={journal} preferences={preferences} />
            </TintContext.Provider>
        </ModulesContext.Provider>
    );
};

export default App;
