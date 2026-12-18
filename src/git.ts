import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';

const exec = promisify(execFile);

/** git output is decoded here: the extension host's string decoder is broken
 *  in some VS Code builds, so child_process must never do the decoding. */
function execGit(cwd: string, args: string[]): Promise<{ stdout: Buffer; stderr: Buffer }> {
	return new Promise((resolve, reject) => {
		execFile(
			'git',
			args,
			{ cwd, windowsHide: true, env: gitEnv, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
			(error, stdout, stderr) => {
				if (error) {
					(error as { stderr?: string }).stderr = Buffer.from(stderr ?? '').toString('utf8');
					reject(error);
					return;
				}
				resolve({ stdout: Buffer.from(stdout ?? ''), stderr: Buffer.from(stderr ?? '') });
			}
		);
	});
}

/** Network commands must fail instead of waiting on a terminal credential prompt. */
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

export interface GitFile {
	path: string;
	dir: string;
	name: string;
	letter: string;
	added?: number;
	deleted?: number;
}

export interface DiffStat {
	added: number;
	deleted: number;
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
	return execGit(cwd, args).then(() => undefined);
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

async function readNumstat(root: string, staged: boolean): Promise<Map<string, DiffStat>> {
	const args = staged
		? ['diff', '--cached', '--numstat', '--no-renames', '--']
		: ['diff', '--numstat', '--no-renames', '--'];
	const map = new Map<string, DiffStat>();
	let text = '';
	try {
		text = await gitOut(root, args);
	} catch {
		return map;
	}

	for (const line of text.split(/\r?\n/)) {
		if (!line) {
			continue;
		}
		const parts = line.split('\t');
		if (parts.length < 3) {
			continue;
		}
		const added = Number(parts[0]);
		const deleted = Number(parts[1]);
		if (!Number.isFinite(added) || !Number.isFinite(deleted)) {
			continue;
		}
		map.set(parts.slice(2).join('\t'), { added, deleted });
	}
	return map;
}

async function countNewFile(root: string, relativePath: string): Promise<DiffStat | undefined> {
	try {
		const buffer = await fs.promises.readFile(path.join(root, relativePath));
		if (buffer.includes(0)) {
			return undefined;
		}
		const lines = buffer.toString('utf8').split(/\r?\n/);
		if (lines.length > 1 && lines[lines.length - 1] === '') {
			lines.pop();
		}
		return { added: lines.length, deleted: 0 };
	} catch {
		return undefined;
	}
}

/** Adds added/deleted line counts to each file in the git state. */
export async function attachDiffStats(root: string, state: GitState): Promise<GitState> {
	const [unstagedStats, stagedStats] = await Promise.all([readNumstat(root, false), readNumstat(root, true)]);

	const unstaged = await Promise.all(
		state.unstaged.map(async (file) => {
			const stat = file.letter === '?' ? await countNewFile(root, file.path) : unstagedStats.get(file.path);
			return stat ? { ...file, added: stat.added, deleted: stat.deleted } : file;
		})
	);
	const staged = state.staged.map((file) => {
		const stat = stagedStats.get(file.path);
		return stat ? { ...file, added: stat.added, deleted: stat.deleted } : file;
	});

	return { ...state, unstaged, staged };
}

export interface FileDiff {
	text: string;
	binary: boolean;
}

/** Returns a unified diff for one file: staged, unstaged, or an untracked file. */
export async function readFileDiff(root: string, relativePath: string, staged: boolean, untracked: boolean): Promise<FileDiff> {
	if (!staged && untracked) {
		const buffer = await fs.promises.readFile(path.join(root, relativePath));
		if (buffer.includes(0)) {
			return { text: '', binary: true };
		}
		const content = buffer.toString('utf8');
		const lines = content.split(/\r?\n/);
		if (lines.length > 1 && lines[lines.length - 1] === '') {
			lines.pop();
		}
		const body = lines.map((line) => '+' + line).join('\n');
		return {
			text: lines.length > 0 ? `@@ -0,0 +1,${lines.length} @@\n${body}` : '',
			binary: false,
		};
	}

	const args = staged
		? ['diff', '--cached', '--no-color', '--unified=3', '--', relativePath]
		: ['diff', '--no-color', '--unified=3', '--', relativePath];
	const text = await gitOut(root, args);
	const binary = /^Binary files .* differ$/m.test(text) || /^GIT binary patch$/m.test(text);
	return { text, binary };
}

export interface BranchInfo {
	name: string;
	current: boolean;
	remote: boolean;
	upstream?: string;
}

async function gitOut(cwd: string, args: string[]): Promise<string> {
	const { stdout } = await execGit(cwd, args);
	return stdout.toString('utf8');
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
		gitOut(root, ['for-each-ref', '--format=%(refname:short)\t%(upstream:short)', 'refs/heads']),
		gitOut(root, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes']),
		gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ''),
	]);

	const currentName = current.trim();
	const localRows = toLocalBranchRows(locals, currentName).sort(
		(a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name)
	);
	const remoteRows = toBranchRows(remotes, currentName, true).sort((a, b) => a.name.localeCompare(b.name));
	return [...localRows, ...remoteRows];
}

