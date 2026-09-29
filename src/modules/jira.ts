import {definer} from '#/services/definition';
import {isTicket} from '#/services/references';
import {masked, toKey} from '#/utils';
import {
    type Activity,
    type Answer,
    type Check,
    type Doing,
    type Module,
    Refused,
    type Said,
    type Settled,
} from './module';
import {template} from './templates';

/**
 * Where tickets are looked up. Jira Cloud signs in with an email address and
 * an API token; Jira Server and Data Center with a personal access token
 * alone, which is what an empty email means.
 */
export type Jira = {
    /**
     * The site, like https://acme.atlassian.net, without a trailing slash.
     */
    site: string;
    email: string;
    token: string;
};

/**
 * Asking about one ticket should not hold up the others for long.
 */
const TIMEOUT = 10_000;

/**
 * The site as typed, made into something to send requests to: https unless
 * said otherwise, and no trailing slash to double up.
 *
 * @param site
 */
export const toSite = (site: string): string => {
    const trimmed = site.trim().replace(/\/+$/, '');

    if (!trimmed) {
        return '';
    }

    return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
};

type Options = {
    site: string;
    email: string;
    token: string;
};

/**
 * Jira as set up, or undefined while it is not: a site and a token are the
 * least it takes. The token falls back to JIRA_API_TOKEN, the variable other
 * Jira tools read, for keeping it out of the journal.
 *
 * @param settings
 * @param env
 */
export const jiraOf = (
    {site, email, token}: Options,
    env: NodeJS.ProcessEnv = process.env,
): Jira | undefined => {
    const url = toSite(site);
    const secret = token.trim() || env.JIRA_API_TOKEN?.trim() || '';

    return url && secret ? {site: url, email: email.trim(), token: secret} : undefined;
};

