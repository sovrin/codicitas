import React from 'react';
import {Text} from 'ink';
import {DUE_STYLE} from './tags';
import {type Due, leadOf} from '#/services/due';
import type {Priority} from '#/services/journal';

type Props = {
    /**
     * The !! or ! of an urgent todo.
     */
    mark: string;
    due?: Due;
    priority?: Priority;
    /**
     * How long it took: "22m · ".
     */
    span?: string;
};

/**
 * What an open todo's text starts with: its priority's mark in yellow, then
 * its due date in the colour of how it stands; then, for any entry, how long
 * it took, dimmed.
 *
 * @param mark
 * @param due
 * @param priority
 * @param span
 * @constructor
 */
const Lead = ({mark, due, priority, span}: Props) => (
    <>
        {mark && (
            <Text color="yellow" bold={priority === 4}>
                {mark}
            </Text>
        )}
        {due && (
            <Text color={DUE_STYLE[due.urgency].color} dimColor={DUE_STYLE[due.urgency].dim}>
                {leadOf(due)}
            </Text>
        )}
        {span && <Text dimColor>{span}</Text>}
    </>
);

export default Lead;
