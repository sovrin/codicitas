import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import github, {
    activity,
    aliasesIn,
    check,
    githubOf,
    lookup,
    repositoriesOf,
    repositoryOf,
    resolve,
    statusOf,
    suggest,
} from '#/modules/github';
import {Refused} from '#/modules/module';

const GITHUB = {
    repositories: new Map([['legacy', {owner: 'sovrin', name: 'sonotas'}]]),
    token: 'secret',
};

const answer = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => {
    const calls: {url: string; init: RequestInit}[] = [];
    const request = (async (url: string, init: RequestInit) => {
        calls.push({url, init});

        return new Response(JSON.stringify(body), {status, headers});
    }) as unknown as typeof fetch;

    return {calls, request};
};

const pull = (state: string, checks?: string) => ({
    data: {
        repository: {
            issueOrPullRequest: {
                __typename: 'PullRequest',
                title: ' Fix login ',
                state,
                commits: {
                    nodes: [{commit: {statusCheckRollup: checks ? {state: checks} : null}}],
                },
            },
        },
    },
});

const of = (state: string, checks?: string) =>
    statusOf(pull(state, checks).data.repository.issueOrPullRequest as never);

describe('repositoryOf', () => {
    it('reads a repository as typed, or pasted from GitHub or git', () => {
        assert.equal(repositoryOf(' sovrin/sonotas '), 'sovrin/sonotas');
        assert.equal(repositoryOf('https://github.com/sovrin/sonotas'), 'sovrin/sonotas');
        assert.equal(repositoryOf('github.com/sovrin/sonotas/pull/12'), 'sovrin/sonotas');
        assert.equal(repositoryOf('https://github.com/sovrin/sonotas.git'), 'sovrin/sonotas');
        assert.equal(repositoryOf('git@github.com:sovrin/sonotas.git'), 'sovrin/sonotas');
        assert.equal(repositoryOf('sonotas'), undefined);
        assert.equal(repositoryOf('legacy -> sovrin/sonotas'), undefined);
        assert.equal(repositoryOf(''), undefined);
    });
});

describe('suggest', () => {
    it("offers the repository's own name, as far as it makes a short name", () => {
        assert.equal(suggest('sovrin/sonotas'), 'sonotas');
        assert.equal(suggest('acme/web-app.'), 'web-app');
        assert.equal(suggest('acme/2fa'), 'fa');
        assert.equal(suggest('acme/---'), '');
    });
});

describe('aliasesIn', () => {
    it('lists the short names the journal uses, each once, as first written', () => {
        assert.deepEqual(aliasesIn(['legacy#12', '#auth', 'Legacy#3', 'api#4', 'ACME-1']), [
            'legacy',
            'api',
        ]);
    });
});

describe('repositoriesOf', () => {
    it('keys the repositories by short name regardless of case, leaving out what is not one', () => {
        assert.deepEqual(
            [
                ...repositoriesOf({
                    legacy: 'sovrin/sonotas',
                    API: 'sovrin/api',
                    bad: 'nope',
                    '9x': 'a/b',
                }),
            ],
            [
                ['legacy', {owner: 'sovrin', name: 'sonotas'}],
                ['api', {owner: 'sovrin', name: 'api'}],
            ],
        );
    });
});

describe('githubOf', () => {
    it('needs a repository and a token, the token falling back to the environment', () => {
        const one = {a: 'b/c'};

        assert.equal(githubOf({repositories: {}, token: 'x'}, {}), undefined);
        assert.equal(githubOf({repositories: one, token: ''}, {}), undefined);
        assert.equal(githubOf({repositories: one, token: ''}, {GH_TOKEN: 'gh'}).token, 'gh');
        assert.equal(
            githubOf({repositories: one, token: ''}, {GITHUB_TOKEN: 'env', GH_TOKEN: 'gh'}).token,
            'env',
        );
    });
});