const authorization = ({email, token}: Jira): string =>
    email ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` : `Bearer ${token}`;

/**
 * Asks Jira's API, signed in. A sign in turned down throws Refused, whatever
 * else went wrong an Error; a ticket that is not there is left to the caller.
 *
 * @param jira
 * @param path like /rest/api/2/myself
 * @param signal
 * @param request
 */
const get = async (
    jira: Jira,
    path: string,
    signal: AbortSignal | undefined,
    request: typeof fetch,
): Promise<Response> => {
    const response = await request(`${jira.site}${path}`, {
        headers: {
            Accept: 'application/json',
            Authorization: authorization(jira),
        },
        signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)])
            : AbortSignal.timeout(TIMEOUT),
    });

    if (response.status === 401 || response.status === 403) {
        throw new Refused(`Jira answered ${response.status}`);
    }

    if (!response.ok && response.status !== 404) {
        throw new Error(`Jira answered ${response.status}`);
    }

    return response;
};

/**
 * Resolutions that say the work was not done but given up on, as Jira and
 * its usual workflows name them.
 */
const DROPPED = new Set([
    "won't do",
    "won't fix",
    'wont do',
    'wontfix',
    'duplicate',
    'cannot reproduce',
    "can't reproduce",
    'declined',
    'rejected',
    'invalid',
    'obsolete',
    'incomplete',
    'abandoned',
    'not a bug',
]);

type Fields = {
    summary?: unknown;
    status?: {statusCategory?: {key?: unknown}};
    resolution?: {name?: unknown} | null;
};

/**
 * How a ticket stands, in a word: open until its status is one of the done
 * ones, and then done - or dropped, when it was resolved as not to be done.
 *
 * @param fields
 */
export const statusOf = ({status, resolution}: Fields): 'open' | 'done' | 'dropped' => {
    if (status?.statusCategory?.key !== 'done') {
        return 'open';
    }

    const name = typeof resolution?.name === 'string' ? resolution.name : '';

    return DROPPED.has(name.trim().toLowerCase().replaceAll('’', "'")) ? 'dropped' : 'done';
};

/**
 * A ticket's title and how it stands, or null when Jira has no such ticket -
 * or none this account may see, which Jira does not tell apart. Anything that
 * looks like a ticket is asked about, so UTF-8 simply comes back null.
 *
 * @param jira
 * @param key
 * @param signal
 * @param request fetch, or a stand-in for tests
 */
export const lookup = async (
    jira: Jira,
    key: string,
    signal?: AbortSignal,
    request: typeof fetch = fetch,
): Promise<Answer | null> => {
    const response = await get(
        jira,
        `/rest/api/2/issue/${encodeURIComponent(key)}?fields=summary,status,resolution`,
        signal,
        request,
    );

    if (response.status === 404) {
        return null;
    }

    const {fields} = (await response.json()) as {fields?: Fields};

    return typeof fields?.summary === 'string' && fields.summary.trim()
        ? {title: fields.summary.trim(), status: statusOf(fields)}
        : null;
};

/**
 * Who the sign in belongs to: the account Jira says it is, on Cloud and on
 * Server alike. A site that is not a Jira has no such thing to say.
 *
 * @param jira
 * @param signal
 * @param request fetch, or a stand-in for tests
 */
export const check = async (
    jira: Jira,
    signal?: AbortSignal,
    request: typeof fetch = fetch,
): Promise<Check> => {
    const response = await get(jira, '/rest/api/2/myself', signal, request);
    const found = response.ok
        ? ((await response.json().catch(() => ({}))) as Record<string, unknown>)
        : {};
    const account = [found.displayName, found.name, found.emailAddress].find(
        (name) => typeof name === 'string' && name.trim(),
    );

    if (typeof account !== 'string') {
        throw new Error(`${jira.site} did not answer as Jira does`);
    }

    return {account: account.trim(), unseen: []};
};

const DAY = 24 * 60 * 60 * 1000;

/**
 * An account as Jira names one: by account id on Cloud, by name and key on
 * Server and Data Center.
 */
type Person = {accountId?: unknown; name?: unknown; key?: unknown};

/**
 * Whether two accounts are one, by whatever both are named by.
 *
 * @param one
 * @param other
 */
const isSame = (one: Person | undefined, other: Person): boolean =>
    !!one &&
    (['accountId', 'key', 'name'] as const).some(
        (field) => typeof one[field] === 'string' && one[field] === other[field],
    );

type History = {
    id?: unknown;
    created?: unknown;
    author?: Person;
    items?: {field?: unknown; toString?: unknown}[];
};

type Issue = {
    key?: unknown;
    fields?: Fields & {
        summary?: unknown;
        created?: unknown;
        reporter?: Person | null;
        status?: {name?: unknown; statusCategory?: {key?: unknown}};
    };
    changelog?: {histories?: History[]};
};

/**
 * A moment as Jira writes it, 2026-09-29T10:15:30.000+0200, as an ISO
 * instant; undefined for anything else. The offset gains its colon, without
 * which it is not one the standard knows.
 *
 * @param text
 */
const toInstant = (text: unknown): string | undefined => {
    const date =
        typeof text === 'string' ? new Date(text.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) : null;

    return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined;
};

/**
 * What one ticket says the account did to it: wrote it, or moved it on,
 * each move by the status it went to. A move to the status the ticket is
 * still in, when that one finished it, is what finished it.
 *
 * @param issue
 * @param me the account
 */
const doneTo = ({key, fields, changelog}: Issue, me: Person): Activity[] => {
    const title = typeof fields?.summary === 'string' ? fields.summary.trim() : '';

    if (typeof key !== 'string' || !title) {
        return [];
    }

    const found: Activity[] = [];
    const now = fields.status?.name;
    const standing = statusOf(fields);
    const created = toInstant(fields.created);

    if (created && fields.reporter && isSame(fields.reporter, me)) {
        found.push({id: `${key}/created`, at: created, kind: 'opened', key, reference: key, title});
    }

    for (const {id, created: when, author, items = []} of changelog?.histories ?? []) {
        const at = toInstant(when);
        // toString is the field Jira names it, and every object's method
        // where Jira left it out
        const moved = items.find(
            (item) => item.field === 'status' && typeof item.toString === 'string',
        );

        if (
            at &&
            moved &&
            isSame(author, me) &&
            (typeof id === 'string' || typeof id === 'number')
        ) {
            const to = moved.toString as string;

            found.push({
                id: `${key}/${id}`,
                at,
                kind: to === now && standing !== 'open' ? standing : 'moved',
                key,
                reference: key,
                title,
                detail: to,
            });
        }
    }

    return found;
};

/**
 * A page of a search: Cloud's says where the next one starts by a token,
 * Server's and Data Center's by how many there are.
 */
type Page = {
    issues?: Issue[];
    nextPageToken?: unknown;
    isLast?: unknown;
    startAt?: unknown;
    total?: unknown;
};

const PAGE = 50;

/**
 * How many pages of a search are read at most, so a look after a long while
 * cannot go on asking.
 */
const PAGES = 10;

/**
 * What the account did to tickets it wrote or moved on since a moment, however
 * long ago it did each thing. Jira reads the dates in a query in the
 * account's own time zone, which need not be this one, so the query reaches
 * back a day further than asked.
 *
 * Jira Cloud searches at /search/jql, Server and Data Center only at /search.
 *
 * @param jira
 * @param since
 * @param signal
 * @param request fetch, or a stand-in for tests
 */
export const activity = async (
    jira: Jira,
    since: Date,
    signal?: AbortSignal,
    request: typeof fetch = fetch,
): Promise<Activity[]> => {
    const myself = await get(jira, '/rest/api/2/myself', signal, request);
    const me = (myself.ok ? await myself.json().catch(() => ({})) : {}) as Person;

    // with no one to tell the account's doing by, a look would find nothing
    // and be taken for a quiet day
    if (!(['accountId', 'key', 'name'] as const).some((field) => typeof me[field] === 'string')) {
        throw new Error(`${jira.site} did not answer as Jira does`);
    }

    const day = toKey(new Date(since.getTime() - DAY));
    const query = {
        jql: `status CHANGED BY currentUser() AFTER "${day}" OR (reporter = currentUser() AND created >= "${day}") ORDER BY updated DESC`,
        fields: 'summary,status,resolution,created,reporter',
        expand: 'changelog',
        maxResults: String(PAGE),
    };
    const ask = (path: string, next: Record<string, string>) =>
        get(jira, `${path}?${new URLSearchParams({...query, ...next})}`, signal, request);
    const issues: Issue[] = [];
    let path = '/rest/api/2/search/jql';
    let response = await ask(path, {});

    if (response.status === 404) {
        path = '/rest/api/2/search';
        response = await ask(path, {});
    }

    for (let page = 1; ; page++) {
        // each page is asked for once the one before says where it starts
        // oxlint-disable-next-line no-await-in-loop
        const found = (await response.json().catch(() => ({}))) as Page;

        if (!response.ok || !Array.isArray(found.issues)) {
            throw new Error(`${jira.site} did not answer as Jira does`);
        }

        issues.push(...found.issues);

        const start = (typeof found.startAt === 'number' ? found.startAt : 0) + found.issues.length;
        const next =
            typeof found.nextPageToken === 'string' && found.isLast !== true
                ? {nextPageToken: found.nextPageToken}
                : typeof found.total === 'number' && start < found.total && found.issues.length > 0
                  ? {startAt: String(start)}
                  : undefined;

        if (!next || page >= PAGES) {
            break;
        }

        // oxlint-disable-next-line no-await-in-loop
        response = await ask(path, next);
    }

    return issues.flatMap((issue) => doneTo(issue, me));
};

const MOVES = new Set<Doing>(['moved', 'done', 'dropped']);

/**
 * What was done to a ticket: written up, moved on to where it went last, or
 * both. Done once that last move finished it, blocked while it went to a
 * status that says so, as the usual workflows name theirs.
 *
 * @param reference
 * @param done
 */
export const said = (reference: string, done: Activity[]): Said => {
    const move = done.findLast(({kind}) => MOVES.has(kind));
    const to = move?.detail ?? 'another status';
    const text = done.some(({kind}) => kind === 'opened')
        ? move
            ? `wrote up ${reference} and moved it to ${to}`
            : `wrote up ${reference}`
        : `moved ${reference} to ${to}`;

    return {
        text,
        tag: move && /block/i.test(to) ? 'blocked' : move?.kind === 'done' ? 'done' : 'note',
    };
};

/**
 * An open ticket is looked at again after a day, one that is done after a
 * week. A title kept from before tickets had a status is asked for again at
 * once, for its status.
 *
 * @param answer
 */
const fresh = (answer: Answer | null): number =>
    answer === null
        ? 7 * DAY
        : answer.status === undefined
          ? 0
          : answer.status === 'open'
            ? DAY
            : 7 * DAY;

const SETTLED: Record<string, Settled> = {done: 'done', dropped: 'dropped'};

export type JiraSettings = {
    /**
     * Whether tickets are looked up at all.
     */
    jira: boolean;
    /**
     * The Jira tickets are looked up in; empty leaves them as written.
     */
    jiraSite: string;
    /**
     * The account a Jira Cloud API token belongs to. Empty on Jira Server and
     * Data Center, where a personal access token is enough.
     */
    jiraEmail: string;
    jiraToken: string;
    /**
     * How a ticket's title is written on screen and in the copied standup;
     * empty for the defaults.
     */
    jiraTitleTemplate: string;
    jiraCopyTemplate: string;
};

/**
 * A ticket as the templates' previews show one.
 */
const EXAMPLE = {
    ref: 'ACME-4217',
    title: 'Download times out',
    link: 'https://acme.atlassian.net/browse/ACME-4217',
};

const define = definer<JiraSettings>();

/**
 * Tickets like PROJ-123, with their titles after them and a link to them.
 */
const jira: Module<JiraSettings> = {
    id: 'jira',
    name: 'Jira',
    noun: 'ticket',
    description: 'Tickets like PROJ-123 show their title after them, and link to Jira.',
    refused: 'Check the email and token.',
    unknown: 'Check the tickets exist, and that the account may see their projects.',
    defaults: {
        jira: false,
        jiraSite: '',
        jiraEmail: '',
        jiraToken: '',
        jiraTitleTemplate: '',
        jiraCopyTemplate: '',
    },
    settings: [
        define({
            id: 'jiraSite',
            label: 'Site',
            description:
                'Your Jira, like acme.atlassian.net. Tickets like PROJ-123 then show their title after them.',
            format: (site) => site || 'not set',
            missing: (site) => !site.trim(),
        }),
        define({
            id: 'jiraEmail',
            label: 'Email',
            description:
                'Who the API token belongs to, on Jira Cloud. Leave it empty on Jira Server or Data Center, where a personal access token is enough.',
            format: (email) => email || 'not set',
        }),
        define({
            id: 'jiraToken',
            label: 'Token',
            description:
                'An API token from id.atlassian.com, or a personal access token. Kept in the journal; leave it empty to use JIRA_API_TOKEN instead.',
            format: (token) =>
                token
                    ? masked(token)
                    : process.env.JIRA_API_TOKEN
                      ? 'from JIRA_API_TOKEN'
                      : 'not set',
            missing: (token) => !token.trim() && !process.env.JIRA_API_TOKEN?.trim(),
            secret: true,
        }),
        template<JiraSettings>('title', 'jiraTitleTemplate', EXAMPLE),
        template<JiraSettings>('copy', 'jiraCopyTemplate', EXAMPLE),
    ],
    templates: {title: 'jiraTitleTemplate', copy: 'jiraCopyTemplate'},
    matches: isTicket,
    fresh,
    // done tickets fade, dropped ones are struck through as well
    settled: (status) => SETTLED[status],
    said,
    connect: ({jiraSite, jiraEmail, jiraToken}, env) => {
        const found = jiraOf({site: jiraSite, email: jiraEmail, token: jiraToken}, env);

        return (
            found && {
                scope: found.site,
                lookup: (key, signal) => lookup(found, key, signal),
                check: (signal) => check(found, signal),
                activity: (since, signal) => activity(found, since, signal),
                link: (key) => `${found.site}/browse/${key}`,
            }
        );
    },
};

export default jira;
