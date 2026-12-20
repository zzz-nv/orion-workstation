import * as vscode from 'vscode';

export const UI_SCALES = [0.85, 1, 1.15, 1.3, 1.45, 1.6, 1.75];
export const DEFAULT_UI_SCALE = 1.3;
const UI_SCALE_LABELS = ['50%', '60%', '75%', '100%', '125%', '150%', '200%'];

/** Every order of the three top panels. Widths travel with the panel. */
export const LAYOUTS = [
	'notes-git-servers',
	'notes-servers-git',
	'git-notes-servers',
	'git-servers-notes',
	'servers-notes-git',
	'servers-git-notes',
];
export const DEFAULT_LAYOUT = 'notes-git-servers';
export const HISTORY_LIMIT_MIN = 25;
export const HISTORY_LIMIT_MAX = 1000;
export const DEFAULT_HISTORY_LIMIT = 100;
const PANEL_NAMES: Record<string, string> = { notes: 'Notes', git: 'Git', servers: 'Servers' };
const layoutLabel = (value: string) =>
	value
		.split('-')
		.map((panel) => PANEL_NAMES[panel] ?? panel)
		.join(' \u00b7 ');

export interface SettingOption {
	value: string | number;
	label: string;
}

export interface SettingDef {
	key: string;
	section: string;
	group?: string;
	label: string;
	description?: string;
	type: 'toggle' | 'choice' | 'layout' | 'branches' | 'number' | 'text';
	storage: 'config' | 'store' | 'none';
	options?: SettingOption[];
	min?: number;
	max?: number;
}

/** Every cockpit setting is declared here; the page renders controls from this. */
export const SETTINGS_SCHEMA: SettingDef[] = [
	{
		key: 'layout',
		section: 'cockpit',
		group: 'General',
		label: 'Panel layout',
		type: 'layout',
		storage: 'config',
		options: LAYOUTS.map((value) => ({ value, label: layoutLabel(value) })),
	},
	{
		key: 'uiScale',
		section: 'cockpit',
		group: 'General',
		label: 'UI scale',
		type: 'choice',
		storage: 'config',
		options: UI_SCALES.map((value, index) => ({ value, label: UI_SCALE_LABELS[index] })),
	},
	{
		key: 'followTheme',
		section: 'cockpit',
		group: 'General',
		label: 'Follow VS Code theme',
		description: 'Uses the VS Code theme background and content text colour. Panel chrome, accents, buttons and fonts stay Orion\u2019s',
		type: 'toggle',
		storage: 'config',
	},
	{
		key: 'branches',
		section: 'git',
		label: 'Branches',
		type: 'branches',
		storage: 'none',
	},
	{
		key: 'autoPush',
		section: 'git',
		group: 'Commit',
		label: 'Auto push after commit',
		description: 'Push automatically after every commit',
		type: 'toggle',
		storage: 'store',
	},
	{
		key: 'historyLimit',
		section: 'git',
		group: 'History',
		label: 'History limit',
		description: `How many commits the history view loads`,
		type: 'number',
		storage: 'store',
		min: HISTORY_LIMIT_MIN,
		max: HISTORY_LIMIT_MAX,
	},
	{
		key: 'noteSize',
		section: 'notes',
		group: 'Typing defaults',
		label: 'Default text size',
		description: 'The size new typing starts in',
		type: 'choice',
		storage: 'store',
		options: [
			{ value: '1em', label: 'Normal' },
			{ value: '0.85em', label: 'Small' },
			{ value: '1.15em', label: 'Large' },
			{ value: '1.35em', label: 'Larger' },
			{ value: '1.6em', label: 'Huge' },
			{ value: '2em', label: 'Massive' },
		],
	},
	{
		key: 'noteColor',
		section: 'notes',
		group: 'Typing defaults',
		label: 'Default text colour',
		description: 'The colour new typing starts in',
		type: 'choice',
		storage: 'store',
		options: [
			{ value: '#7aa2f7', label: 'Blue' },
			{ value: '#6fbf73', label: 'Green' },
			{ value: '#ccd3dd', label: 'White' },
			{ value: '#d9a45b', label: 'Amber' },
			{ value: '#e06c75', label: 'Red' },
		],
	},
];

/**
 * Settings kept in the extension's own storage (feature knobs). Config-backed
 * settings live in VS Code configuration instead and are declared above.
 */
export interface Settings {
	autoPush: boolean;
	historyLimit: number;
	noteSize: string;
	noteColor: string;
}

const DEFAULTS: Settings = {
	autoPush: false,
	historyLimit: DEFAULT_HISTORY_LIMIT,
	noteSize: '1em',
	noteColor: '#ccd3dd',
};

const STORAGE_KEY = 'orion.settings';

export class SettingsStore {
	constructor(private readonly memento: vscode.Memento) {}

	get(): Settings {
		const stored = this.memento.get<Partial<Settings>>(STORAGE_KEY, {});
		return { ...DEFAULTS, ...sanitize(stored) };
	}

	/** Applies a change coming from the UI. Unknown keys and wrong types are ignored. */
	async setFromClient(key: string, value: unknown): Promise<Settings> {
		if (!(key in DEFAULTS)) {
			return this.get();
		}

		const defaults = DEFAULTS as unknown as Record<string, unknown>;
		if (typeof value !== typeof defaults[key]) {
			return this.get();
		}

		const next = { ...this.get(), [key]: value } as Settings;
		await this.memento.update(STORAGE_KEY, next);
		return next;
	}
}

function sanitize(stored: Partial<Settings>): Partial<Settings> {
	const result: Record<string, unknown> = {};
	const defaults = DEFAULTS as unknown as Record<string, unknown>;

	for (const [key, value] of Object.entries(stored)) {
		if (typeof value === typeof defaults[key]) {
			result[key] = value;
		}
	}

	return result as Partial<Settings>;
}
