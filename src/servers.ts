import * as fs from 'fs';
import * as path from 'path';

export interface ServerConfig {
	id: string;
	name: string;
	command: string;
}

export type ServerStatus = 'stopped' | 'running' | 'crashed';

export interface ServerState extends ServerConfig {
	status: ServerStatus;
}

const FILE = path.join('.orion', 'servers.json');

function filePath(folder: string): string {
	return path.join(folder, FILE);
}

function isValid(value: unknown): value is ServerConfig {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.id === 'string' &&
		typeof entry.name === 'string' &&
		typeof entry.command === 'string'
	);
}

export function loadServers(folder: string): ServerConfig[] {
	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(filePath(folder), 'utf8'));
		return Array.isArray(parsed) ? parsed.filter(isValid) : [];
	} catch {
		return [];
	}
}

export function saveServers(folder: string, servers: ServerConfig[]): void {
	try {
		fs.mkdirSync(path.dirname(filePath(folder)), { recursive: true });
		fs.writeFileSync(filePath(folder), JSON.stringify(servers, null, 2), 'utf8');
	} catch {
		// read-only workspace: servers simply won't persist
	}
}