describe('resolve', () => {
    it('turns a short name into its repository, whatever its case', () => {
        assert.equal(resolve(GITHUB, 'legacy#12'), 'sovrin/sonotas#12');
        assert.equal(resolve(GITHUB, 'Legacy#12'), 'sovrin/sonotas#12');
        assert.equal(resolve(GITHUB, 'other#12'), undefined);
    });
});

describe('statusOf', () => {
    it('tells an open pull request by its checks, anything else by whether it is open', () => {
        assert.equal(of('OPEN', 'SUCCESS'), 'passing');
        assert.equal(of('OPEN', 'FAILURE'), 'failing');
        assert.equal(of('OPEN', 'ERROR'), 'failing');
        assert.equal(of('OPEN', 'PENDING'), 'running');
        assert.equal(of('OPEN'), 'unchecked');
        assert.equal(of('MERGED', 'FAILURE'), 'merged');
        assert.equal(of('CLOSED'), 'closed');
        assert.equal(statusOf({__typename: 'Issue', title: 'x', state: 'OPEN'}), 'open-issue');
    });
});

describe('lookup', () => {
    it('asks for the pull request of the repository, signing in with the token', async () => {
        const {calls, request} = answer(200, pull('OPEN', 'SUCCESS'));

        assert.deepEqual(await lookup(GITHUB, 'sovrin/sonotas#12', undefined, request), {
            title: 'Fix login',
            status: 'passing',
        });
        assert.equal(calls[0].url, 'https://api.github.com/graphql');
        assert.equal(
            (calls[0].init.headers as Record<string, string>).Authorization,
            'Bearer secret',
        );
        assert.deepEqual(JSON.parse(calls[0].init.body as string).variables, {
            owner: 'sovrin',
            name: 'sonotas',
            number: 12,
        });
    });

    it('says null for what GitHub does not know', async () => {
        const missing = {data: {repository: null as unknown}, errors: [{type: 'NOT_FOUND'}]};

        assert.equal(await lookup(GITHUB, 'a/b#1', undefined, answer(200, missing).request), null);
    });

    it('says so when the token may not read the checks, rather than that there are none', async () => {
        const body = {
            ...pull('OPEN'),
            errors: [
                {
                    type: 'FORBIDDEN',
                    path: [
                        'repository',
                        'issueOrPullRequest',
                        'commits',
                        'nodes',
                        0,
                        'commit',
                        'statusCheckRollup',
                    ],
                },
            ],
        };

        assert.deepEqual(await lookup(GITHUB, 'a/b#1', undefined, answer(200, body).request), {
            title: 'Fix login',
            status: 'unreadable',
        });
        assert.deepEqual(github.badge('unreadable', github.defaults), {glyph: '?', color: 'gray'});
    });

    it('takes a repository the token may not see for one GitHub does not know', async () => {
        const hidden = {data: {repository: null as unknown}, errors: [{type: 'FORBIDDEN'}]};

        assert.equal(await lookup(GITHUB, 'a/b#1', undefined, answer(200, hidden).request), null);
    });

    it('tells a refused token apart from a spent rate limit and anything else', async () => {
        await assert.rejects(lookup(GITHUB, 'a/b#1', undefined, answer(401).request), Refused);
        await assert.rejects(lookup(GITHUB, 'a/b#1', undefined, answer(403).request), Refused);
        await assert.rejects(
            lookup(
                GITHUB,
                'a/b#1',
                undefined,
                answer(403, {}, {'x-ratelimit-remaining': '0'}).request,
            ),
            (reason) => !(reason instanceof Refused),
        );
        await assert.rejects(
            lookup(GITHUB, 'a/b#1', undefined, answer(200, {errors: [{type: 'INTERNAL'}]}).request),
            (reason) => !(reason instanceof Refused),
        );
    });
});

