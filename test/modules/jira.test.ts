import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import jira, {activity, check, jiraOf, lookup, statusOf, toSite} from '#/modules/jira';
import {Refused} from '#/modules/module';

const CLOUD = {site: 'https://acme.atlassian.net', email: 'me@acme.io', token: 'secret'};

const answer = (status: number, body: unknown = {}) => {
    const calls: {url: string; headers: Record<string, string>}[] = [];
    const request = (async (url: string, init: RequestInit) => {
        calls.push({url, headers: init.headers as Record<string, string>});

        return new Response(JSON.stringify(body), {status});
    }) as unknown as typeof fetch;

    return {calls, request};
};

describe('toSite', () => {
    it('makes what was typed into an address', () => {
        assert.equal(toSite(' acme.atlassian.net/ '), 'https://acme.atlassian.net');
        assert.equal(toSite('http://jira.internal:8080//'), 'http://jira.internal:8080');
        assert.equal(toSite(''), '');
    });
});

describe('jiraOf', () => {
    it('needs a site and a token, the token falling back to the environment', () => {
        assert.equal(jiraOf({site: '', email: '', token: 'x'}, {}), undefined);
        assert.equal(jiraOf({site: 'acme.atlassian.net', email: '', token: ''}, {}), undefined);
        assert.deepEqual(
            jiraOf(
                {site: 'acme.atlassian.net', email: '', token: ''},
                {JIRA_API_TOKEN: 'from-env'},
            ),
            {
                site: 'https://acme.atlassian.net',
                email: '',
                token: 'from-env',
            },
        );
        assert.equal(
            jiraOf({site: 'acme', email: '', token: 'typed'}, {JIRA_API_TOKEN: 'from-env'}).token,
            'typed',
        );
    });
});

describe('lookup', () => {
    it('asks for the summary and how the ticket stands, signing in with email and token on Cloud', async () => {
        const {calls, request} = answer(200, {fields: {summary: ' Download times out '}});

        assert.deepEqual(await lookup(CLOUD, 'ACME-4217', undefined, request), {
            title: 'Download times out',
            status: 'open',
        });
        assert.equal(
            calls[0].url,
            'https://acme.atlassian.net/rest/api/2/issue/ACME-4217?fields=summary,status,resolution',
        );
        assert.equal(
            calls[0].headers.Authorization,
            `Basic ${Buffer.from('me@acme.io:secret').toString('base64')}`,
        );
    });

    it('sends a personal access token as it is, without an email', async () => {
        const {calls, request} = answer(200, {fields: {summary: 'x'}});

        await lookup({...CLOUD, email: ''}, 'ACME-1', undefined, request);
        assert.equal(calls[0].headers.Authorization, 'Bearer secret');
    });

    it('says null for a ticket Jira does not know', async () => {
        assert.equal(await lookup(CLOUD, 'UTF-8', undefined, answer(404).request), null);
    });

    it('tells a refused token apart from anything else going wrong', async () => {
        await assert.rejects(lookup(CLOUD, 'ACME-1', undefined, answer(401).request), Refused);
        await assert.rejects(lookup(CLOUD, 'ACME-1', undefined, answer(403).request), Refused);
        await assert.rejects(
            lookup(CLOUD, 'ACME-1', undefined, answer(502).request),
            (reason) => !(reason instanceof Refused),
        );
    });
});

describe('check', () => {
    it('asks who the token belongs to, without a ticket', async () => {
        const {calls, request} = answer(200, {displayName: ' Ada Lovelace ', name: 'ada'});

        assert.deepEqual(await check(CLOUD, undefined, request), {
            account: 'Ada Lovelace',
            unseen: [],
        });
        assert.equal(calls[0].url, 'https://acme.atlassian.net/rest/api/2/myself');
    });

    it('falls back to the user name where there is no display name', async () => {
        assert.equal(
            (await check(CLOUD, undefined, answer(200, {name: 'ada'}).request)).account,
            'ada',
        );
    });

    it('tells a refused token apart from a site that is not a Jira', async () => {
        await assert.rejects(check(CLOUD, undefined, answer(401).request), Refused);
        await assert.rejects(
            check(CLOUD, undefined, answer(404).request),
            (reason) => !(reason instanceof Refused),
        );
        await assert.rejects(
            check(CLOUD, undefined, answer(200, {}).request),
            (reason) => !(reason instanceof Refused),
        );
    });
});

