import {definer} from '#/services/definition';
import {isNumbered, isTicket, topicsIn} from '#/services/references';
import {masked} from '#/utils';
import {
    type Activity,
    type Answer,
    type Badge,
    type Check,
    type Doing,
    type Module,
    Refused,
    type Said,
    type Settled,
} from './module';
import {template} from './templates';

/**
 * A repository as GitHub names it.
 */
export type Repository = {
    owner: string;
    name: string;
};

/**
 * Where pull requests are looked up: the short names given to repositories,
 * and the token to ask with.
 */
export type GitHub = {
    repositories: ReadonlyMap<string, Repository>;
    token: string;
};

const API = 'https://api.github.com/graphql';

/**
 * Asking about one pull request should not hold up the others for long.
 */
const TIMEOUT = 10_000;

/**
 * A short name for a repository, the part before the # in legacy#12: it
 * starts with a letter and ends on a letter or digit.
 */
const ALIAS = /^[A-Za-z](?:[\w.-]*\w)?$/;

export const isAlias = (name: string): boolean => ALIAS.test(name);

/**
 * A repository as typed or pasted, as owner/name: sovrin/sonotas, its address
 * on github.com, or the address git clones it from. Undefined for anything
 * else.
 *
 * @param text
 */
export const repositoryOf = (text: string): string | undefined => {
    const [, owner, name] =
        /^(?:(?:https?:\/\/)?(?:www\.)?github\.com[/:]|git@github\.com:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(
            text.trim(),
        ) ?? [];

    return owner && name ? `${owner}/${name}` : undefined;
};

/**
 * The short name to offer for a repository: its own name, as far as it makes
 * one. sovrin/sonotas becomes sonotas.
 *
 * @param repository owner/name
 */
export const suggest = (repository: string): string => {
    const name = repository.split('/').pop() ?? '';
    const cut = name
        .replace(/^[^A-Za-z]+/, '')
        .replace(/[^\w.-]/g, '')
        .replace(/[.-]+$/, '');

    return isAlias(cut) ? cut : '';
};

/**
 * The short names the journal uses before a #, each once, spelled the way
 * they were first written.
 *
 * @param topics every topic in the journal
 */
export const aliasesIn = (topics: string[]): string[] => {
    const found = new Map<string, string>();

    for (const topic of topics.filter(isNumbered)) {
        const [alias] = topic.split('#');

        if (!found.has(alias.toLowerCase())) {
            found.set(alias.toLowerCase(), alias);
        }
    }

    return [...found.values()];
};

/**
 * The repositories by short name. Names are told apart regardless of case,
 * the way GitHub tells repositories apart; a repository that is not one is
 * left out.
 *
 * @param entries short name to owner/name
 */
export const repositoriesOf = (entries: Record<string, string>): Map<string, Repository> =>
    new Map(
        Object.entries(entries).flatMap(([alias, text]) => {
            const [owner, name] = repositoryOf(text)?.split('/') ?? [];

            return isAlias(alias) && owner ? [[alias.toLowerCase(), {owner, name}] as const] : [];
        }),
    );

/**
 * GitHub as set up, or undefined while it is not: a repository and a token
 * are the least it takes. The token falls back to GITHUB_TOKEN or GH_TOKEN,
 * the variables gh and other tools read, for keeping it out of the journal.
 *
 * @param options
 * @param env
 */
export const githubOf = (
    {repositories, token}: {repositories: Record<string, string>; token: string},
    env: NodeJS.ProcessEnv = process.env,
): GitHub | undefined => {
    const known = repositoriesOf(repositories);
    const secret = token.trim() || env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || '';

    return known.size > 0 && secret ? {repositories: known, token: secret} : undefined;
};

/**
 * What legacy#12 stands for, as sovrin/sonotas#12; undefined for a short name
 * no repository was given.
 *
 * @param github
 * @param reference
 */
export const resolve = ({repositories}: GitHub, reference: string): string | undefined => {
    const [, alias, number] = /^(.+)#(\d+)$/.exec(reference) ?? [];
    const repository = alias && repositories.get(alias.toLowerCase());

    return repository ? `${repository.owner}/${repository.name}#${number}` : undefined;
};

/**
 * A resolved reference taken apart again.
 *
 * @param key like sovrin/sonotas#12
 */
const partsOf = (key: string): {owner: string; name: string; number: number} => {
    const [, owner, name, number] = /^([^/]+)\/([^#]+)#(\d+)$/.exec(key);

    return {owner, name, number: Number(number)};
};

/**
 * Pull requests and issues share their numbers, so either is asked for;
 * a pull request's checks are those of its last commit.
 */
const QUERY = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $number) {
      __typename
      ... on PullRequest {
        title
        state
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
      ... on Issue { title state }
    }
  }
}`;

type Found = {
    __typename: 'PullRequest' | 'Issue';
    title: string;
    state: 'OPEN' | 'CLOSED' | 'MERGED';
    commits?: {nodes: {commit: {statusCheckRollup: {state: string} | null}}[]};
};

/**
 * How a pull request or issue stands, in a word: an open pull request by its
 * checks, anything else by whether it is still open.
 *
 * @param found
 */
export const statusOf = ({__typename, state, commits}: Found): string => {
    if (__typename === 'Issue') {
        return state === 'OPEN' ? 'open-issue' : 'closed-issue';
    }

    if (state !== 'OPEN') {
        return state === 'MERGED' ? 'merged' : 'closed';
    }

    const checks = commits?.nodes[0]?.commit.statusCheckRollup?.state;

    return (
        {SUCCESS: 'passing', FAILURE: 'failing', ERROR: 'failing', PENDING: 'running'}[checks] ??
        (checks === 'EXPECTED' ? 'running' : 'unchecked')
    );
};

type Reply<T> = {
    data?: T;
    errors?: {type?: string; path?: (string | number)[]}[];
};

/**
 * Asks GitHub's GraphQL API, signed in. A token turned down throws Refused -
 * a spent rate limit is waited out, anything else forbidden is the token -
 * and whatever else went wrong an Error.
 *
 * @param github
 * @param query
 * @param variables
 * @param signal
 * @param request
 */
const post = async <T>(
    {token}: GitHub,
    query: string,
    variables: Record<string, unknown>,
    signal: AbortSignal | undefined,
    request: typeof fetch,
): Promise<Reply<T>> => {
    const response = await request(API, {
        method: 'POST',
        headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({query, variables}),
        signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)])
            : AbortSignal.timeout(TIMEOUT),
    });

    if (
        response.status === 401 ||
        (response.status === 403 && response.headers.get('x-ratelimit-remaining') !== '0')
    ) {
        throw new Refused(`GitHub answered ${response.status}`);
    }

    if (!response.ok) {
        throw new Error(`GitHub answered ${response.status}`);
    }

    return (await response.json()) as Reply<T>;
};

/**
 * A pull request's or issue's title and how it stands, or null when GitHub
 * has no such thing - or none this token may see, which GitHub does not tell
 * apart.
 *
 * @param github
 * @param key like sovrin/sonotas#12
 * @param signal
 * @param request fetch, or a stand-in for tests
 */
export const lookup = async (
    github: GitHub,
    key: string,
    signal?: AbortSignal,
    request: typeof fetch = fetch,
): Promise<Answer | null> => {
    const {data, errors = []} = await post<{
        repository: {issueOrPullRequest: Found | null} | null;
    }>(github, QUERY, partsOf(key), signal, request);
    const found = data?.repository?.issueOrPullRequest;
    // a fine-grained token has no permission for checks: GitHub answers
    // everything else and leaves the checks out, saying so
    const unreadable = errors.some(
        ({type, path}) => type === 'FORBIDDEN' && path?.includes('statusCheckRollup'),
    );

    if (found) {
        const status = statusOf(found);

        return {
            title: found.title.trim(),
            status: unreadable && status === 'unchecked' ? 'unreadable' : status,
        };
    }

    // a repository the token may not see is one it does not know
    if (errors.some(({type}) => type !== 'NOT_FOUND' && type !== 'FORBIDDEN')) {
        throw new Error('GitHub could not answer');
    }

    return null;
};

/**
 * Who the token belongs to, and each repository asked about by whether the
 * token may see it, all in one question.
 *
 * @param count how many repositories
 */
const checkQuery = (count: number): string => {
    const indices = Array.from({length: count}, (_, index) => index);
    const variables = indices.map((index) => `$o${index}: String!, $n${index}: String!`);
    const fields = indices.map(
        (index) => `  r${index}: repository(owner: $o${index}, name: $n${index}) { id }`,
    );

    return `query${count > 0 ? ` (${variables.join(', ')})` : ''} {
  viewer { login }
${fields.join('\n')}
}`;
};

/**
 * Who the token belongs to, and the repositories it was set up with that the
 * token cannot see - GitHub does not tell those apart from ones that are not
 * there.
 *
 * @param github
 * @param signal
 * @param request fetch, or a stand-in for tests
 */
export const check = async (
    github: GitHub,
    signal?: AbortSignal,
    request: typeof fetch = fetch,
): Promise<Check> => {
    // one repository under two short names is asked about once, as first
    // written; GitHub tells repositories apart regardless of case
    const repositories = [...github.repositories.values()].filter(
        ({owner, name}, index, all) =>
            all.findIndex(
                (other) =>
                    `${other.owner}/${other.name}`.toLowerCase() ===
                    `${owner}/${name}`.toLowerCase(),
            ) === index,
    );
    const variables = Object.fromEntries(
        repositories.flatMap(({owner, name}, index) => [
            [`o${index}`, owner],
            [`n${index}`, name],
        ]),
    );
    const {data, errors = []} = await post<Record<string, {login?: string; id?: string} | null>>(
        github,
        checkQuery(repositories.length),
        variables,
        signal,
        request,
    );
    const login = data?.viewer?.login;

    if (!login || errors.some(({type}) => type !== 'NOT_FOUND' && type !== 'FORBIDDEN')) {
        throw new Error('GitHub could not answer');
    }

    return {
        account: login,
        unseen: repositories
            .filter((_, index) => !data[`r${index}`])
            .map(({owner, name}) => `${owner}/${name}`),
    };
};

/**
 * The pull requests a search finds, a page at a time, with what was done to
 * them. GitHub's search takes no more than 256 characters, so the
 * repositories are picked from what it finds rather than named in it. Busy
 * pull requests collect many reviews, every answer in a review's thread
 * being one, so the account's own is looked for among a hundred.
 */
const ACTIVITY = `query ($query: String!, $after: String) {
  viewer { login }
  search(query: $query, type: ISSUE, first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ...pull }
  }
}