describe('check', () => {
    const TWO = {
        repositories: new Map([
            ['legacy', {owner: 'sovrin', name: 'sonotas'}],
            ['old', {owner: 'Sovrin', name: 'Sonotas'}],
            ['api', {owner: 'acme', name: 'api'}],
        ]),
        token: 'secret',
    };

    it('asks who the token belongs to and whether it sees each repository, once each', async () => {
        const {calls, request} = answer(200, {
            data: {viewer: {login: 'ada'}, r0: {id: '1'}, r1: null},
            errors: [{type: 'NOT_FOUND', path: ['r1']}],
        });

        assert.deepEqual(await check(TWO, undefined, request), {
            account: 'ada',
            unseen: ['acme/api'],
        });

        const {query, variables} = JSON.parse(calls[0].init.body as string);

        assert.match(query, /viewer \{ login \}/);
        // sovrin/sonotas under two short names is asked about once
        assert.deepEqual(variables, {o0: 'sovrin', n0: 'sonotas', o1: 'acme', n1: 'api'});
    });

    it('tells a refused token apart from GitHub not answering', async () => {
        await assert.rejects(check(GITHUB, undefined, answer(401).request), Refused);
        await assert.rejects(
            check(GITHUB, undefined, answer(200, {errors: [{type: 'INTERNAL'}]}).request),
            (reason) => !(reason instanceof Refused),
        );
    });
});

const commit = (headline: string, users: (string | null)[], at = '2026-09-29T09:00:00Z') => ({
    commit: {
        messageHeadline: headline,
        authoredDate: at,
        authors: {nodes: users.map((login) => ({user: login ? {login} : null}))},
    },
});

const review = (id: string, login: string, state: string, submittedAt: string | null) => ({
    id,
    state,
    submittedAt,
    author: {login},
});

const pr = (over: Record<string, unknown> = {}) => ({
    number: 12,
    title: ' Fix login ',
    state: 'OPEN',
    createdAt: '2026-09-29T08:00:00Z',
    mergedAt: null as string | null,
    closedAt: null as string | null,
    author: {login: 'ada'},
    mergedBy: null as {login: string} | null,
    repository: {owner: {login: 'sovrin'}, name: 'sonotas'},
    reviews: {nodes: [] as unknown[]},
    commits: {nodes: [] as unknown[]},
    ...over,
});

/**
 * GitHub's search, a page at a time: each search by its pages, the
 * cursor after page n being cn, the last page saying there is no next.
 */
const paged = (
    pages: {authored: unknown[][]; reviewed: unknown[][]},
    login: string | null = 'ada',
    last = true,
) => {
    const asked: {query: string; after: string | null}[] = [];
    const request = (async (_url: string, init: RequestInit) => {
        const {variables} = JSON.parse(init.body as string);
        const which = /author:@me/.test(variables.query) ? pages.authored : pages.reviewed;
        const index = variables.after ? Number(variables.after.slice(1)) : 0;
        const hasNextPage = index < which.length - 1 || !last;

        asked.push(variables);

        return new Response(
            JSON.stringify({
                data: {
                    viewer: login ? {login} : null,
                    search: {
                        pageInfo: {hasNextPage, endCursor: `c${index + 1}`},
                        nodes: which[index] ?? [],
                    },
                },
            }),
            {status: 200},
        );
    }) as unknown as typeof fetch;

    return {asked, request};
};

const ids = (found: {id: string}[]) => found.map(({id}) => id).toSorted();

const made = (id: string, at: string, kind: string, detail?: string) => ({
    id: `sovrin/sonotas#12/${id}`,
    at,
    kind,
    key: 'sovrin/sonotas#12',
    reference: 'legacy#12',
    title: 'Fix login',
    ...(detail ? {detail} : {}),
});