const resolved = (resolution?: string) =>
    statusOf({
        status: {statusCategory: {key: 'done'}},
        resolution: resolution ? {name: resolution} : null,
    });

describe('statusOf', () => {
    it('keeps a ticket open until its status is a done one', () => {
        assert.equal(statusOf({status: {statusCategory: {key: 'new'}}}), 'open');
        assert.equal(statusOf({status: {statusCategory: {key: 'indeterminate'}}}), 'open');
        assert.equal(statusOf({}), 'open');
    });

    it('tells done apart from given up on, by its resolution', () => {
        assert.equal(resolved('Done'), 'done');
        assert.equal(resolved('Fixed'), 'done');
        assert.equal(resolved(), 'done');
        assert.equal(resolved("Won't Do"), 'dropped');
        assert.equal(resolved('Won’t Fix'), 'dropped');
        assert.equal(resolved('Duplicate'), 'dropped');
        assert.equal(resolved('Cannot Reproduce'), 'dropped');
    });
});

const issue = (
    over: {
        status?: string;
        category?: string;
        resolution?: string;
        reporter?: object | null;
        histories?: unknown[];
        summary?: string;
    } = {},
) => ({
    key: 'ACME-7',
    fields: {
        summary: over.summary ?? ' Download times out ',
        created: '2026-09-29T09:00:00.000+0200',
        reporter: over.reporter === undefined ? {accountId: 'b-2'} : over.reporter,
        status: {
            name: over.status ?? 'In Progress',
            statusCategory: {key: over.category ?? 'indeterminate'},
        },
        resolution: over.resolution ? {name: over.resolution} : null,
    },
    changelog: {histories: over.histories ?? []},
});

const keys = (found: {id: string}[]) => found.map(({id}) => id);