fragment pull on PullRequest {
  number
  title
  state
  createdAt
  mergedAt
  closedAt
  author { login }
  mergedBy { login }
  repository { owner { login } name }
  reviews(last: 100) { nodes { id state submittedAt author { login } } }
  commits(last: 50) {
    nodes {
      commit {
        messageHeadline
        authoredDate
        authors(first: 5) { nodes { user { login } } }
      }
    }
  }
}`;

/**
 * How many pages of a search are read at most, so a look after a long while
 * cannot go on asking.
 */
const PAGES = 10;

type Pull = {
    number?: number;
    title: string;
    state: 'OPEN' | 'CLOSED' | 'MERGED';
    createdAt: string;
    mergedAt: string | null;
    closedAt: string | null;
    author: {login: string} | null;
    mergedBy: {login: string} | null;
    repository: {owner: {login: string}; name: string};
    reviews: {
        nodes: {
            id: string;
            state: string;
            submittedAt: string | null;
            author: {login: string} | null;
        }[];
    };
    commits: {
        nodes: {
            commit: {
                messageHeadline: string;
                authoredDate: string;
                authors: {nodes: {user: {login: string} | null}[]};
            };
        }[];
    };
};

type Searched = {
    viewer: {login: string};
    search: {pageInfo: {hasNextPage: boolean; endCursor: string | null}; nodes: Pull[]};
};

/**
 * A moment as GitHub's search reads it, to the second.
 *
 * @param date
 */
const toSearch = (date: Date): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * What one pull request says was done with the account's work on it: opened,
 * committed to, reviewed, merged or closed - merged or closed by whoever did,
 * since either finishes what the account wrote. A commit counts when the
 * account wrote it, or when GitHub cannot tell whose it is and the pull
 * request is the account's. A commit is known by when it was written and what
 * it says rather than by its hash, which a rebase changes.
 *
 * @param pull
 * @param login the account
 * @param key the pull request, resolved
 * @param reference the pull request as the journal writes it
 */
const doneTo = (pull: Pull, login: string, key: string, reference: string): Activity[] => {
    const same = (who: {login: string} | null) => who?.login.toLowerCase() === login.toLowerCase();
    const mine = same(pull.author);
    const title = pull.title.trim();
    const found: Activity[] = [];

    // a moment GitHub wrote wrong leaves that one thing out, not the look
    const add = (id: string, when: string | null, kind: Doing, detail?: string) => {
        const at = when ? new Date(when) : undefined;

        if (at && !Number.isNaN(at.getTime())) {
            found.push({
                id: `${key}/${id}`,
                at: at.toISOString(),
                kind,
                key,
                reference,
                title,
                ...(detail ? {detail} : {}),
            });
        }
    };

    if (mine) {
        add('opened', pull.createdAt, 'opened');
    }

    for (const {commit} of pull.commits.nodes) {
        const users = commit.authors.nodes.map(({user}) => user).filter(Boolean);

        if (users.some(same) || (users.length === 0 && mine)) {
            add(
                `commit/${commit.authoredDate}/${commit.messageHeadline}`,
                commit.authoredDate,
                'committed',
                commit.messageHeadline,
            );
        }
    }

    for (const review of pull.reviews.nodes) {
        // a pending review is one not sent yet
        if (same(review.author) && review.state !== 'PENDING') {
            add(
                `review/${review.id}`,
                review.submittedAt,
                'reviewed',
                review.state.toLowerCase().replaceAll('_', ' '),
            );
        }
    }

    if (pull.mergedAt && (mine || same(pull.mergedBy))) {
        add('merged', pull.mergedAt, 'done');
    } else if (pull.state === 'CLOSED' && mine) {
        add('closed', pull.closedAt, 'dropped');
    }

    return found;
};

/**
 * Every pull request a search finds, page by page, and who is asking.
 *
 * @param github
 * @param query
 * @param signal
 * @param request
 */
const search = async (
    github: GitHub,
    query: string,
    signal: AbortSignal | undefined,
    request: typeof fetch,
): Promise<{login: string; pulls: Pull[]}> => {
    const pulls: Pull[] = [];
    let login: string;
    let after: string | null = null;

    for (let page = 0; page < PAGES; page++) {
        // each page starts where the one before ended
        // oxlint-disable-next-line no-await-in-loop
        const {data} = await post<Searched>(github, ACTIVITY, {query, after}, signal, request);

        login = data?.viewer?.login;

        if (!login || !data.search) {
            throw new Error('GitHub could not answer');
        }

        pulls.push(...data.search.nodes);
        after = data.search.pageInfo.endCursor;

        if (!data.search.pageInfo.hasNextPage || !after) {
            break;
        }
    }

    return {login, pulls};
};

/**
 * What was done with the token's account's work on pull requests of the
 * repositories it was given, among those that changed since a moment: each
 * once, however many of the searches found it.
 *
 * @param github
 * @param since
 * @param signal
 * @param request fetch, or a stand-in for tests
 */
export const activity = async (
    github: GitHub,
    since: Date,
    signal?: AbortSignal,
    request: typeof fetch = fetch,
): Promise<Activity[]> => {
    const updated = `updated:>=${toSearch(since)}`;
    const authored = await search(github, `is:pr author:@me ${updated}`, signal, request);
    const reviewed = await search(github, `is:pr reviewed-by:@me ${updated}`, signal, request);
    const {login} = authored;

    // each repository by the short name it was first given, spelled as given
    const aliases = new Map<string, {alias: string; repository: Repository}>();

    for (const [alias, repository] of github.repositories) {
        const name = `${repository.owner}/${repository.name}`.toLowerCase();

        if (!aliases.has(name)) {
            aliases.set(name, {alias, repository});
        }
    }

    const found = new Map<string, Activity>();

    // a search finds issues as well, which have none of this
    for (const pull of [...authored.pulls, ...reviewed.pulls]) {
        const known =
            pull?.number &&
            aliases.get(`${pull.repository.owner.login}/${pull.repository.name}`.toLowerCase());

        if (known) {
            const {alias, repository} = known;
            const key = `${repository.owner}/${repository.name}#${pull.number}`;

            for (const done of doneTo(pull, login, key, `${alias}#${pull.number}`)) {
                found.set(done.id, done);
            }
        }
    }

    return [...found.values()];
};