describe('activity', () => {
    const SINCE = new Date('2026-09-29T06:00:00.123Z');

    const ask = async (
        authored: unknown[],
        reviewed: unknown[] = [],
        setup = GITHUB,
        login = 'ada',
    ) =>
        activity(
            setup,
            SINCE,
            undefined,
            paged({authored: [authored], reviewed: [reviewed]}, login).request,
        );

    it('searches what the account wrote and what it reviewed since then, to the second', async () => {
        const {calls, request} = answer(200, {
            data: {
                viewer: {login: 'ada'},
                search: {pageInfo: {hasNextPage: false, endCursor: null}, nodes: []},
            },
        });

        assert.deepEqual(await activity(GITHUB, SINCE, undefined, request), []);
        assert.equal(calls.length, 2);

        const [authored, reviewed] = calls.map(({url, init}) => {
            assert.equal(url, 'https://api.github.com/graphql');

            return JSON.parse(init.body as string).variables;
        });

        assert.match(authored.query, /(^| )author:@me( |$)/);
        assert.match(reviewed.query, /(^| )reviewed-by:@me( |$)/);

        for (const {query, after} of [authored, reviewed]) {
            assert.match(query, /(^| )is:pr( |$)/);
            assert.match(query, /(^| )updated:>=2026-09-29T06:00:00Z( |$)/);
            assert.equal(after, null);
        }
    });

    it('reads every page of a search, each from where the one before ended', async () => {
        const {asked, request} = paged({
            authored: [[pr({number: 1})], [pr({number: 2})], [pr({number: 3})]],
            reviewed: [
                [],
                [
                    pr({
                        number: 4,
                        author: {login: 'bob'},
                        mergedBy: {login: 'ada'},
                        mergedAt: '2026-09-29T12:00:00Z',
                        state: 'MERGED',
                    }),
                ],
            ],
        });
        const found = await activity(GITHUB, SINCE, undefined, request);

        assert.deepEqual(
            asked.map(({query, after}) => [query.split(' ')[1], after]),
            [
                ['author:@me', null],
                ['author:@me', 'c1'],
                ['author:@me', 'c2'],
                ['reviewed-by:@me', null],
                ['reviewed-by:@me', 'c1'],
            ],
        );
        assert.deepEqual(ids(found), [
            'sovrin/sonotas#1/opened',
            'sovrin/sonotas#2/opened',
            'sovrin/sonotas#3/opened',
            'sovrin/sonotas#4/merged',
        ]);
    });

    it('stops reading a search that never ends after ten pages', async () => {
        const {asked, request} = paged({authored: [[pr()]], reviewed: [[]]}, 'ada', false);

        await activity(GITHUB, SINCE, undefined, request);
        assert.equal(asked.filter(({query}) => /author:@me/.test(query)).length, 10);
        assert.equal(asked.filter(({query}) => /reviewed-by:@me/.test(query)).length, 10);
    });

    it('stops at a page that says there is more but not where', async () => {
        const {calls, request} = answer(200, {
            data: {
                viewer: {login: 'ada'},
                search: {pageInfo: {hasNextPage: true, endCursor: null}, nodes: []},
            },
        });

        await activity(GITHUB, SINCE, undefined, request);
        assert.equal(calls.length, 2);
    });

    it('tells what was done to a pull request of its own, each under its own id', async () => {
        const found = await ask([
            pr({
                commits: {nodes: [commit('Handle expired sessions', ['ada'])]},
                reviews: {nodes: [review('R1', 'ada', 'COMMENTED', '2026-09-29T10:00:00Z')]},
                state: 'MERGED',
                mergedAt: '2026-09-29T11:00:00Z',
                closedAt: '2026-09-29T11:00:00Z',
                mergedBy: {login: 'ada'},
            }),
        ]);
        assert.deepEqual(found, [
            made('opened', '2026-09-29T08:00:00.000Z', 'opened'),
            made(
                'commit/2026-09-29T09:00:00Z/Handle expired sessions',
                '2026-09-29T09:00:00.000Z',
                'committed',
                'Handle expired sessions',
            ),
            made('review/R1', '2026-09-29T10:00:00.000Z', 'reviewed', 'commented'),
            made('merged', '2026-09-29T11:00:00.000Z', 'done'),
        ]);
    });

    it('knows a commit by when it was written and what it says, so a rebase keeps it once', async () => {
        const before = await ask([pr({commits: {nodes: [commit('Fix', ['ada'])]}})]);
        const rebased = await ask([
            pr({commits: {nodes: [{commit: {...commit('Fix', ['ada']).commit, oid: 'new'}}]}}),
        ]);

        assert.deepEqual(ids(rebased), ids(before));
    });

    it('says how a review went, in words', async () => {
        const found = await ask(
            [],
            [
                pr({
                    author: {login: 'bob'},
                    reviews: {
                        nodes: [
                            review('R1', 'ada', 'CHANGES_REQUESTED', '2026-09-29T09:00:00Z'),
                            review('R2', 'ada', 'APPROVED', '2026-09-29T10:00:00Z'),
                        ],
                    },
                }),
            ],
        );

        assert.deepEqual(
            found.map(({kind, detail}) => [kind, detail]),
            [
                ['reviewed', 'changes requested'],
                ['reviewed', 'approved'],
            ],
        );
    });

    it('tells a pull request of its own closed unmerged as dropped', async () => {
        const found = await ask([pr({state: 'CLOSED', closedAt: '2026-09-29T12:00:00Z'})]);

        assert.deepEqual(
            found.map(({id, kind, at}) => [id, kind, at]),
            [
                ['sovrin/sonotas#12/opened', 'opened', '2026-09-29T08:00:00.000Z'],
                ['sovrin/sonotas#12/closed', 'dropped', '2026-09-29T12:00:00.000Z'],
            ],
        );
    });

    it("leaves out someone else's pull request closed unmerged, and one merged by another", async () => {
        const found = await ask(
            [],
            [
                pr({
                    number: 1,
                    author: {login: 'bob'},
                    state: 'CLOSED',
                    closedAt: '2026-09-29T12:00:00Z',
                }),
                pr({
                    number: 2,
                    author: {login: 'bob'},
                    state: 'MERGED',
                    mergedAt: '2026-09-29T12:00:00Z',
                    mergedBy: {login: 'carla'},
                }),
            ],
        );

        assert.deepEqual(found, []);
    });

    it("counts merging someone else's pull request as done", async () => {
        const found = await ask(
            [],
            [
                pr({
                    author: {login: 'bob'},
                    state: 'MERGED',
                    mergedAt: '2026-09-29T12:00:00Z',
                    mergedBy: {login: 'ada'},
                }),
            ],
        );

        assert.deepEqual(ids(found), ['sovrin/sonotas#12/merged']);
        assert.equal(found[0].kind, 'done');
    });

    it('counts a merge of its own pull request as done, whoever merged it', async () => {
        const found = await ask([
            pr({state: 'MERGED', mergedAt: '2026-09-29T12:00:00Z', mergedBy: {login: 'bob'}}),
        ]);

        assert.deepEqual(ids(found), ['sovrin/sonotas#12/merged', 'sovrin/sonotas#12/opened']);
    });

    it("leaves out others' commits and reviews, and reviews not sent yet", async () => {
        const found = await ask(
            [],
            [
                pr({
                    author: {login: 'bob'},
                    commits: {
                        nodes: [commit('By Bob', ['bob']), commit('Together', ['bob', 'ada'])],
                    },
                    reviews: {
                        nodes: [
                            review('R1', 'bob', 'APPROVED', '2026-09-29T09:00:00Z'),
                            review('R2', 'ada', 'PENDING', '2026-09-29T09:00:00Z'),
                            review('R3', 'ada', 'PENDING', null),
                            review('R4', 'ada', 'COMMENTED', null),
                        ],
                    },
                }),
            ],
        );

        // a commit written together counts for each of its authors
        assert.deepEqual(ids(found), ['sovrin/sonotas#12/commit/2026-09-29T09:00:00Z/Together']);
    });

    it('counts a commit GitHub cannot tie to anyone only on a pull request of its own', async () => {
        const unlinked = {nodes: [commit('Unlinked', [null]), commit('Nobody', [])]};
        const found = await ask(
            [pr({number: 1, commits: unlinked})],
            [pr({number: 2, author: {login: 'bob'}, commits: unlinked})],
        );

        assert.deepEqual(ids(found), [
            'sovrin/sonotas#1/commit/2026-09-29T09:00:00Z/Nobody',
            'sovrin/sonotas#1/commit/2026-09-29T09:00:00Z/Unlinked',
            'sovrin/sonotas#1/opened',
        ]);
    });

    it('leaves out what GitHub gave no moment it can read for, and keeps the rest', async () => {
        const found = await ask([
            pr({
                createdAt: 'yesterday',
                commits: {nodes: [commit('Bad date', ['ada'], ''), commit('Good', ['ada'])]},
                state: 'CLOSED',
                closedAt: null,
            }),
        ]);

        assert.deepEqual(ids(found), ['sovrin/sonotas#12/commit/2026-09-29T09:00:00Z/Good']);
    });

    it('knows the account whatever the case of its login', async () => {
        const found = await ask([pr({author: {login: 'Ada'}})], [], GITHUB, 'ADA');

        assert.deepEqual(ids(found), ['sovrin/sonotas#12/opened']);
    });

    it('keys by the repository as configured, and refers by its first short name', async () => {
        const TWO = {
            repositories: new Map([
                ['legacy', {owner: 'sovrin', name: 'sonotas'}],
                ['old', {owner: 'Sovrin', name: 'Sonotas'}],
            ]),
            token: 'secret',
        };
        const found = await ask(
            [pr({repository: {owner: {login: 'SOVRIN'}, name: 'SoNotas'}})],
            [],
            TWO,
        );

        assert.deepEqual(
            found.map(({key, reference}) => [key, reference]),
            [['sovrin/sonotas#12', 'legacy#12']],
        );
    });

    it('skips pull requests of repositories not set up, and issues the search found', async () => {
        const found = await ask([
            pr({number: 1, repository: {owner: {login: 'acme'}, name: 'api'}}),
            {},
            null,
            {...pr({number: 2}), number: undefined},
            pr({number: 3}),
        ]);

        assert.deepEqual(ids(found), ['sovrin/sonotas#3/opened']);
    });

    it('tells each thing once, however many searches found the pull request', async () => {
        const both = pr({
            commits: {nodes: [commit('Fix', ['ada'])]},
            reviews: {nodes: [review('R1', 'ada', 'COMMENTED', '2026-09-29T10:00:00Z')]},
        });
        const found = await ask([both], [structuredClone(both)]);

        assert.deepEqual(ids(found), [
            'sovrin/sonotas#12/commit/2026-09-29T09:00:00Z/Fix',
            'sovrin/sonotas#12/opened',
            'sovrin/sonotas#12/review/R1',
        ]);
    });

    it('throws when a page does not say who the account is, or has no search', async () => {
        await assert.rejects(
            activity(
                GITHUB,
                SINCE,
                undefined,
                paged({authored: [[]], reviewed: [[]]}, null).request,
            ),
            (reason) => !(reason instanceof Refused),
        );
        await assert.rejects(
            activity(
                GITHUB,
                SINCE,
                undefined,
                answer(200, {data: {viewer: {login: 'ada'}}}).request,
            ),
            (reason) => !(reason instanceof Refused),
        );
        await assert.rejects(
            activity(
                GITHUB,
                SINCE,
                undefined,
                answer(200, {data: null, errors: [{type: 'INTERNAL'}]}).request,
            ),
            (reason) => !(reason instanceof Refused),
        );
    });

    it('tells a refused token apart from GitHub not answering', async () => {
        await assert.rejects(activity(GITHUB, SINCE, undefined, answer(401).request), Refused);
        await assert.rejects(
            activity(GITHUB, SINCE, undefined, answer(502).request),
            (reason) => !(reason instanceof Refused),
        );
    });
});

