import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { buildGitState, emptyGitState, getGitApi, GitRepository, stageFile, unstageFile } from './git';
import { OrionServer, startServer } from './server';

let server: OrionServer | undefined;
let repo: GitRepository | undefined;
let repoListener: vscode.Disposable | undefined;
let gitLoaded = false;
let gitTimer: NodeJS.Timeout | undefined;
let pollTimer: NodeJS.Timeout | undefined;
let lastSent = '';

function pushGit() {
	if (!server) {
		return;
	}
	const state = repo ? buildGitState(repo) : emptyGitState();
	const encoded = JSON.stringify(state);
	if (encoded === lastSent) {
		return;
	}
	lastSent = encoded;
	server.send({ type: 'git', state });
}

/** Re-reads the repo, then pushes. Needed after our own writes: the built-in
 *  git extension does not always notice index changes made by another process. */
async function refreshGit() {
	try {
		await repo?.status?.();
	} catch {
		// ignore, push whatever state we have
	}
	pushGit();
}

/** The git extension already refreshed when this fires, so just push. */
function scheduleGit() {
	if (gitTimer) {
		clearTimeout(gitTimer);
	}
	gitTimer = setTimeout(pushGit, 120);
}

function subscribeToRepo() {
	repoListener?.dispose();
	repoListener = repo?.state.onDidChange(() => scheduleGit());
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

function handleMessage(message: unknown) {
	if (!message || typeof message !== 'object') {
		return;
	}
	const payload = message as { type?: string; path?: unknown };

	if (payload.type === 'ready') {
		pushGit();
		return;
	}

	if (payload.type === 'stage' || payload.type === 'unstage') {
		if (!repo || typeof payload.path !== 'string') {
			return;
		}
		const root = repo.rootUri.fsPath;
		const action = payload.type === 'stage' ? stageFile : unstageFile;
		action(root, payload.path)
			.then(() => refreshGit())
			.catch((error) => {
				console.error('orion: git action failed', error);
			});
	}
}

export function activate(context: vscode.ExtensionContext) {
	void loadGit();

	const openCockpit = vscode.commands.registerCommand('orion.openCockpit', async () => {
		if (!server) {
			server = await startServer(context.extensionPath, handleMessage);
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

		// Same URL every time, so Edge re-focuses the existing app window.
		openWindow(server.url);
	});

	context.subscriptions.push(openCockpit);
}

export function deactivate() {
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