/**
 * How a review is said. Commented is the review GitHub counts every answer
 * in a thread as, so it says no more than reviewed.
 */
const REVIEWED: Record<string, string> = {
    approved: 'approved',
    'changes requested': 'asked for changes on',
};

const commits = (count: number): string => (count === 1 ? 'a commit' : `${count} commits`);

/**
 * What was done to a pull request, said once, by what counts most: merged
 * over closed over opened over pushed to, and a review only when nothing of
 * the account's own was done to it - or the account approved and merged it.
 * Merged is done, and so is a review, which is all there is to do to someone
 * else's pull request.
 *
 * @param reference
 * @param done
 */
export const said = (reference: string, done: Activity[]): Said => {
    const has = (kind: Doing) => done.some((one) => one.kind === kind);
    const review = done.findLast(({kind}) => kind === 'reviewed');
    const reviewed = review && (REVIEWED[review.detail] ?? 'reviewed');
    const pushed = done.filter(({kind}) => kind === 'committed').length;

    if (has('done')) {
        return {
            text:
                reviewed === 'approved'
                    ? `approved and merged ${reference}`
                    : `merged ${reference}`,
            tag: 'done',
        };
    }

    if (has('dropped')) {
        return {text: `closed ${reference} without merging`, tag: 'note'};
    }

    if (has('opened')) {
        return {text: `opened ${reference}`, tag: 'note'};
    }

    if (pushed > 0) {
        return {text: `pushed ${commits(pushed)} to ${reference}`, tag: 'note'};
    }

    return {text: `${reviewed ?? 'worked on'} ${reference}`, tag: reviewed ? 'done' : 'note'};
};