describe('the GitHub module', () => {
    const settings = {
        ...github.defaults,
        github: true,
        githubRepositories: {legacy: 'sovrin/sonotas'},
        githubToken: 'x',
    };

    it('knows pull requests by short name, and no other topics', () => {
        assert.equal(github.matches('legacy#12'), true);
        assert.equal(github.matches('#12'), false);
        assert.equal(github.matches('ACME-12'), false);
    });

    it('keeps pull requests by repository, and links to them', () => {
        const source = github.connect(settings, {});

        assert.equal(source.resolve('legacy#12'), 'sovrin/sonotas#12');
        assert.equal(
            source.link('sovrin/sonotas#12'),
            'https://github.com/sovrin/sonotas/issues/12',
        );
    });

    it('asks again about what it did not find within a quarter of an hour', () => {
        assert.equal(github.fresh(null), 15 * 60_000);
    });

    it('asks again about running checks within a minute, merged ones a day later', () => {
        assert.equal(github.fresh({title: 'x', status: 'running'}), 60_000);
        assert.equal(github.fresh({title: 'x', status: 'merged'}), 24 * 60 * 60_000);
    });

    it('looks again as often as set, or only when opened', () => {
        assert.equal(github.poll(github.defaults), 60_000);
        assert.equal(github.poll({...github.defaults, githubPoll: 15}), 15 * 60_000);
        assert.equal(github.poll({...github.defaults, githubPoll: 0}), undefined);
    });

    it('draws how the checks stand, and nothing for what has none', () => {
        assert.deepEqual(github.badge('passing', github.defaults), {glyph: '✓', color: 'green'});
        assert.deepEqual(github.badge('failing', github.defaults), {glyph: '✗', color: 'red'});
        assert.deepEqual(github.badge('running', github.defaults), {glyph: '●', color: 'yellow'});
        assert.deepEqual(github.badge('unchecked', github.defaults), {glyph: '○', color: 'gray'});
        assert.deepEqual(github.badge('unreadable', github.defaults), {glyph: '?', color: 'gray'});

        for (const status of ['merged', 'closed', 'open-issue', 'closed-issue', 'nonsense']) {
            assert.equal(github.badge(status, github.defaults), undefined, status);
        }
    });

    it('draws no checks while they are hidden', () => {
        assert.equal(github.badge('failing', {...github.defaults, githubBadges: false}), undefined);
    });

    it('shows titles unless they are turned off', () => {
        assert.equal(github.titles(github.defaults), true);
        assert.equal(github.titles({...github.defaults, githubTitles: false}), false);
    });

    it('leaves what is finished with behind: merged and closed issues done, closed dropped', () => {
        assert.equal(github.settled('merged'), 'done');
        assert.equal(github.settled('closed-issue'), 'done');
        assert.equal(github.settled('closed'), 'dropped');

        for (const status of [
            'passing',
            'failing',
            'running',
            'unchecked',
            'unreadable',
            'open-issue',
        ]) {
            assert.equal(github.settled(status), undefined, status);
        }
    });

    it('needs repositories and a token, the token counting as there in the environment', () => {
        const repositories = github.settings.find(({id}) => id === 'githubRepositories');
        const token = github.settings.find(({id}) => id === 'githubToken');
        const before = {GITHUB_TOKEN: process.env.GITHUB_TOKEN, GH_TOKEN: process.env.GH_TOKEN};

        assert.equal(repositories.missing({} as never), true);
        assert.equal(repositories.missing({legacy: 'sovrin/sonotas'} as never), false);

        try {
            delete process.env.GITHUB_TOKEN;
            delete process.env.GH_TOKEN;
            assert.equal(token.missing('' as never), true);
            assert.equal(token.format('' as never), 'not set');

            process.env.GH_TOKEN = 'from-gh';
            assert.equal(token.missing('' as never), false);
            assert.equal(token.format('' as never), 'from GH_TOKEN');
            assert.equal(token.format('ghp_abcdefghijkl1234' as never), '••••••••1234');
        } finally {
            for (const [name, value] of Object.entries(before)) {
                if (value === undefined) {
                    delete process.env[name];
                } else {
                    process.env[name] = value;
                }
            }
        }
    });

    it('marks its settings of what is shown, so changing them does not start over', () => {
        const display = github.settings
            .filter((definition) => definition.display)
            .map(({id}) => id);

        assert.deepEqual(display, [
            'githubTitles',
            'githubBadges',
            'githubPoll',
            'githubTitleTemplate',
            'githubMarkTemplate',
            'githubCopyTemplate',
        ]);
    });
});
