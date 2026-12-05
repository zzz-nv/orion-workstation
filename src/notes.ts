import * as fs from 'fs';
import * as path from 'path';

export interface NoteInfo {
	name: string;
	modified: number;
}

const NOTES_DIR = path.join('.orion', 'notes');

export function notesPath(folder: string): string {
	return path.join(folder, NOTES_DIR);
}

/**
 * Keeps .orion/ out of git without touching the committed .gitignore:
 * .git/info/exclude is local to this clone and untracked.
 */
export function ensureExcluded(folder: string): void {
	try {
		const gitDir = path.join(folder, '.git');
		if (!fs.statSync(gitDir).isDirectory()) {
			return;
		}

		const infoDir = path.join(gitDir, 'info');
		fs.mkdirSync(infoDir, { recursive: true });

		const excludePath = path.join(infoDir, 'exclude');
		const current = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
		const alreadyIgnored = current.split(/\r?\n/).some((line) => line.trim() === '.orion/');

		if (!alreadyIgnored) {
			const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
			fs.appendFileSync(excludePath, `${prefix}.orion/\n`);
		}
	} catch {
		// not a git repo, or not writable: notes still work
	}
}

export function listNotes(folder: string): NoteInfo[] {
	const dir = notesPath(folder);
	try {
		return fs
			.readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && /\.(md|html)$/i.test(entry.name))
			.map((entry) => ({
				name: entry.name,
				modified: fs.statSync(path.join(dir, entry.name)).mtimeMs,
			}))
			.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
	} catch {
		return [];
	}
}

/** Only a flat note filename inside the notes folder, never a path. */
function safeName(name: string): string | null {
	const trimmed = name.trim();
	if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
		return null;
	}

	const withExtension = /\.(md|html)$/i.test(trimmed) ? trimmed : `${trimmed}.html`;
	if (withExtension.length <= 5) {
		return null;
	}
	return withExtension;
}

export function readNote(folder: string, name: string): string | null {
	const safe = safeName(name);
	if (!safe) {
		return null;
	}
	try {
		return fs.readFileSync(path.join(notesPath(folder), safe), 'utf8');
	} catch {
		return null;
	}
}

export function writeNote(folder: string, name: string, text: string): boolean {
	const safe = safeName(name);
	if (!safe) {
		return false;
	}
	try {
		fs.mkdirSync(notesPath(folder), { recursive: true });
		fs.writeFileSync(path.join(notesPath(folder), safe), text, 'utf8');
		return true;
	} catch {
		return false;
	}
}

export function createNote(folder: string): NoteInfo | null {
	try {
		fs.mkdirSync(notesPath(folder), { recursive: true });
	} catch {
		return null;
	}

	const existing = new Set(listNotes(folder).map((note) => note.name));
	let name = 'note.html';
	let index = 2;
	while (existing.has(name)) {
		name = `note${index}.html`;
		index += 1;
	}

	return writeNote(folder, name, '') ? { name, modified: Date.now() } : null;
}

export function renameNote(folder: string, from: string, to: string): string | null {
	const source = safeName(from);
	const target = safeName(to);
	if (!source || !target) {
		return null;
	}

	const dir = notesPath(folder);
	const targetPath = path.join(dir, target);
	if (fs.existsSync(targetPath)) {
		return null;
	}

	try {
		fs.renameSync(path.join(dir, source), targetPath);
		return target;
	} catch {
		return null;
	}
}

export function deleteNote(folder: string, name: string): boolean {
	const safe = safeName(name);
	if (!safe) {
		return false;
	}
	try {
		fs.unlinkSync(path.join(notesPath(folder), safe));
		return true;
	} catch {
		return false;
	}
}
