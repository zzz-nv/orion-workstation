import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { promisify } from 'util';

const exec = promisify(execFile);

export interface ProcessRecord {
	id: string;
	pid: number;
	command: string;
}

function pidsPath(folder: string): string {
	return path.join(folder, '.orion', 'pids.json');
}

export function readProcesses(folder: string): ProcessRecord[] {
	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(pidsPath(folder), 'utf8'));
		if (!Array.isArray(parsed)) {
			return [];
		}
		return parsed.filter((entry): entry is ProcessRecord => {
			const record = entry as Partial<ProcessRecord> | null;
			return (
				Boolean(record) &&
				typeof record?.id === 'string' &&
				typeof record?.pid === 'number' &&
				Number.isInteger(record.pid) &&
				record.pid > 0 &&
				typeof record?.command === 'string' &&
				record.command.trim().length > 0
			);
		});
	} catch {
		return [];
	}
}

export function writeProcesses(folder: string, records: ProcessRecord[]): void {
	try {
		fs.mkdirSync(path.dirname(pidsPath(folder)), { recursive: true });
		fs.writeFileSync(pidsPath(folder), JSON.stringify(records, null, 2), 'utf8');
	} catch {
		// read-only workspace: nothing to persist
	}
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function commandLine(pid: number): Promise<string> {
	try {
		if (process.platform === 'win32') {
			const { stdout } = await exec(
				'powershell',
				['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
				{ windowsHide: true }
			);
			return stdout;
		}
		const { stdout } = await exec('ps', ['-p', String(pid), '-o', 'command=']);
		return stdout;
	} catch {
		return '';
	}
}

async function killTree(pid: number): Promise<void> {
	try {
		if (process.platform === 'win32') {
			await exec('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
		} else {
			try {
				process.kill(-pid, 'SIGKILL');
			} catch {
				process.kill(pid, 'SIGKILL');
			}
		}
	} catch {
		// already gone
	}
}

/**
 * Kills servers left running by a previous session that died without deactivating.
 * Only touches a pid if its command line still matches what we recorded.
 */
export async function reapOrphans(folder: string): Promise<void> {
	const records = readProcesses(folder);
	if (records.length === 0) {
		return;
	}

	// pids.json lives in the workspace, so it is untrusted input. Only a process
	// whose command line is one of our PTY helpers is ours to kill; anything
	// else (a crafted file, a reused PID) is left alone.
	const helper = path.join(__dirname, 'pty-host.js');

	for (const record of records) {
		if (!isAlive(record.pid)) {
			continue;
		}
		const line = await commandLine(record.pid);
		if (!line || !line.includes(helper) || !line.includes(record.command)) {
			continue;
		}
		await killTree(record.pid);
	}

	writeProcesses(folder, []);
}
