import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { amendMessage, attachDiffStats, branchUpstream, buildGitState, checkoutBranch, commitChanges, commitCount, commitFileList, createBranch, deleteBranch, deleteRemoteBranch, DiffCache, emptyGitState, fetchRemote, forcePushChanges, getGitApi, GitAPI, GitRepository, hasOriginRemote, listBranches, prefetchFileDiffs, pullFastForward, pushChanges, readFileDiff, readLog, recentCommits, resetTo, revertCommit, shortHead, stageAll, stageFile, unstageAll, unstageFile } from './git';
import { OrionServer, startServer } from './server';
import { reapOrphans, writeProcesses } from './reap';
import { loadServers, saveServers, ServerConfig } from './servers';
import { createNote, deleteNote, ensureExcluded, listNotes, readNote, renameNote, writeNote } from './notes';
import { DEFAULT_HISTORY_LIMIT, DEFAULT_LAYOUT, DEFAULT_UI_SCALE, HISTORY_LIMIT_MAX, HISTORY_LIMIT_MIN, LAYOUTS, SETTINGS_SCHEMA, SettingDef, SettingsStore, UI_SCALES } from './settings';
import { PtySession, startPty } from './pty';
import { resolveThemePalette } from './theme';

let server: OrionServer | undefined;
let pendingView = '';
const COCKPIT_PORT = 47110;
const NOTE_LIMIT = 15;
const TOKEN_KEY = 'orion.token';

function cockpitToken(context: vscode.ExtensionContext): string {
	const saved = context.globalState.get<string>(TOKEN_KEY);
	if (saved) {
		return saved;
	}

	const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
	void context.globalState.update(TOKEN_KEY, token);
	return token;
}
let settings: SettingsStore | undefined;
let repo: GitRepository | undefined;
let repoListener: vscode.Disposable | undefined;
let gitLoaded = false;
let gitTimer: NodeJS.Timeout | undefined;
/** The window asks every minute; a focus event may land sooner, so the gap is shorter. */
const FETCH_MIN_GAP = 30_000;
const FETCH_BACKOFF = 5 * 60_000;
let nextFetchAt = 0;
let fetching = false;
let pollTimer: NodeJS.Timeout | undefined;
let lastSent = '';
let commitWithPushRunning = false;
let activeRunPty: PtySession | undefined;
let activeRunCommand = '';
let activeRunStarted = 0;
let runStopping = false;
let runStopTimer: NodeJS.Timeout | undefined;
let resetting = false;
let resetTimer: NodeJS.Timeout | undefined;
let resetGeneration = 0;
let servers: ServerConfig[] = [];
const runningServers = new Map<string, PtySession>();
const stoppingServers = new Set<string>();
const crashedServers = new Set<string>();

/** All git writes go through this queue so add/commit/push never collide on the index lock. */
let gitQueue: Promise<unknown> = Promise.resolve();

function queueGit(task: () => Promise<void>) {
	gitQueue = gitQueue.then(task).catch((error) => {
		console.error('orion: git task failed', error);
	});
}

let gitApi: GitAPI | undefined;

/** Recovers the repository if the git extension closed and reopened it. */
function resolveRepo(): GitRepository | undefined {
	if (repo) {
		return repo;
	}
	const found = gitApi?.repositories[0];
	if (found) {
		repo = found;
		subscribeToRepo();
	}
	return repo;
}

function withTimeout<T>(promise: PromiseLike<T>, ms: number): Promise<T | undefined> {
	return new Promise((resolve) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				resolve(undefined);
			}
		}, ms);
		Promise.resolve(promise).then(
			(value) => {
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					resolve(value);
				}
			},
			() => {
				if (!settled) {
					settled = true;
					clearTimeout(timer);
					resolve(undefined);
				}
			}
		);
	});
}

let gitPushSeq = 0;
let branchSwitchRunning = false;
let diffPrefetchSeq = 0;
let diffCache: DiffCache | null = null;
let diffCachePromise: Promise<DiffCache> | null = null;
const MAX_FILE_OPERATIONS = 150;
const GIT_STATUS_TIMEOUT_MS = 8000;
const BRANCH_FINISH_TIMEOUT_MS = 15000;

function invalidateDiffCache() {
	diffPrefetchSeq += 1;
	diffCache = null;
	diffCachePromise = null;
}

function startDiffPrefetch(root: string, state: ReturnType<typeof buildGitState>) {
	const seq = ++diffPrefetchSeq;
	diffCache = null;
	// Large change sets (e.g. after a branch switch) fall back to on-demand diffs.
	if (state.unstaged.length + state.staged.length > MAX_FILE_OPERATIONS) {
		diffCache = { unstaged: new Map(), staged: new Map() };
		diffCachePromise = null;
		return;
	}
	const promise = prefetchFileDiffs(root, state).catch((): DiffCache => ({ unstaged: new Map(), staged: new Map() }));
	diffCachePromise = promise;
	void promise.then((cache) => {
		if (seq === diffPrefetchSeq) {
			diffCache = cache;
		}
	});
}

async function lookupCachedDiff(root: string, relativePath: string, staged: boolean, untracked: boolean) {
	const side = staged ? 'staged' : 'unstaged';
	const pending = diffCachePromise;

	if (!diffCache && pending) {
		try {
			await pending;
		} catch {
			// fall through to on-demand
		}
	}

	if (diffCache) {
		const hit = diffCache[side].get(relativePath);
		if (hit) {
			return hit;
		}
	}

	return readFileDiff(root, relativePath, staged, untracked);
}

function sendGitState(state: ReturnType<typeof buildGitState>) {
	if (!server) {
		return;
	}
	const encoded = JSON.stringify(state);
	if (encoded === lastSent) {
		return;
	}
	lastSent = encoded;
	server.send({ type: 'git', state });
}