const MINUTE = 60_000;

/**
 * An open pull request's checks change by the minute, running ones most of
 * all; whatever is closed hardly changes at all.
 *
 * @param answer
 */
const fresh = (answer: Answer | null): number =>
    // not found is often a token that may not see it yet, soon fixed
    answer === null
        ? 15 * MINUTE
        : ({
              running: MINUTE,
              passing: 3 * MINUTE,
              failing: 3 * MINUTE,
              unchecked: 3 * MINUTE,
              unreadable: 3 * MINUTE,
              'open-issue': 60 * MINUTE,
          }[answer?.status] ?? 24 * 60 * MINUTE);

/**
 * What is finished with: a merged pull request and a closed issue are done, a
 * pull request closed without merging was dropped.
 */
const SETTLED: Record<string, Settled> = {
    merged: 'done',
    closed: 'dropped',
    'closed-issue': 'done',
};

/**
 * How an open pull request's checks stand. Merged and closed ones, and issues,
 * have none: fading and striking through say how they stand.
 */
const BADGES: Record<string, Badge> = {
    passing: {glyph: '✓', color: 'green'},
    failing: {glyph: '✗', color: 'red'},
    running: {glyph: '●', color: 'yellow'},
    unchecked: {glyph: '○', color: 'gray'},
    // the token cannot read checks, which says nothing about them
    unreadable: {glyph: '?', color: 'gray'},
};

