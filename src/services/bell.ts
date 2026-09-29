/**
 * Rings the terminal's bell, which is as small a sound as there is and the
 * one the user already chose for it: a beep, a flash of the tab, or nothing.
 * It moves no cursor, so it can be written between two frames.
 */
export const ring = (): void => {
    process.stdout.write('\x07');
};