function pushGit(): Promise<void> {
	if (!server) {
		return Promise.resolve();
	}
	const current = resolveRepo();
	const state = current ? buildGitState(current) : emptyGitState();
	if (!current) {
		sendGitState(state);
		return Promise.resolve();
	}

	const root = current.rootUri.fsPath;
	invalidateDiffCache();
	const seq = ++gitPushSeq;
	const stats =
		state.unstaged.length + state.staged.length > MAX_FILE_OPERATIONS
			? Promise.resolve(state)
			: attachDiffStats(root, state);
	return stats
		.then((full) => {
			if (seq === gitPushSeq) {
				sendGitState(full);
				startDiffPrefetch(root, full);
			}
		})
		.catch(() => {
			if (seq === gitPushSeq) {
				sendGitState(state);
				startDiffPrefetch(root, state);
			}
		});
}

async function pushBranches() {
	const current = resolveRepo();
	if (!current) {
		server?.send({ type: 'branches', list: [], hasRemote: false });
		return;
	}
	const root = current.rootUri.fsPath;
	try {
		const [list, hasRemote] = await Promise.all([listBranches(root), hasOriginRemote(root)]);
		server?.send({ type: 'branches', list, hasRemote });
	} catch (error) {
		sendLog('git', describeError(error, 'could not read branches'), 'error');
	}
}

/** Re-reads the repo, then pushes. Needed after our own writes: the built-in
 *  git extension does not always notice index changes made by another process. */
async function refreshGit() {
	invalidateDiffCache();
	const current = resolveRepo();
	const status = current?.status?.();
	if (status) {
		await withTimeout(status, GIT_STATUS_TIMEOUT_MS);
	}
	await pushGit();
}

/** The git extension already refreshed when this fires, so just push. */
function scheduleGit() {
	invalidateDiffCache();
	if (branchSwitchRunning) {
		return;
	}
	if (gitTimer) {
		clearTimeout(gitTimer);
	}
	gitTimer = setTimeout(pushGit, 120);
}

function subscribeToRepo() {
	repoListener?.dispose();
	repoListener = repo?.state.onDidChange(() => scheduleGit());
}

/** VS Code fetches on its own when this is on; do not duplicate the traffic. */
function autofetchEnabled(): boolean {
	if (!repo) {
		return false;
	}
	return Boolean(vscode.workspace.getConfiguration('git', repo.rootUri).get('autofetch'));
}

/** Refreshes ahead/behind. Cheap enough to run every minute while the window is open. */
async function fetchOnce(): Promise<void> {
	if (!repo || fetching || !repo.state.HEAD?.upstream || Date.now() < nextFetchAt || autofetchEnabled()) {
		return;
	}

	fetching = true;
	nextFetchAt = Date.now() + FETCH_MIN_GAP;

	try {
		await fetchRemote(repo.rootUri.fsPath);
		await refreshGit();
	} catch (error) {
		nextFetchAt = Date.now() + FETCH_BACKOFF;
		sendLog('git', describeError(error, 'fetch failed'), 'error');
	} finally {
		fetching = false;
	}
}

async function loadGit() {
	if (gitLoaded) {
		return;
	}
	gitLoaded = true;

	const api = await getGitApi();
	if (!api) {
		return;
	}
	gitApi = api;

	repo = api.repositories[0];
	api.onDidOpenRepository((opened) => {
		repo = opened;
		subscribeToRepo();
		pushGit();
	});
	api.onDidCloseRepository((closed) => {
		if (repo === closed) {
			repo = undefined;
			pushGit();
		}
	});

	subscribeToRepo();
	pushGit();
	void fetchOnce();
}