export type GitHubSettings = {
    /**
     * Whether pull requests are looked up at all.
     */
    github: boolean;
    /**
     * Short names for repositories, like legacy for sovrin/sonotas.
     */
    githubRepositories: Record<string, string>;
    githubToken: string;
    /**
     * Whether a pull request's title is shown after it.
     */
    githubTitles: boolean;
    /**
     * Which badges are drawn: all of them, those of the checks, or none.
     */
    githubBadges: boolean;
    /**
     * Minutes between looks for answers gone stale; 0 looks only when codi
     * opens and when the journal changes.
     */
    githubPoll: number;
    /**
     * How a pull request is written: its title on screen, its mark in
     * colour-blind mode, and in the copied standup; empty for the defaults.
     */
    githubTitleTemplate: string;
    githubMarkTemplate: string;
    githubCopyTemplate: string;
};

/**
 * A pull request as the templates' previews show one.
 */
const EXAMPLE = {
    ref: 'legacy#12',
    title: 'Fix login',
    link: 'https://github.com/sovrin/sonotas/issues/12',
    mark: '✗',
};

const define = definer<GitHubSettings>();

/**
 * Pull requests like legacy#12, with how their checks stand before them,
 * their titles after them and a link to them.
 */
const github: Module<GitHubSettings> = {
    id: 'github',
    name: 'GitHub',
    noun: 'pull request',
    description:
        'Pull requests like legacy#12 show whether their checks pass and their title, and link to GitHub.',
    refused: 'Check the token.',
    unknown:
        "GitHub treats a repository the token may not see as one that does not exist. A fine-grained token needs the repository's owner as its resource owner, access to the repository, and the organization's approval.",
    defaults: {
        github: false,
        githubRepositories: {},
        githubToken: '',
        githubTitles: true,
        githubBadges: true,
        githubPoll: 1,
        githubTitleTemplate: '',
        githubMarkTemplate: '',
        githubCopyTemplate: '',
    },
    settings: [
        define({
            id: 'githubRepositories',
            label: 'Repositories',
            description:
                'Short names for your repositories, like legacy for sovrin/sonotas. Then legacy#12 is pull request 12 of sovrin/sonotas.',
            // a few in full, more by their short names alone
            format: (entries) => {
                const list = Object.entries(entries);

                if (list.length === 0) {
                    return 'none yet';
                }

                return list.length > 2
                    ? list.map(([alias]) => alias).join(', ')
                    : list.map(([alias, repository]) => `${alias} → ${repository}`).join(', ');
            },
            missing: (entries) => repositoriesOf(entries).size === 0,
            entries: {
                name: 'short name',
                value: 'repository',
                help: {
                    value: 'The repository, like sovrin/sonotas, or its address pasted from GitHub.',
                    name: 'The short name to write before the number, like legacy for legacy#12.',
                },
                parse: repositoryOf,
                isName: isAlias,
                suggest,
                wanted: aliasesIn,
            },
        }),
        define({
            id: 'githubToken',
            label: 'Token',
            description:
                'A classic token from github.com/settings/tokens with the repo scope, or no scope at all for public repositories only. A fine-grained token cannot read checks: it shows titles, with ? for the checks. Kept in the journal; leave it empty to use GITHUB_TOKEN or GH_TOKEN, like GH_TOKEN=$(gh auth token).',
            format: (token) => {
                const from = ['GITHUB_TOKEN', 'GH_TOKEN'].find((name) => process.env[name]?.trim());

                return token ? masked(token) : from ? `from ${from}` : 'not set';
            },
            missing: (token) =>
                !token.trim() && !process.env.GITHUB_TOKEN?.trim() && !process.env.GH_TOKEN?.trim(),
            secret: true,
        }),
        define({
            id: 'githubTitles',
            label: 'Titles',
            description:
                'The title after the first mention of a pull request: legacy#12 (Fix login).',
            values: [true, false],
            format: (on) => (on ? 'shown' : 'hidden'),
            display: true,
        }),
        define({
            id: 'githubBadges',
            label: 'Checks',
            description:
                "How an open pull request's checks stand, in the colour of its underline: green while they pass, red while they fail, yellow while they run. In colour-blind mode as ✓ ✗ ● after it.",
            values: [true, false],
            format: (on) => (on ? 'shown' : 'hidden'),
            display: true,
        }),
        define({
            id: 'githubPoll',
            label: 'Look again',
            description:
                'How often, while codi is open, to look for pull requests whose checks may have moved on: running checks after a minute, others after three. However this is set, r looks right away.',
            values: [1, 5, 15, 0],
            format: (minutes) =>
                minutes === 0
                    ? 'only when opened'
                    : minutes === 1
                      ? 'every minute'
                      : `every ${minutes} minutes`,
            display: true,
        }),
        template<GitHubSettings>('title', 'githubTitleTemplate', EXAMPLE),
        template<GitHubSettings>('mark', 'githubMarkTemplate', EXAMPLE),
        template<GitHubSettings>('copy', 'githubCopyTemplate', EXAMPLE),
    ],
    templates: {
        title: 'githubTitleTemplate',
        mark: 'githubMarkTemplate',
        copy: 'githubCopyTemplate',
    },
    matches: isNumbered,
    connect: ({githubRepositories, githubToken}, env) => {
        const found = githubOf({repositories: githubRepositories, token: githubToken}, env);

        return (
            found && {
                scope: 'github.com',
                resolve: (reference) => resolve(found, reference),
                lookup: (key, signal) => lookup(found, key, signal),
                check: (signal) => check(found, signal),
                activity: (since, signal) => activity(found, since, signal),
                link: (key) => {
                    const {owner, name, number} = partsOf(key);

                    // GitHub sends an issue's address on to the pull request
                    // when that is what the number is
                    return `https://github.com/${owner}/${name}/issues/${number}`;
                },
            }
        );
    },
    fresh,
    poll: ({githubPoll}) => (githubPoll > 0 ? githubPoll * MINUTE : undefined),
    badge: (status, {githubBadges}) => (githubBadges ? BADGES[status] : undefined),
    titles: ({githubTitles}) => githubTitles,
    settled: (status) => SETTLED[status],
    said,
    // a pull request that names a ticket in its title is part of that work
    workOf: ({reference, title}) => topicsIn(title).find(isTicket) ?? reference,
};

export default github;