describe('activity', () => {
    // noon, so a day before is the day before in every time zone, summer time or not
    const SINCE = new Date(2026, 8, 29, 12, 0);

    const ME = {accountId: 'a-1', displayName: 'Ada'};

    type Reply = [number, unknown?];

    const route = (routes: Record<string, Reply | ((url: URL) => Reply)>) => {
        const urls: string[] = [];
        const request = (async (url: string) => {
            urls.push(url);

            const found = routes[new URL(url).pathname] ?? [404];
            const [status, body = {}] = typeof found === 'function' ? found(new URL(url)) : found;

            return new Response(typeof body === 'string' ? body : JSON.stringify(body), {status});
        }) as unknown as typeof fetch;

        return {urls, request};
    };

    const moved = (
        id: unknown,
        to: string,
        author: object = ME,
        created = '2026-09-29T10:15:30.000+0200',
    ) => ({
        id,
        created,
        author,
        items: [
            {field: 'assignee', toString: 'Ada'},
            {field: 'status', fromString: 'To Do', toString: to},
        ],
    });

    const ask = (issues: unknown[], me: object = ME) =>
        activity(
            CLOUD,
            SINCE,
            undefined,
            route({
                '/rest/api/2/myself': [200, me],
                '/rest/api/2/search/jql': [200, {issues}],
            }).request,
        );

    it('asks who the account is, then searches from the day before, with the changelog', async () => {
        const {urls, request} = route({
            '/rest/api/2/myself': [200, ME],
            '/rest/api/2/search/jql': [200, {issues: []}],
        });

        assert.deepEqual(await activity(CLOUD, SINCE, undefined, request), []);
        assert.equal(urls[0], 'https://acme.atlassian.net/rest/api/2/myself');

        const url = new URL(urls[1]);
        const jql = url.searchParams.get('jql');

        assert.equal(url.origin + url.pathname, 'https://acme.atlassian.net/rest/api/2/search/jql');
        assert.match(jql, /status CHANGED BY currentUser\(\) AFTER "2026-09-28"/);
        assert.match(jql, /reporter = currentUser\(\) AND created >= "2026-09-28"/);
        assert.equal(url.searchParams.get('expand'), 'changelog');
        assert.match(url.searchParams.get('fields'), /(^|,)resolution(,|$)/);
        assert.equal(urls.length, 2);
    });

    it('reaches back over the end of a month and of a year', async () => {
        for (const [since, day] of [
            [new Date(2026, 9, 1, 12), '2026-09-30'],
            [new Date(2027, 0, 1, 12), '2026-12-31'],
            [new Date(2026, 8, 29, 0, 0), '2026-09-28'],
        ] as const) {
            const {urls, request} = route({
                '/rest/api/2/myself': [200, ME],
                '/rest/api/2/search/jql': [200, {issues: []}],
            });

            // one at a time, so a failure names its day
            // oxlint-disable-next-line no-await-in-loop
            await activity(CLOUD, since, undefined, request);
            assert.match(new URL(urls[1]).searchParams.get('jql'), new RegExp(`AFTER "${day}"`));
        }
    });

    it('searches at /search where /search/jql is not there, as on Server', async () => {
        const {urls, request} = route({
            '/rest/api/2/myself': [200, {name: 'ada', key: 'JIRAUSER1'}],
            '/rest/api/2/search': [
                200,
                {issues: [issue({reporter: {name: 'ada', key: 'JIRAUSER1'}})]},
            ],
        });
        const found = await activity(CLOUD, SINCE, undefined, request);

        assert.deepEqual(
            urls.map((url) => new URL(url).pathname),
            ['/rest/api/2/myself', '/rest/api/2/search/jql', '/rest/api/2/search'],
        );
        assert.equal(new URL(urls[1]).search, new URL(urls[2]).search);
        assert.deepEqual(
            found.map(({id}) => id),
            ['ACME-7/created'],
        );
    });

    const numbered = (n: number) => ({...issue({reporter: ME}), key: `ACME-${n}`});

    it('reads every page on Cloud, each from the token of the one before', async () => {
        const {urls, request} = route({
            '/rest/api/2/myself': [200, ME],
            '/rest/api/2/search/jql': (url) =>
                url.searchParams.get('nextPageToken') === 't1'
                    ? [200, {issues: [numbered(2)], nextPageToken: 't2', isLast: true}]
                    : [200, {issues: [numbered(1)], nextPageToken: 't1', isLast: false}],
        });

        assert.deepEqual(keys(await activity(CLOUD, SINCE, undefined, request)), [
            'ACME-1/created',
            'ACME-2/created',
        ]);
        assert.deepEqual(
            urls.slice(1).map((url) => new URL(url).searchParams.get('nextPageToken')),
            [null, 't1'],
        );
        assert.equal(
            new URL(urls[2]).searchParams.get('jql'),
            new URL(urls[1]).searchParams.get('jql'),
        );
    });

    it('stops on Cloud at a page without a token', async () => {
        const {urls, request} = route({
            '/rest/api/2/myself': [200, ME],
            '/rest/api/2/search/jql': [200, {issues: [numbered(1)]}],
        });

        await activity(CLOUD, SINCE, undefined, request);
        assert.equal(urls.length, 2);
    });

    it('reads every page on Server, each from how many came before', async () => {
        const {urls, request} = route({
            '/rest/api/2/myself': [200, ME],
            '/rest/api/2/search': (url) => {
                const start = Number(url.searchParams.get('startAt') ?? 0);

                return [
                    200,
                    {
                        startAt: start,
                        total: 3,
                        issues: [1, 2, 3].slice(start, start + 2).map(numbered),
                    },
                ];
            },
        });

        assert.deepEqual(keys(await activity(CLOUD, SINCE, undefined, request)), [
            'ACME-1/created',
            'ACME-2/created',
            'ACME-3/created',
        ]);
        assert.deepEqual(
            urls
                .slice(1)
                .map((url) => [new URL(url).pathname, new URL(url).searchParams.get('startAt')]),
            [
                ['/rest/api/2/search/jql', null],
                ['/rest/api/2/search', null],
                ['/rest/api/2/search', '2'],
            ],
        );
    });

    it('reads no more than ten pages of a search that never ends', async () => {
        for (const endless of [
            {issues: [] as unknown[], nextPageToken: 'again', isLast: false},
            {issues: [{}] as unknown[], startAt: 0, total: 1000},
        ]) {
            const {urls, request} = route({
                '/rest/api/2/myself': [200, ME],
                '/rest/api/2/search/jql': [200, endless],
            });

            // one at a time, so a failure names its answer
            // oxlint-disable-next-line no-await-in-loop
            await activity(CLOUD, SINCE, undefined, request);
            assert.equal(urls.length, 1 + 10);
        }
    });

    it('stops on Server at a page without issues, whatever the total says', async () => {
        const {urls, request} = route({
            '/rest/api/2/myself': [200, ME],
            '/rest/api/2/search/jql': [200, {issues: [], startAt: 0, total: 1000}],
        });

        await activity(CLOUD, SINCE, undefined, request);
        assert.equal(urls.length, 1 + 1);
    });

    it('throws for an account Jira names by none of account id, key or name', async () => {
        for (const me of [{}, {displayName: 'Ada'}, {accountId: 7, name: null}]) {
            // one at a time, so a failure names its account
            // oxlint-disable-next-line no-await-in-loop
            await assert.rejects(
                activity(
                    CLOUD,
                    SINCE,
                    undefined,
                    route({
                        '/rest/api/2/myself': [200, me],
                        '/rest/api/2/search/jql': [200, {issues: []}],
                    }).request,
                ),
                (reason) => !(reason instanceof Refused),
            );
        }
    });

    it('tells a ticket it wrote as opened, and each move by it by the status it went to', async () => {
        const found = await ask([
            issue({
                reporter: {accountId: 'a-1'},
                histories: [moved('100', 'Selected'), moved(101, 'In Progress')],
            }),
        ]);

        assert.deepEqual(found, [
            {
                id: 'ACME-7/created',
                at: '2026-09-29T07:00:00.000Z',
                kind: 'opened',
                key: 'ACME-7',
                reference: 'ACME-7',
                title: 'Download times out',
            },
            {
                id: 'ACME-7/100',
                at: '2026-09-29T08:15:30.000Z',
                kind: 'moved',
                key: 'ACME-7',
                reference: 'ACME-7',
                title: 'Download times out',
                detail: 'Selected',
            },
            {
                id: 'ACME-7/101',
                at: '2026-09-29T08:15:30.000Z',
                kind: 'moved',
                key: 'ACME-7',
                reference: 'ACME-7',
                title: 'Download times out',
                detail: 'In Progress',
            },
        ]);
    });

    it('reads Jira timestamps with any offset as instants', async () => {
        const found = await ask([
            issue({
                histories: [
                    moved('1', 'A', ME, '2026-09-29T10:15:30.000+0200'),
                    moved('2', 'B', ME, '2026-09-28T23:30:00.000-0500'),
                    moved('3', 'C', ME, '2026-12-31T23:59:59.999+0000'),
                    moved('4', 'D', ME, '2026-09-29T10:15:30.000Z'),
                    moved('5', 'E', ME, 'yesterday'),
                ],
            }),
        ]);

        assert.deepEqual(
            found.map(({detail, at}) => [detail, at]),
            [
                ['A', '2026-09-29T08:15:30.000Z'],
                ['B', '2026-09-29T04:30:00.000Z'],
                ['C', '2026-12-31T23:59:59.999Z'],
                ['D', '2026-09-29T10:15:30.000Z'],
            ],
        );
    });

    it('tells the move that finished a ticket as done, or dropped for a resolution given up on', async () => {
        const done = await ask([
            issue({
                status: 'Done',
                category: 'done',
                resolution: 'Fixed',
                histories: [moved('1', 'In Progress'), moved('2', 'Done')],
            }),
        ]);
        const dropped = await ask([
            issue({
                status: 'Closed',
                category: 'done',
                resolution: "Won't Do",
                histories: [moved('3', 'Closed')],
            }),
        ]);

        assert.deepEqual(
            done.map(({kind, detail}) => [kind, detail]),
            [
                ['moved', 'In Progress'],
                ['done', 'Done'],
            ],
        );
        assert.deepEqual(
            dropped.map(({kind, detail}) => [kind, detail]),
            [['dropped', 'Closed']],
        );
    });

    it('tells a move to where the ticket still is as moved while that is not a done status', async () => {
        const found = await ask([issue({histories: [moved('1', 'In Progress')]})]);

        assert.equal(found[0].kind, 'moved');
    });

    it("leaves out others' moves, what was not a move, and tickets written by others", async () => {
        const found = await ask([
            issue({
                reporter: {accountId: 'b-2'},
                histories: [
                    moved('1', 'Done', {accountId: 'b-2'}),
                    moved('2', 'Done', {}),
                    {
                        id: '3',
                        created: '2026-09-29T10:00:00.000+0200',
                        author: ME,
                        items: [{field: 'assignee', toString: 'Ada'}],
                    },
                    {
                        id: '4',
                        created: '2026-09-29T10:00:00.000+0200',
                        author: ME,
                        items: [{field: 'status'}],
                    },
                    {id: '5', created: '2026-09-29T10:00:00.000+0200', author: ME},
                    moved(undefined, 'Done'),
                ],
            }),
            issue({reporter: null}),
        ]);

        assert.deepEqual(found, []);
    });

    it('knows the account on Server by name or key, without an account id', async () => {
        const server = {name: 'ada', key: 'JIRAUSER1'};
        const found = await ask(
            [
                issue({
                    reporter: {name: 'ada', key: 'JIRAUSER1'},
                    histories: [
                        moved('1', 'A', {name: 'ada'}),
                        moved('2', 'B', {key: 'JIRAUSER1'}),
                        moved('3', 'C', {name: 'bob', key: 'JIRAUSER2'}),
                    ],
                }),
            ],
            server,
        );

        assert.deepEqual(
            found.map(({id}) => id),
            ['ACME-7/created', 'ACME-7/1', 'ACME-7/2'],
        );
    });

    it('leaves out a ticket without a key or a summary', async () => {
        const found = await ask([
            {...issue({reporter: ME}), key: undefined},
            issue({reporter: ME, summary: '  '}),
            {},
        ]);

        assert.deepEqual(found, []);
    });

    it('throws for an answer that is not a Jira one, and for a refused sign in', async () => {
        const notJira = [
            {'/rest/api/2/myself': [404] as [number]},
            {'/rest/api/2/myself': [200, ME] as [number, unknown]},
            {
                '/rest/api/2/myself': [200, ME] as [number, unknown],
                '/rest/api/2/search/jql': [200, '<html>'] as [number, unknown],
            },
            {
                '/rest/api/2/myself': [200, ME] as [number, unknown],
                '/rest/api/2/search/jql': [200, {issues: 'none'}] as [number, unknown],
            },
            {
                '/rest/api/2/myself': [200, ME] as [number, unknown],
                '/rest/api/2/search/jql': [502] as [number],
            },
        ];

        for (const routes of notJira) {
            // one at a time, so a failure names its answer
            // oxlint-disable-next-line no-await-in-loop
            await assert.rejects(
                activity(CLOUD, SINCE, undefined, route(routes).request),
                (reason) => !(reason instanceof Refused),
            );
        }

        await assert.rejects(
            activity(CLOUD, SINCE, undefined, route({'/rest/api/2/myself': [401]}).request),
            Refused,
        );
        await assert.rejects(
            activity(
                CLOUD,
                SINCE,
                undefined,
                route({'/rest/api/2/myself': [200, ME], '/rest/api/2/search/jql': [403]}).request,
            ),
            Refused,
        );
    });
});