function findEdge(): string | undefined {
	const roots = [
		process.env['ProgramFiles(x86)'],
		process.env['ProgramFiles'],
		process.env['LOCALAPPDATA'],
	].filter((root): root is string => Boolean(root));

	for (const root of roots) {
		const candidate = path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
		if (fs.existsSync(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

function openWindow(url: string) {
	const edge = findEdge();

	if (edge) {
		spawn(edge, [`--app=${url}`, '--window-size=1800,1150'], {
			detached: true,
			stdio: 'ignore',
		}).unref();
		return;
	}

	spawn('cmd.exe', ['/c', 'start', '', url], {
		detached: true,
		stdio: 'ignore',
		windowsHide: true,
	}).unref();
}

function readUiScale(): number {
	const value = vscode.workspace.getConfiguration('orion').get<number>('uiScale', DEFAULT_UI_SCALE);
	return UI_SCALES.includes(value) ? value : DEFAULT_UI_SCALE;
}

function readFollowTheme(): boolean {
	return vscode.workspace.getConfiguration('orion').get<boolean>('followTheme', true);
}

function readLayout(): string {
	const value = vscode.workspace.getConfiguration('orion').get<string>('layout', DEFAULT_LAYOUT);
	return LAYOUTS.includes(value) ? value : DEFAULT_LAYOUT;
}

function validSettingValue(def: SettingDef, value: unknown): boolean {
	if (def.type === 'toggle') {
		return typeof value === 'boolean';
	}
	if (def.type === 'choice' || def.type === 'layout') {
		return Boolean(def.options?.some((option) => option.value === value));
	}
	if (def.type === 'number') {
		if (typeof value !== 'number' || !Number.isInteger(value)) {
			return false;
		}
		if (def.min !== undefined && value < def.min) {
			return false;
		}
		if (def.max !== undefined && value > def.max) {
			return false;
		}
		return true;
	}
	if (def.type === 'text') {
		return typeof value === 'string';
	}
	return false;
}

function pushSettings() {
	const state = {
		...(settings?.get() ?? { autoPush: false }),
		uiScale: readUiScale(),
		followTheme: readFollowTheme(),
		layout: readLayout(),
	};
	server?.send({ type: 'settings', state, schema: SETTINGS_SCHEMA });
}

function pushTheme() {
	server?.send({ type: 'theme', surfaces: readFollowTheme() ? resolveThemePalette() : null });
}

function folderPath(): string | undefined {
	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function pushNotes() {
	const folder = folderPath();
	server?.send({ type: 'notes', list: folder ? listNotes(folder) : [] });
}

function pushCwd() {
	const folder = vscode.workspace.workspaceFolders?.[0];
	server?.send({ type: 'cwd', name: folder ? folder.uri.fsPath : '' });
}

function pushServers() {
	server?.send({
		type: 'servers',
		list: servers.map((entry) => ({
			...entry,
			status: runningServers.has(entry.id)
				? 'running'
				: crashedServers.has(entry.id)
					? 'crashed'
					: 'stopped',
		})),
	});
}

function pushRunState() {
	if (activeRunPty && activeRunCommand) {
		server?.send({ type: 'run-state', command: activeRunCommand, startedAt: activeRunStarted });
	}
}

interface CommandPreset {
	group: string;
	label: string;
	command: string;
}

function pushPresets() {
	const folder = folderPath();
	const list: CommandPreset[] = [];

	if (folder) {
		try {
			const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as {
				scripts?: Record<string, string>;
			};
			for (const name of Object.keys(pkg.scripts ?? {})) {
				if (/^(dev|start|preview|serve)/i.test(name)) {
					list.push({ group: 'Project', label: name, command: `npm run ${name}` });
				}
			}
		} catch {
			// no package.json, or unreadable
		}
	}

	const common: Array<{ group: string; label: string; command: string }> = [
		{ group: 'npm', label: 'dev', command: 'npm run dev' },
		{ group: 'npm', label: 'start', command: 'npm start' },
		{ group: 'npx', label: 'vite', command: 'npx vite' },
		{ group: 'npx', label: 'next', command: 'npx next dev' },
		{ group: 'node', label: 'node', command: 'node server.js' },
	];

	for (const entry of common) {
		if (!list.some((preset) => preset.command === entry.command)) {
			list.push(entry);
		}
	}

	server?.send({ type: 'presets', list });
}

function clearRunStopTimer() {
	if (runStopTimer) {
		clearTimeout(runStopTimer);
		runStopTimer = undefined;
	}
}

function clearResetTimer() {
	if (resetTimer) {
		clearTimeout(resetTimer);
		resetTimer = undefined;
	}
}

function finishReset() {
	if (!resetting) {
		return;
	}
	resetting = false;
	clearResetTimer();
	server?.send({ type: 'reset-done' });
}

function checkResetDone() {
	if (resetting && !activeRunPty && runningServers.size === 0) {
		finishReset();
	}
}

/** The panic button: stop the command, every server, and let the page wipe. */
function resetEverything() {
	if (resetting) {
		return;
	}

	resetting = true;
	resetGeneration += 1;

	if (activeRunPty) {
		runStopping = true;
		activeRunPty.cancel();
		clearRunStopTimer();
		server?.send({ type: 'run-stopping' });
	}

	for (const id of [...runningServers.keys()]) {
		stopServerById(id);
	}

	clearResetTimer();
	resetTimer = setTimeout(() => {
		if (!resetting) {
			return;
		}
		resetting = false;
		runStopping = false;
		server?.send({ type: 'reset-failed' });
	}, 5000);

	checkResetDone();
}

function persistPids() {
	const folder = folderPath();
	if (!folder) {
		return;
	}

	const records = [];
	for (const [id, child] of runningServers) {
		const config = servers.find((entry) => entry.id === id);
		if (config && child.pid) {
			records.push({ id, pid: child.pid, command: config.command });
		}
	}

	if (activeRunPty?.pid && activeRunCommand) {
		records.push({ id: 'run', pid: activeRunPty.pid, command: activeRunCommand });
	}

	writeProcesses(folder, records);
}

function startServerById(id: string) {
	const config = servers.find((entry) => entry.id === id);
	const folder = folderPath();

	if (!config || !folder || runningServers.has(id)) {
		return;
	}

	crashedServers.delete(id);
	stoppingServers.delete(id);
	server?.send({
		type: 'server-event',
		name: config.name,
		text: `Starting\u2026 \u2014 ${config.command}`,
		tone: 'plain',
	});

	const session = startPty(folder, config.command, 120, 40, {
		onData: (data) => server?.send({ type: 'term', source: config.name, data }),
		onExit: (code) => {
			runningServers.delete(id);
			const wasStopping = stoppingServers.delete(id);
			const ok = code === 0 || code === null || wasStopping;

			persistPids();

			if (!ok) {
				crashedServers.add(id);
			}

			server?.send({ type: 'term-end', source: config.name, code });
			server?.send({
				type: 'server-event',
				name: config.name,
				text: ok ? `Stopped \u00b7 exit ${code}` : `Crashed \u00b7 exit ${code}`,
				tone: ok ? 'plain' : 'error',
			});
			pushServers();
			checkResetDone();
		},
	});

	if (!session) {
		sendLog(config.name, 'could not start the server', 'error');
		return;
	}

	runningServers.set(id, session);
	persistPids();
	server?.send({
		type: 'server-event',
		name: config.name,
		text: session.pid ? `Running \u00b7 pid ${session.pid}` : 'Running',
		tone: 'ok',
	});
	pushServers();
}

function stopServerById(id: string) {
	const child = runningServers.get(id);
	if (!child) {
		return;
	}
	stoppingServers.add(id);
	child.cancel();
}

function handleMessage(message: unknown) {
	if (!message || typeof message !== 'object') {
		return;
	}
	const payload = message as { type?: string; path?: unknown; message?: unknown; push?: unknown; branch?: unknown; remote?: unknown; key?: unknown; value?: unknown; name?: unknown; text?: unknown; from?: unknown; command?: unknown; id?: unknown; sha?: unknown; mode?: unknown; staged?: unknown; untracked?: unknown; cols?: unknown; rows?: unknown };

	if (payload.type === 'ready') {
		// A new window must always receive a full snapshot, even if the state
		// is identical to what a previous window received.
		lastSent = '';
		pushSettings();
		pushTheme();
		pushCwd();
		pushGit();
		void pushBranches();
		pushNotes();
		pushServers();
		pushRunState();
		pushPresets();
		if (pendingView) {
			server?.send({ type: 'open-view', view: pendingView });
			pendingView = '';
		}
		void fetchOnce();
		return;
	}

	if (payload.type === 'server-save') {
		const folder = folderPath();
		if (!folder) {
			return;
		}

		const name = typeof payload.name === 'string' ? payload.name.trim() : '';
		const command = typeof payload.command === 'string' ? payload.command.trim() : '';
		if (!name || !command) {
			return;
		}

		const id = typeof payload.id === 'string' ? payload.id : '';
		const existing = servers.find((entry) => entry.id === id);

		if (['git', 'cmd', 'all'].includes(name.toLowerCase())) {
			sendLog('servers', `reserved server name: ${name}`, 'error');
			return;
		}

		if (servers.some((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase())) {
			sendLog('servers', `server name already used: ${name}`, 'error');
			return;
		}

		if (!existing && servers.length >= 5) {
			sendLog('servers', 'server limit is 5', 'error');
			return;
		}

		if (existing) {
			existing.name = name;
			existing.command = command;
		} else {
			servers.push({ id: Date.now().toString(36), name, command });
		}

		saveServers(folder, servers);
		pushServers();
		return;
	}

	if (payload.type === 'server-delete' && typeof payload.id === 'string') {
		const folder = folderPath();
		stopServerById(payload.id);
		servers = servers.filter((entry) => entry.id !== payload.id);
		crashedServers.delete(payload.id);
		if (folder) {
			saveServers(folder, servers);
		}
		pushServers();
		return;
	}

	if (payload.type === 'server-start' && typeof payload.id === 'string') {
		startServerById(payload.id);
		return;
	}

	if (payload.type === 'server-stop' && typeof payload.id === 'string') {
		stopServerById(payload.id);
		return;
	}

	if (payload.type === 'server-restart' && typeof payload.id === 'string') {
		const id = payload.id;
		stopServerById(id);
		const generation = resetGeneration;
		setTimeout(() => {
			if (generation === resetGeneration) {
				startServerById(id);
			}
		}, 600);
		return;
	}

	if (payload.type === 'run' && typeof payload.command === 'string') {
		const folder = folderPath();
		const command = payload.command.trim();
		const cols = typeof payload.cols === 'number' ? payload.cols : 100;
		const rows = typeof payload.rows === 'number' ? payload.rows : 30;

		if (!folder || !command) {
			return;
		}

		if (activeRunPty) {
			sendLog('cmd', 'a command is already running', 'error');
			server?.send({ type: 'run-refused' });
			return;
		}

		server?.send({ type: 'run-start', command });

		try {
			const session = startPty(folder, command, cols, rows, {
				onData: (data) => server?.send({ type: 'term', source: 'cmd', data }),
				onExit: (code) => {
					clearRunStopTimer();
					runStopping = false;
					activeRunPty = undefined;
					activeRunCommand = '';
					activeRunStarted = 0;
					persistPids();
					server?.send({ type: 'term-end', source: 'cmd', code });
					server?.send({ type: 'run-end', code });
					checkResetDone();
				},
			}) ?? undefined;

			if (session) {
				activeRunPty = session;
				activeRunCommand = command;
				activeRunStarted = Date.now();
				persistPids();
			}
		} catch (error) {
			activeRunPty = undefined;
			sendLog('cmd', describeError(error, 'could not start the command'), 'error');
			server?.send({ type: 'term-end', source: 'cmd', code: -1 });
			server?.send({ type: 'run-end', code: -1 });
			return;
		}

		if (!activeRunPty) {
			sendLog('cmd', 'could not start the command', 'error');
			server?.send({ type: 'term-end', source: 'cmd', code: -1 });
			server?.send({ type: 'run-end', code: -1 });
		}

		return;
	}

	if (payload.type === 'run-cancel') {
		if (!activeRunPty || runStopping) {
			return;
		}

		runStopping = true;
		const session = activeRunPty;
		session.cancel();
		server?.send({ type: 'run-stopping' });

		clearRunStopTimer();
		runStopTimer = setTimeout(() => {
			if (activeRunPty !== session) {
				return;
			}
			runStopping = false;
			server?.send({ type: 'run-stop-failed' });
		}, 5000);
		return;
	}

	if (payload.type === 'reset-terminal') {
		resetEverything();
		return;
	}

	if (payload.type === 'term-resize' && typeof payload.cols === 'number' && typeof payload.rows === 'number') {
		activeRunPty?.resize(payload.cols, payload.rows);
		return;
	}

	if (payload.type === 'note-create') {
		const folder = folderPath();
		if (!folder) {
			return;
		}
		ensureExcluded(folder);
		if (listNotes(folder).length >= NOTE_LIMIT) {
			return;
		}
		const created = createNote(folder);
		pushNotes();
		if (created) {
			server?.send({ type: 'note', name: created.name, text: '' });
		}
		return;
	}

	if (payload.type === 'note-open' && typeof payload.name === 'string') {
		const folder = folderPath();
		if (!folder) {
			return;
		}
		const text = readNote(folder, payload.name);
		if (text !== null) {
			server?.send({ type: 'note', name: payload.name, text });
		}
		return;
	}

	if (payload.type === 'note-save' && typeof payload.name === 'string' && typeof payload.text === 'string') {
		const folder = folderPath();
		if (folder) {
			writeNote(folder, payload.name, payload.text);
		}
		return;
	}

	if (payload.type === 'note-rename' && typeof payload.from === 'string' && typeof payload.name === 'string') {
		const folder = folderPath();
		if (!folder) {
			return;
		}
		const renamed = renameNote(folder, payload.from, payload.name);
		pushNotes();
		if (renamed) {
			server?.send({ type: 'note-renamed', from: payload.from, name: renamed });
		} else {
			sendLog('notes', 'could not rename note', 'error');
		}
		return;
	}

	if (payload.type === 'note-delete' && typeof payload.name === 'string') {
		const folder = folderPath();
		if (!folder) {
			return;
		}
		if (deleteNote(folder, payload.name)) {
			server?.send({ type: 'note-deleted', name: payload.name });
			pushNotes();
		} else {
			sendLog('notes', 'could not delete note', 'error');
		}
		return;
	}

	if (payload.type === 'set-setting' && typeof payload.key === 'string') {
		const def = SETTINGS_SCHEMA.find((entry) => entry.key === payload.key);
		if (!def || !validSettingValue(def, payload.value)) {
			return;
		}

		if (def.storage === 'config') {
			void Promise.resolve(
				vscode.workspace.getConfiguration('orion').update(def.key, payload.value, vscode.ConfigurationTarget.Global)
			).catch((error) => {
				console.error('orion: could not save setting', error);
			});
			return;
		}

		if (!settings) {
			return;
		}
		settings
			.setFromClient(payload.key, payload.value)
			.then(() => pushSettings())
			.catch((error) => {
				console.error('orion: could not save setting', error);
			});
		return;
	}

	if (payload.type === 'set-ui-scale' && typeof payload.value === 'number') {
		const value = payload.value;
		if (UI_SCALES.includes(value) && value !== readUiScale()) {
			void vscode.workspace.getConfiguration('orion').update('uiScale', value, vscode.ConfigurationTarget.Global);
		}
		return;
	}

	if (payload.type === 'stage' || payload.type === 'unstage') {
		if (!repo || typeof payload.path !== 'string') {
			return;
		}
		const root = repo.rootUri.fsPath;
		const relativePath = payload.path;
		const action = payload.type === 'stage' ? stageFile : unstageFile;

		queueGit(async () => {
			try {
				await action(root, relativePath);
			} catch (error) {
				sendLog('git', describeError(error, 'git action failed'), 'error');
			}
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'git-diff' && typeof payload.path === 'string') {
		const relativePath = payload.path;
		const staged = payload.staged === true;
		const untracked = payload.untracked === true;

		if (!repo) {
			server?.send({ type: 'git-diff', path: relativePath, staged, error: 'No repository' });
			return;
		}

		const root = repo.rootUri.fsPath;
		void (async () => {
			try {
				const diff = await lookupCachedDiff(root, relativePath, staged, untracked);
				server?.send({ type: 'git-diff', path: relativePath, staged, text: diff.text, binary: diff.binary });
			} catch (error) {
				server?.send({
					type: 'git-diff',
					path: relativePath,
					staged,
					error: describeError(error, 'could not read diff'),
				});
			}
		})();
		return;
	}

	if (payload.type === 'git-log') {
		const current = resolveRepo();
		if (!current) {
			server?.send({ type: 'git-log', commits: [] });
			return;
		}
		const requestedLimit = settings?.get().historyLimit;
		const limit =
			typeof requestedLimit === 'number' &&
			Number.isInteger(requestedLimit) &&
			requestedLimit >= HISTORY_LIMIT_MIN &&
			requestedLimit <= HISTORY_LIMIT_MAX
				? requestedLimit
				: DEFAULT_HISTORY_LIMIT;
		readLog(current.rootUri.fsPath, limit)
			.then((commits) => server?.send({ type: 'git-log', commits }))
			.catch((error) => {
				sendLog('git', describeError(error, 'could not read history'), 'error');
			});
		return;
	}

	if (payload.type === 'git-revert' && typeof payload.sha === 'string') {
		if (!repo) {
			return;
		}
		const root = repo.rootUri.fsPath;
		const sha = payload.sha;

		queueGit(async () => {
			try {
				await revertCommit(root, sha);
				sendLog('git', `Reverted "${sha}"`, 'ok');
				if (payload.remote === true) {
					await pushNow(root);
				}
			} catch (error) {
				sendLog('git', describeError(error, 'revert failed'), 'error');
			}
			server?.send({ type: 'revert-done' });
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'git-reset' && typeof payload.sha === 'string' && (payload.mode === 'soft' || payload.mode === 'hard')) {
		if (!repo) {
			return;
		}
		const root = repo.rootUri.fsPath;
		const sha = payload.sha;
		const mode = payload.mode;

		queueGit(async () => {
			try {
				await resetTo(root, sha, mode);
				sendLog('git', `Reset to "${sha}" (${mode})`, 'ok');

				if (payload.remote === true) {
					await forcePushChanges(root);
					sendLog('git', 'Force pushed', 'ok');
				}
			} catch (error) {
				sendLog('git', describeError(error, 'reset failed'), 'error');
			}
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'git-amend' && typeof payload.message === 'string') {
		if (!repo) {
			return;
		}
		const root = repo.rootUri.fsPath;
		const message = payload.message.trim();
		if (!message) {
			return;
		}

		const remote = payload.remote === true;

		queueGit(async () => {
			try {
				await amendMessage(root, message);
				const sha = await shortHead(root);
				sendLog('git', `Amended "${sha}"`, 'ok');
			} catch (error) {
				sendLog('git', describeError(error, 'amend failed'), 'error');
				await refreshGit();
				return;
			}

			if (remote) {
				try {
					await forcePushChanges(root);
					sendLog('git', 'Force pushed', 'ok');
				} catch (error) {
					sendLog('git', describeError(error, 'force push failed'), 'error');
				}
			}

			server?.send({ type: 'amend-done' });
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'stage-all' || payload.type === 'unstage-all') {
		if (!repo) {
			return;
		}
		const root = repo.rootUri.fsPath;
		const action = payload.type === 'stage-all' ? stageAll : unstageAll;

		queueGit(async () => {
			try {
				await action(root);
			} catch (error) {
				sendLog('git', describeError(error, 'git action failed'), 'error');
			}
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'commit') {
		if (!repo) {
			return;
		}
		const root = repo.rootUri.fsPath;
		const commitMessage = typeof payload.message === 'string' ? payload.message.trim() : '';
		const pushAfter = payload.push === true;

		if (!commitMessage) {
			sendLog('git', 'Commit message is empty', 'error');
			return;
		}

		queueGit(async () => {
			let committed = false;
			commitWithPushRunning = pushAfter;
			try {
				await commitChanges(root, commitMessage);
				const sha = await shortHead(root);
				sendLog('git', `Committed "${sha}" "${commitMessage}"`, 'ok');

				const files = await commitFileList(root).catch(() => [] as string[]);
				for (const line of files.slice(0, 100)) {
					sendLog('git', line, 'plain', false, true);
				}
				if (files.length > 100) {
					sendLog('git', `\u2026 ${files.length - 100} more files`, 'plain', false, true);
				}

				committed = true;
			} catch (error) {
				sendLog('git', describeError(error, 'commit failed'), 'error');
			}

			if (committed && pushAfter) {
				await pushNow(root);
			}
			commitWithPushRunning = false;

			server?.send({ type: 'commit-done', ok: committed });
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'branches') {
		void pushBranches();
		return;
	}

	if (payload.type === 'create-branch') {
		if (!repo || typeof payload.branch !== 'string') {
			return;
		}
		const root = repo.rootUri.fsPath;
		const name = payload.branch.trim();
		const push = payload.push === true;

		queueGit(async () => {
			let created = false;
			let ok = false;
			let text = '';
			try {
				await createBranch(root, name);
				created = true;
				if (push) {
					await pushChanges(root, name, true);
				}
				text = push ? `Created and pushed branch "${name}"` : `Created branch "${name}"`;
				ok = true;
				sendLog('git', text, 'ok');
			} catch (error) {
				text =
					created && push
						? `Created branch "${name}" locally, but push failed: ${describeError(error, 'push failed')}`
						: describeError(error, 'could not create branch');
				sendLog('git', text, 'error');
			}
			await refreshGit();
			await pushBranches();
			server?.send({ type: 'branch-result', action: 'create', ok, created, branch: name, text });
		});
		return;
	}

	if (payload.type === 'delete-branch') {
		if (!repo || typeof payload.branch !== 'string') {
			return;
		}
		const root = repo.rootUri.fsPath;
		const name = payload.branch.trim();
		const remote = payload.remote === true;

		queueGit(async () => {
			let deletedLocal = false;
			let ok = false;
			let text = '';
			try {
				const upstream = remote ? await branchUpstream(root, name) : null;
				if (remote && !upstream) {
					throw new Error(`Branch "${name}" has no remote upstream`);
				}
				// Safe delete only: unmerged branches are refused by git.
				await deleteBranch(root, name);
				deletedLocal = true;
				if (remote && upstream) {
					await deleteRemoteBranch(root, upstream);
				}
				text = remote ? `Deleted branch "${name}" locally and on remote` : `Deleted branch "${name}"`;
				ok = true;
				sendLog('git', text, 'ok');
			} catch (error) {
				text = deletedLocal
					? `Deleted branch "${name}" locally, but remote delete failed: ${describeError(error, 'remote delete failed')}`
					: describeError(error, 'could not delete branch');
				sendLog('git', text, 'error');
			}
			await refreshGit();
			await pushBranches();
			server?.send({ type: 'branch-result', action: 'delete', ok, branch: name, remote, text });
		});
		return;
	}

	if (payload.type === 'delete-remote-branch') {
		if (!repo || typeof payload.branch !== 'string') {
			return;
		}
		const root = repo.rootUri.fsPath;
		const ref = payload.branch.trim();

		queueGit(async () => {
			let ok = false;
			let text = '';
			try {
				await deleteRemoteBranch(root, ref);
				text = `Deleted remote branch "${ref}"`;
				ok = true;
				sendLog('git', text, 'ok');
			} catch (error) {
				text = describeError(error, 'could not delete remote branch');
				sendLog('git', text, 'error');
			}
			await refreshGit();
			await pushBranches();
			server?.send({ type: 'branch-result', action: 'delete', ok, branch: ref, remote: true, text });
		});
		return;
	}

	if (payload.type === 'checkout') {
		const branch = typeof payload.branch === 'string' ? payload.branch : '';
		if (!branch) {
			return;
		}
		const current = resolveRepo();
		if (!current) {
			server?.send({ type: 'branch-result', action: 'checkout', ok: false, branch, text: 'No repository' });
			return;
		}
		if (branchSwitchRunning) {
			server?.send({
				type: 'branch-result',
				action: 'checkout',
				ok: false,
				branch,
				text: 'Another branch switch is still in progress',
			});
			return;
		}
		const root = current.rootUri.fsPath;
		const isRemote = payload.remote === true;

		branchSwitchRunning = true;
		if (gitTimer) {
			clearTimeout(gitTimer);
			gitTimer = undefined;
		}

		queueGit(async () => {
			let ok = false;
			let text = '';
			try {
				await checkoutBranch(root, branch, isRemote);
				ok = true;
				text = `Switched to "${branch}"`;
				sendLog('git', `Checked out "${branch}"`, 'ok', false, true);
			} catch (error) {
				text = describeError(error, 'checkout failed');
				sendLog('git', text, 'error');
			}
			// Release the git queue while the slow status refresh runs.
			void (async () => {
				try {
					if (ok) {
						await withTimeout(
							(async () => {
								await refreshGit();
								await pushBranches();
							})(),
							BRANCH_FINISH_TIMEOUT_MS
						);
					}
				} catch {
					// still clear the loading screen below
				} finally {
					branchSwitchRunning = false;
					server?.send({ type: 'branch-result', action: 'checkout', ok, branch, text });
				}
			})();
		});
		return;
	}

	if (payload.type === 'push') {
		if (!repo || commitWithPushRunning) {
			return;
		}
		const root = repo.rootUri.fsPath;
		queueGit(async () => {
			await pushNow(root);
			await refreshGit();
		});
		return;
	}

	if (payload.type === 'git-fetch') {
		void fetchOnce();
		return;
	}

	if (payload.type === 'git-pull') {
		if (!repo) {
			return;
		}
		const root = repo.rootUri.fsPath;
		queueGit(async () => {
			try {
				await repo?.status?.();
			} catch {
				// ignore, use whatever state we have
			}

			const branch = repo?.state.HEAD?.name ?? '';
			const upstream = repo?.state.HEAD?.upstream?.name;

			if (!upstream) {
				sendLog('git', branch ? 'No upstream to pull from' : 'No branch to pull', 'error');
				server?.send({ type: 'pull-done' });
				return;
			}

			try {
				const count = await pullFastForward(root);
				sendLog(
					'git',
					count === 0 ? 'Already up to date' : count === 1 ? 'Pulled 1 commit' : `Pulled ${count} commits`,
					count === 0 ? 'plain' : 'ok'
				);
			} catch (error) {
				const stderr = stderrOf(error);
				if (/fast-forward|diverging/i.test(stderr)) {
					sendLog('git', 'Diverged \u2014 local and remote both moved; needs a merge or rebase', 'error');
				} else {
					const fatal = stderr
						.split(/\r?\n/)
						.map((line) => line.trim())
						.find((line) => /^(fatal|error):/i.test(line));
					sendLog('git', fatal ?? describeError(error, 'pull failed'), 'error');
				}
			}

			server?.send({ type: 'pull-done' });
			await refreshGit();
		});
		return;
	}
}

/** Pushes and reports what happened. Re-reads ahead/behind first so the count is right. */
async function pushNow(root: string): Promise<void> {
	try {
		await repo?.status?.();
	} catch {
		// ignore, use whatever state we have
	}

	const branch = repo?.state.HEAD?.name ?? '';
	const upstream = repo?.state.HEAD?.upstream?.name;

	if (!branch) {
		sendLog('git', 'No branch to push', 'error');
		server?.send({ type: 'push-done', ok: false });
		return;
	}

	const behind = repo?.state.HEAD?.behind ?? 0;
	if (upstream && behind > 0) {
		sendLog('git', 'Behind origin \u2014 pull first', 'error');
		server?.send({ type: 'push-done', ok: false });
		return;
	}

	try {
		let count = repo?.state.HEAD?.ahead ?? 0;
		if (!upstream) {
			count = await commitCount(root);
		}

		await pushChanges(root, branch, !upstream);

		const commits = count > 0 ? await recentCommits(root, Math.min(count, 100)).catch(() => [] as string[]) : [];
		const hashes = commits
			.slice(0, 5)
			.map((commit) => `"${commit.split(/\s+/)[0]}"`)
			.join(' ');
		const label = count === 1 ? '1 commit' : count > 20 ? '20+ commits' : `${count} commits`;
		const tail = count > 5 ? ' \u2026' : '';
		sendLog('git', count > 0 ? `Pushed ${label}${hashes ? ` ${hashes}${tail}` : ''}` : 'Pushed', 'ok');

		for (const commit of commits) {
			sendLog('git', commit, 'plain', false, true);
		}
		if (count > 100) {
			sendLog('git', `\u2026 and ${count - 100} more`, 'plain', false, true);
		}

		server?.send({ type: 'push-done', ok: true });
	} catch (error) {
		sendLog('git', describeError(error, 'push failed'), 'error');
		server?.send({ type: 'push-done', ok: false });
	}
}

function sendLog(source: string, text: string, tone: 'ok' | 'error' | 'plain' | 'stderr' = 'plain', raw = false, detail = false) {
	server?.send({ type: 'log', source, text, tone, raw, detail });
}

function stderrOf(error: unknown): string {
	if (error && typeof error === 'object') {
		const { stderr } = error as { stderr?: unknown };
		if (typeof stderr === 'string') {
			return stderr.trim();
		}
	}
	return '';
}

function describeError(error: unknown, fallback: string): string {
	if (error && typeof error === 'object') {
		const withStderr = error as { stderr?: unknown; message?: unknown };
		if (typeof withStderr.stderr === 'string' && withStderr.stderr.trim()) {
			return withStderr.stderr.trim().split(/\r?\n/)[0];
		}
		if (typeof withStderr.message === 'string' && withStderr.message.trim()) {
			return withStderr.message.trim();
		}
	}
	return fallback;
}

export function activate(context: vscode.ExtensionContext) {
	settings = new SettingsStore(context.globalState);
	void loadGit();

	const workspaceFolder = folderPath();
	if (workspaceFolder) {
		ensureExcluded(workspaceFolder);
		try {
			fs.mkdirSync(path.join(workspaceFolder, '.orion'), { recursive: true });
		} catch {
			// read-only workspace: state is created on demand
		}
		servers = loadServers(workspaceFolder);
		void reapOrphans(workspaceFolder);
	}

	async function ensureServer(): Promise<OrionServer | undefined> {
		if (!server) {
			server = await startServer(context.extensionPath, handleMessage, COCKPIT_PORT, cockpitToken(context));
			await loadGit();
			pushGit();

			// Safety net for changes the git extension's watcher misses (external git
			// commands, index updates from other processes).
			pollTimer = setInterval(() => {
				if (server?.hasClients()) {
					void refreshGit();
				}
			}, 3000);
		}

		return server;
	}

	async function openCockpitWindow(view?: string): Promise<void> {
		const running = await ensureServer();
		if (!running) {
			return;
		}
		if (view) {
			pendingView = view;
		}
		// Same URL every time, so Edge re-focuses the existing app window.
		openWindow(running.url);
		if (view && running.hasClients()) {
			server?.send({ type: 'open-view', view });
			pendingView = '';
		}
	}

	async function reloadCockpit(): Promise<void> {
		const running = await ensureServer();
		if (!running) {
			return;
		}
		if (running.hasClients()) {
			server?.send({ type: 'reload' });
		}
		openWindow(running.url);
	}

	async function openStateFolder(): Promise<void> {
		const folder = folderPath();
		if (!folder) {
			void vscode.window.showWarningMessage('Orion: open a workspace first.');
			return;
		}
		const state = path.join(folder, '.orion');
		try {
			fs.mkdirSync(state, { recursive: true });
		} catch {
			// fall through and try to open it anyway
		}
		await vscode.env.openExternal(vscode.Uri.file(state));
	}

	function showAbout(): void {
		const version = String(context.extension.packageJSON.version ?? '');
		void vscode.window.showInformationMessage(`Orion ${version} \u2014 the developer cockpit.`);
	}

	const openCockpit = vscode.commands.registerCommand('orion.openCockpit', () => openCockpitWindow());

	const actions: Array<{ id: string; label: string; icon: string; description?: string }> = [
		{ id: 'open', label: 'Open Cockpit', icon: 'browser', description: 'Ctrl+Alt+O' },
		{ id: 'settings', label: 'Cockpit Settings', icon: 'settings-gear' },
		{ id: 'reload', label: 'Reload Cockpit', icon: 'refresh' },
		{ id: 'folder', label: 'Open .orion Folder', icon: 'folder' },
		{ id: 'about', label: 'About Orion', icon: 'info' },
	];

	const action = vscode.commands.registerCommand('orion.action', (id: unknown) => {
		switch (id) {
			case 'open':
				return openCockpitWindow();
			case 'settings':
				return openCockpitWindow('settings');
			case 'reload':
				return reloadCockpit();
			case 'folder':
				return openStateFolder();
			case 'about':
				return showAbout();
		}
	});

	const menu = vscode.commands.registerCommand('orion.menu', async () => {
		const pick = await vscode.window.showQuickPick(
			actions.map((entry) => ({
				label: `$(${entry.icon}) ${entry.label}`,
				description: entry.description,
				id: entry.id,
			})),
			{ placeHolder: 'Orion' }
		);
		if (pick) {
			await vscode.commands.executeCommand('orion.action', pick.id);
		}
	});

	const provider: vscode.TreeDataProvider<vscode.TreeItem> = {
		getTreeItem: (item) => item,
		getChildren: () =>
			actions.map((entry) => {
				const item = new vscode.TreeItem(entry.label, vscode.TreeItemCollapsibleState.None);
				item.iconPath = new vscode.ThemeIcon(entry.icon);
				if (entry.description) {
					item.description = entry.description;
				}
				item.command = { command: 'orion.action', title: entry.label, arguments: [entry.id] };
				return item;
			}),
	};

	const tree = vscode.window.createTreeView('zzz-nv.orion-workstation.actions', { treeDataProvider: provider });

	context.subscriptions.push(
		openCockpit,
		action,
		menu,
		tree,
		vscode.window.onDidChangeActiveColorTheme(() => pushTheme()),
		vscode.workspace.onDidChangeWorkspaceFolders(() => {
			pushCwd();
			pushPresets();
		}),
		vscode.workspace.onDidChangeConfiguration((event) => {
			if (event.affectsConfiguration('workbench.colorTheme')) {
				pushTheme();
			}
			if (event.affectsConfiguration('orion.uiScale') || event.affectsConfiguration('orion.layout')) {
				pushSettings();
			}
			if (event.affectsConfiguration('orion.followTheme')) {
				pushSettings();
				pushTheme();
			}
		})
	);
}

export function deactivate() {
	clearRunStopTimer();
	clearResetTimer();
	if (activeRunPty) {
		activeRunPty.cancel();
		activeRunPty = undefined;
	}

	for (const child of runningServers.values()) {
		child.cancel();
	}
	runningServers.clear();

	if (gitTimer) {
		clearTimeout(gitTimer);
	}
	if (pollTimer) {
		clearInterval(pollTimer);
	}
	repoListener?.dispose();
	server?.dispose();
	server = undefined;
}
