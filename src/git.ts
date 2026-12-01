import { execFile } from 'child_process';
import { promisify } from 'util';
import * as vscode from 'vscode';

const exec = promisify(execFile);

/** Network commands must fail instead of waiting on a terminal credential prompt. */
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

export interface GitFile {
	path: string;
	dir: string;
	name: string;
	letter: string;
}

export interface GitState {
	repo: string | null;
	branch: string;
	upstream: string | null;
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
		HEAD?: { name?: string; ahead: number; behind: number; upstream?: { name: string } };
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
	return { repo: null, branch: '', upstream: null, ahead: 0, behind: 0, unstaged: [], staged: [] };
}

export function buildGitState(repo: GitRepository): GitState {
	const head = repo.state.HEAD;

	return {
		repo: repo.rootUri.fsPath,
		branch: head?.name ?? '',
		upstream: head?.upstream?.name ?? null,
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
	return exec('git', args, { cwd, windowsHide: true, env: gitEnv }).then(() => undefined);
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

export interface BranchInfo {
	name: string;
	current: boolean;
	remote: boolean;
}

async function gitOut(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await exec('git', args, { cwd, windowsHide: true, env: gitEnv });
	return stdout;
}

export async function fetchRemote(root: string): Promise<void> {
	await runGit(root, ['fetch', '--quiet']);
}

/** Fast-forward only: never leaves a merge or a conflicted tree behind. */
export async function pullFastForward(root: string): Promise<number> {
	const before = await gitOut(root, ['rev-parse', 'HEAD'])
		.then((out) => out.trim())
		.catch(() => '');

	await runGit(root, ['pull', '--ff-only']);

	const after = await gitOut(root, ['rev-parse', 'HEAD'])
		.then((out) => out.trim())
		.catch(() => '');

	if (!after || before === after) {
		return 0;
	}

	const range = before ? `${before}..${after}` : after;
	const count = Number((await gitOut(root, ['rev-list', '--count', range])).trim());
	return Number.isFinite(count) ? count : 0;
}

export async function listBranches(root: string): Promise<BranchInfo[]> {
	const [locals, remotes, current] = await Promise.all([
		gitOut(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']),
		gitOut(root, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']),
		gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ''),
	]);

	const currentName = current.trim();
	const localRows = toBranchRows(locals, currentName, false);
	const localNames = new Set(localRows.map((branch) => branch.name));

	// A remote ref whose local counterpart exists is the same branch; hide the
	// duplicate and keep only remote-only branches.
	const remoteRows = toBranchRows(remotes, currentName, true).filter(
		(branch) => !localNames.has(branch.name.replace(/^[^/]+\//, ''))
	);

	const rows = [...localRows, ...remoteRows];

	rows.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
	return rows;
}

function toBranchRows(text: string, currentName: string, remote: boolean): BranchInfo[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((name) => {
			if (!name || name.endsWith('/HEAD')) {
				return false;
			}
			// Remote-tracking refs always look like <remote>/<branch>.
			return !remote || name.includes('/');
		})
		.map((name) => ({ name, current: name === currentName, remote }));
}

export async function checkoutBranch(root: string, name: string, remote: boolean): Promise<void> {
	if (!remote) {
		await runGit(root, ['checkout', name]);
		return;
	}

	// Selecting origin/main when a local main exists must switch to the local
	// branch; --track would fail with "branch already exists".
	const localName = name.replace(/^[^/]+\//, '');
	const branches = await listBranches(root);
	const hasLocal = branches.some((branch) => !branch.remote && branch.name === localName);

	await runGit(root, hasLocal ? ['checkout', localName] : ['checkout', '--track', name]);
}

export async function stageAll(root: string): Promise<void> {
	await runGit(root, ['add', '-A']);
}

export async function unstageAll(root: string): Promise<void> {
	try {
		await runGit(root, ['reset', '-q']);
	} catch {
		// Unborn branch: drop everything from the index instead.
		await runGit(root, ['rm', '-r', '--cached', '--ignore-unmatch', '.']);
	}
}

export interface CommitInfo {
	hash: string;
	when: string;
	subject: string;
}

export async function readLog(root: string, count: number): Promise<CommitInfo[]> {
	const { stdout } = await exec('git', ['log', `-n${Math.max(1, count)}`, '--pretty=%h%x1f%ar%x1f%s'], {
		cwd: root,
		windowsHide: true,
	});

	return stdout
		.split(/\r?\n/)
		.filter((line) => line.trim().length > 0)
		.map((line) => {
			const [hash = '', when = '', subject = ''] = line.split('\u001f');
			return { hash, when, subject };
		});
}

export async function commitFileList(root: string): Promise<string[]> {
	const { stdout } = await exec('git', ['show', '--name-status', '--format=', '--find-renames', 'HEAD'], {
		cwd: root,
		windowsHide: true,
	});

	return stdout
		.split(/\r?\n/)
		.map((line) => line.replace(/\t/g, '  ').trimEnd())
		.filter((line) => line.length > 0);
}

export async function recentCommits(root: string, count: number): Promise<string[]> {
	const { stdout } = await exec('git', ['log', `-n${Math.max(1, count)}`, '--pretty=%h %s'], {
		cwd: root,
		windowsHide: true,
	});

	return stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export async function commitChanges(root: string, message: string): Promise<void> {
	await runGit(root, ['commit', '-m', message]);
}

export async function revertCommit(root: string, sha: string): Promise<void> {
	await runGit(root, ['revert', '--no-edit', sha]);
}

export async function resetTo(root: string, sha: string, mode: 'soft' | 'hard'): Promise<void> {
	await runGit(root, ['reset', `--${mode}`, sha]);
}

export async function amendMessage(root: string, message: string): Promise<void> {
	await runGit(root, ['commit', '--amend', '-m', message]);
}

export async function forcePushChanges(root: string): Promise<void> {
	await runGit(root, ['push', '--force-with-lease']);
}

export async function pushChanges(root: string, branch: string, setUpstream: boolean): Promise<void> {
	await runGit(root, setUpstream ? ['push', '-u', 'origin', branch] : ['push']);
}

export async function commitCount(root: string): Promise<number> {
	const { stdout } = await exec('git', ['rev-list', '--count', 'HEAD'], { cwd: root, windowsHide: true });
	return Number.parseInt(stdout.trim(), 10) || 0;
}

export async function shortHead(root: string): Promise<string> {
	const { stdout } = await exec('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, windowsHide: true });
	return stdout.trim();
}
