import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { buildGitState, emptyGitState, getGitApi, GitRepository } from './git';
import { OrionServer, startServer } from './server';

let server: OrionServer | undefined;
let repo: GitRepository | undefined;
let repoListener: vscode.Disposable | undefined;
let gitLoaded = false;
let gitTimer: NodeJS.Timeout | undefined;

function pushGit() {
	if (!server) {
		return;
	}
	server.send({ type: 'git', state: repo ? buildGitState(repo) : emptyGitState() });
}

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
	const type = (message as { type?: string }).type;
	if (type === 'ready') {
		pushGit();
	}
}

export function activate(context: vscode.ExtensionContext) {
	void loadGit();

	const openCockpit = vscode.commands.registerCommand('orion.openCockpit', async () => {
		if (!server) {
			server = await startServer(context.extensionPath, handleMessage);
			await loadGit();
			pushGit();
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
	repoListener?.dispose();
	server?.dispose();
	server = undefined;
}