function toLocalBranchRows(text: string, currentName: string): BranchInfo[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line.length > 0)
		.map((line) => {
			const tab = line.indexOf('\t');
			const name = (tab === -1 ? line : line.slice(0, tab)).trim();
			const upstream = (tab === -1 ? '' : line.slice(tab + 1)).trim();
			return {
				name,
				current: name === currentName,
				remote: false,
				...(upstream ? { upstream } : {}),
			};
		})
		.filter((branch) => branch.name.length > 0);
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

export async function hasOriginRemote(root: string): Promise<boolean> {
	const text = await gitOut(root, ['remote']).catch(() => '');
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.some((name) => name === 'origin');
}

async function branchExists(root: string, name: string): Promise<boolean> {
	return gitOut(root, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`])
		.then(() => true)
		.catch(() => false);
}

export async function createBranch(root: string, name: string): Promise<void> {
	const trimmed = name.trim();
	if (!trimmed || trimmed.startsWith('-')) {
		throw new Error('Invalid branch name');
	}
	await gitOut(root, ['check-ref-format', '--branch', trimmed]);
	if (await branchExists(root, trimmed)) {
		throw new Error(`Branch "${trimmed}" already exists`);
	}
	await runGit(root, ['checkout', '-b', trimmed]);
}

export async function branchUpstream(root: string, name: string): Promise<string | null> {
	try {
		const text = await gitOut(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${name}@{upstream}`]);
		return text.trim() || null;
	} catch {
		return null;
	}
}

export async function deleteBranch(root: string, name: string): Promise<void> {
	const trimmed = name.trim();
	if (!trimmed || trimmed.startsWith('-')) {
		throw new Error('Invalid branch name');
	}
	if (!(await branchExists(root, trimmed))) {
		throw new Error(`Branch "${trimmed}" does not exist`);
	}
	const current = await gitOut(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '');
	if (current.trim() === trimmed) {
		throw new Error('Cannot delete the current branch');
	}
	// Safe delete only: unmerged branches are refused by git.
	await runGit(root, ['branch', '-d', trimmed]);
}

export async function deleteRemoteBranch(root: string, upstream: string): Promise<void> {
	const ref = upstream.trim();
	if (!ref || ref.startsWith('-') || ref.startsWith('/')) {
		throw new Error('Invalid remote branch');
	}
	const slash = ref.indexOf('/');
	if (slash <= 0 || slash === ref.length - 1) {
		throw new Error('No remote upstream to delete');
	}
	const exists = await gitOut(root, ['show-ref', '--verify', '--quiet', `refs/remotes/${ref}`])
		.then(() => true)
		.catch(() => false);
	if (!exists) {
		throw new Error(`Remote branch "${ref}" does not exist`);
	}
	const remote = ref.slice(0, slash);
	const remoteBranch = ref.slice(slash + 1);
	await runGit(root, ['push', '--delete', remote, remoteBranch]);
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
	const { stdout } = await execGit(root, ['log', `-n${Math.max(1, count)}`, '--pretty=%h%x1f%ar%x1f%s']);

	return stdout
		.toString('utf8')
		.split(/\r?\n/)
		.filter((line) => line.trim().length > 0)
		.map((line) => {
			const [hash = '', when = '', subject = ''] = line.split('\u001f');
			return { hash, when, subject };
		});
}

export async function commitFileList(root: string): Promise<string[]> {
	const { stdout } = await execGit(root, ['show', '--name-status', '--format=', '--find-renames', 'HEAD']);

	return stdout
		.toString('utf8')
		.split(/\r?\n/)
		.map((line) => line.replace(/\t/g, '  ').trimEnd())
		.filter((line) => line.length > 0);
}

export async function recentCommits(root: string, count: number): Promise<string[]> {
	const { stdout } = await execGit(root, ['log', `-n${Math.max(1, count)}`, '--pretty=%h %s']);

	return stdout
		.toString('utf8')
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
	const { stdout } = await execGit(root, ['rev-list', '--count', 'HEAD']);
	return Number.parseInt(stdout.toString('utf8').trim(), 10) || 0;
}

export async function shortHead(root: string): Promise<string> {
	const { stdout } = await execGit(root, ['rev-parse', '--short', 'HEAD']);
	return stdout.toString('utf8').trim();
}