describe('the Jira module', () => {
    const settings = {
        ...jira.defaults,
        jira: true,
        jiraSite: 'acme.atlassian.net',
        jiraToken: 'x',
    };

    it('fades done tickets, and strikes dropped ones through', () => {
        assert.equal(jira.settled('done'), 'done');
        assert.equal(jira.settled('dropped'), 'dropped');
        assert.equal(jira.settled('open'), undefined);
    });

    it('looks at open tickets again after a day, and at once at a title kept without a status', () => {
        const day = 24 * 60 * 60 * 1000;

        assert.equal(jira.fresh({title: 'x', status: 'open'}), day);
        assert.equal(jira.fresh({title: 'x', status: 'done'}), 7 * day);
        assert.equal(jira.fresh({title: 'x'}), 0);
        assert.equal(jira.fresh(null), 7 * day);
    });

    it('knows tickets, and no other topics', () => {
        assert.equal(jira.matches('ACME-4217'), true);
        assert.equal(jira.matches('#412'), false);
        assert.equal(jira.matches('#auth'), false);
    });

    it('is set up once it has a site and a token, keeping titles per site', () => {
        assert.equal(jira.connect({...settings, jiraSite: ''}, {}), undefined);

        const source = jira.connect(settings, {});

        assert.equal(source.scope, 'https://acme.atlassian.net');
        assert.equal(source.link('ACME-4217'), 'https://acme.atlassian.net/browse/ACME-4217');
    });

    it('starts out off', () => {
        assert.equal(jira.defaults.jira, false);
    });
});
