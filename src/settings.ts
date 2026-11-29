import * as vscode from 'vscode';

/**
 * Every cockpit setting lives here. Add a default, add it to the interface,
 * and it is persisted, validated and pushed to the UI automatically.
 */
export interface Settings {
	autoPush: boolean;
}

const DEFAULTS: Settings = {
	autoPush: false,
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
