import { execFile } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';

const exec = promisify(execFile);

export interface GitFile {
	path: string;
	dir: string;
	name: string;
	letter: string;
}

export interface GitState {
	repo: string | null;
	branch: string;
	ahead: number;
	behind: number;
	unstaged: GitFile[];
	staged: GitFile[];
}

interface GitChange {
	uri: vscode.Uri;
	status: number;
}

export interface GitRepository {
	rootUri: vscode.Uri;
	status(): Promise<void>;
	state: {
		HEAD?: { name?: string; ahead: number; behind: number };
		workingTreeChanges: GitChange[];
		indexChanges: GitChange[];
		onDidChange: vscode.Event<void>;
	};
}

export interface GitAPI {
	repositories: GitRepository[];
	onDidOpenRepository: vscode.Event<GitRepository>;
	onDidCloseRepository: vscode.Event<GitRepository>;
}

interface GitExtension {
	getAPI(version: 1): GitAPI;
}

/** Status enum from the built-in git extension. */
const LETTERS: Record<number, string> = {
	0: 'M',
	1: 'A',
	2: 'D',
	3: 'R',
	4: 'C',
	5: 'M',
	6: 'D',
	7: '?',
	8: '!',
	9: 'A',
	10: 'R',
	11: 'T',
	12: 'A',
	13: 'A',
	14: 'D',
	15: 'D',
	16: 'U',
	17: 'U',
	18: 'U',
};

export function emptyGitState(): GitState {
	return { repo: null, branch: '', ahead: 0, behind: 0, unstaged: [], staged: [] };
}

export function buildGitState(repo: GitRepository): GitState {
	const head = repo.state.HEAD;

	return {
		repo: repo.rootUri.fsPath,
		branch: head?.name ?? '',
		ahead: head?.ahead ?? 0,
		behind: head?.behind ?? 0,
		unstaged: toFiles(repo.state.workingTreeChanges),
		staged: toFiles(repo.state.indexChanges),
	};
}

function toFiles(changes: GitChange[]): GitFile[] {
	return changes
		.map((change) => {
			const relative = vscode.workspace.asRelativePath(change.uri, false);
			const slash = relative.lastIndexOf('/');
			return {
				path: relative,
				dir: slash === -1 ? '' : relative.slice(0, slash + 1),
				name: slash === -1 ? relative : relative.slice(slash + 1),
				letter: LETTERS[change.status] ?? 'M',
			};
		})
		.sort((a, b) => a.path.localeCompare(b.path));
}

export async function getGitApi(): Promise<GitAPI | undefined> {
	const extension = vscode.extensions.getExtension<GitExtension>('vscode.git');
	if (!extension) {
		return undefined;
	}
	const exports = extension.isActive ? extension.exports : await extension.activate();
	return exports.getAPI(1);
}

function runGit(cwd: string, args: string[]): Promise<void> {
	return exec('git', args, { cwd, windowsHide: true }).then(() => undefined);
}

export async function stageFile(root: string, relativePath: string): Promise<void> {
	await runGit(root, ['add', '--', relativePath]);
}

export async function unstageFile(root: string, relativePath: string): Promise<void> {
	try {
		await runGit(root, ['reset', '-q', 'HEAD', '--', relativePath]);
	} catch {
		// Unborn branch: there is no HEAD to reset against.
		await runGit(root, ['rm', '--cached', '--ignore-unmatch', '--', relativePath]);
	}
}

export async function commitChanges(root: string, message: string): Promise<void> {
	await runGit(root, ['commit', '-m', message]);
}

export async function pushChanges(root: string): Promise<void> {
	await runGit(root, ['push']);
}

export async function shortHead(root: string): Promise<string> {
	const { stdout } = await exec('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, windowsHide: true });
	return stdout.trim();
}
