const token = document.querySelector('meta[name="orion-token"]').content;

const events = new EventSource('/events?token=' + encodeURIComponent(token));

let hadConnection = false;

events.onopen = () => {
	if (hadConnection) {
		recoverAfterReconnect();
	}
	hadConnection = true;
	send({ type: 'ready' });
};

events.onmessage = (event) => {
	handleMessage(JSON.parse(event.data));
};

function send(message) {
	return fetch('/message?token=' + encodeURIComponent(token), {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(message),
	});
}

const overlayHideTimers = new WeakMap();
const OVERLAY_FADE_MS = 150;

/* Scroll rule: anything opened starts at the top; scroll is not remembered
 * between opens. Exceptions: Notes keep per-note scroll, Console follows output,
 * and the Git changed-files lists keep scroll on updates (reset on branch change). */

function showOverlayElement(el) {
	const pending = overlayHideTimers.get(el);
	if (pending) {
		clearTimeout(pending);
		overlayHideTimers.delete(el);
	}
	if (el.hidden) {
		el.hidden = false;
		el.classList.remove('is-visible');
		void el.offsetWidth;
	}
	requestAnimationFrame(() => el.classList.add('is-visible'));
}

function hideOverlayElement(el) {
	if (el.hidden) {
		return;
	}
	el.classList.remove('is-visible');
	const pending = overlayHideTimers.get(el);
	if (pending) {
		clearTimeout(pending);
	}
	const timer = setTimeout(() => {
		el.hidden = true;
		overlayHideTimers.delete(el);
	}, OVERLAY_FADE_MS);
	overlayHideTimers.set(el, timer);
}

/* ---------- theme ---------- */

const THEME_PROPS = ['--bg', '--content-text'];

function applyTheme(palette) {
	const root = document.documentElement;

	if (!palette) {
		for (const prop of THEME_PROPS) {
			root.style.removeProperty(prop);
		}
		ansiPalette = ANSI_COLORS.slice();
		for (const pane of livePanes.values()) {
			pane.signature = '';
		}
		return;
	}

	for (const [prop, value] of Object.entries(palette.vars || {})) {
		if (typeof value === 'string') {
			root.style.setProperty(prop, value);
		}
	}

	if (Array.isArray(palette.ansi) && palette.ansi.length === 16) {
		ansiPalette = palette.ansi.slice();
	}

	// Live panes are drawn from the palette; force the next tick to redraw them.
	for (const pane of livePanes.values()) {
		pane.signature = '';
	}
}

function handleMessage(message) {
	if (message.type === 'git') {
		renderGit(message.state);
	} else if (message.type === 'log') {
		addEntry({
			source: message.source || 'cmd',
			text: message.text,
			tone: message.tone || 'plain',
			raw: message.raw === true,
			detail: message.detail === true,
		});
	} else if (message.type === 'revert-done') {
		reverting = false;
		updatePushButton();
	} else if (message.type === 'amend-done') {
		amending = false;
		updatePushButton();
	} else if (message.type === 'commit-done') {
		committing = false;
		commitPushing = false;
		pushing = false;
		if (message.ok) {
			commitInput.value = '';
		}
		updateCommitButton();
		updatePushButton();
	} else if (message.type === 'branches') {
		branchHasRemote = Boolean(message.hasRemote);
		renderBranches(Array.isArray(message.list) ? message.list : []);
		if (!branchModal.hidden) {
			branchModalPush.hidden = !branchHasRemote;
			updateBranchModalButtons();
		}
		if (!settingsOverlay.hidden && settingsSection === 'git') {
			renderSettingsSection();
		}
	} else if (message.type === 'branch-result') {
		branchBusy = false;
		const ok = Boolean(message.ok);
		const text = typeof message.text === 'string' && message.text ? message.text : ok ? 'Done' : 'Branch action failed';
		if (message.action === 'checkout') {
			if (ok) {
				endBranchSwitch();
			} else if (branchSwitchActive) {
				showBranchSwitchError(typeof message.branch === 'string' ? message.branch : 'branch', text);
			}
		} else if (message.action === 'create') {
			const created = message.created === true;
			if (ok || created) {
				hideOverlayElement(branchModal);
				branchModalInput.value = '';
			} else if (!branchModal.hidden) {
				branchModalError.textContent = text;
			}
			updateBranchModalButtons();
		}
		if (!settingsOverlay.hidden && settingsSection === 'git') {
			renderSettingsSection();
		}
	} else if (message.type === 'git-diff') {
		handleGitDiff(message);
	} else if (message.type === 'settings') {
		settingsState = message.state || {};
		if (Array.isArray(message.schema)) {
			settingsSchema = message.schema;
		}
		pushAfterCommit = Boolean(settingsState.autoPush);
		updateCommitButton();
		syncUiScale(settingsState.uiScale);
		applyLayout(settingsState.layout);
		syncNoteDefaultsFromSettings();
		if (!settingsOverlay.hidden) {
			syncSettingsSection();
		}
	} else if (message.type === 'cwd') {
		cmdRoot.textContent = message.name || '';
		cmdRoot.title = message.name || '';
	} else if (message.type === 'open-view') {
		if (message.view === 'settings') {
			openSettings();
		}
	} else if (message.type === 'reload') {
		location.reload();
	} else if (message.type === 'run-start') {
		startRunUi(message.command);
	} else if (message.type === 'run-state') {
		resumeRunUi(message.command, message.startedAt);
	} else if (message.type === 'run-stopping') {
		markRunStopping();
	} else if (message.type === 'run-stop-failed') {
		markRunRunning();
	} else if (message.type === 'term') {
		writeTerm(message.source || 'cmd', message.data);
	} else if (message.type === 'term-end') {
		finishLive(message.source || 'cmd', message.code);
	} else if (message.type === 'run-end') {
		endRunUi(message.code);
	} else if (message.type === 'reset-done') {
		resetPending = false;
		resetOutput();
		resetPrompt();
	} else if (message.type === 'reset-failed') {
		resetPending = false;
		if (running) {
			markRunRunning();
		}
		addEntry({ source: 'cmd', text: 'could not stop everything', tone: 'error' });
	} else if (message.type === 'run-refused') {
		setRunStatus('refused', 'err');
	} else if (message.type === 'git-log') {
		historyCommits = message.commits;
		renderHistory();
	} else if (message.type === 'presets') {
		commandPresets = message.list || [];
	} else if (message.type === 'servers') {
		renderServers(message.list);
	} else if (message.type === 'server-event') {
		if (typeof message.text === 'string' && message.text.startsWith('Starting')) {
			followOutput = true;
		}
		addEvent(message.name, message.text, message.tone);
	} else if (message.type === 'theme') {
		applyTheme(message.surfaces);
	} else if (message.type === 'notes') {
		renderNotes(message.list);
	} else if (message.type === 'note') {
		showNote(message.name, message.text);
	} else if (message.type === 'note-renamed') {
		if (noteHistories.has(message.from)) {
			const saved = noteHistories.get(message.from);
			noteHistories.delete(message.from);
			noteHistories.set(message.name, saved);
		}
		if (currentNote === message.from) {
			currentNote = message.name;
			markActiveNote();
		}
	} else if (message.type === 'note-deleted') {
		noteHistories.delete(message.name);
		if (currentNote === message.name) {
			clearEditor(false);
			deferEmptyState();
		}
	} else if (message.type === 'push-done') {
		// A commit with auto push also triggers push-done; keep the button locked
		// until the whole commit sequence reports back.
		if (!committing) {
			pushing = false;
			updatePushButton();
		}
	} else if (message.type === 'pull-done') {
		pulling = false;
		updatePushButton();
	}
}

/* ---------- git ---------- */

const el = {
	branch: document.getElementById('branch'),
	track: document.getElementById('track'),
	trackAhead: document.getElementById('ahead-count'),
	trackBehind: document.getElementById('behind-count'),
	unstaged: document.getElementById('unstaged'),
	staged: document.getElementById('staged'),
	unstagedCount: document.getElementById('unstaged-count'),
	stagedCount: document.getElementById('staged-count'),
	pushCount: document.getElementById('push-count'),
	stageAll: document.getElementById('stage-all'),
	unstageAll: document.getElementById('unstage-all'),
};

let stagedCount = 0;

function statusClass(letter) {
	if (letter === '?') return 'st-u';
	if (letter === 'A') return 'st-a';
	if (letter === 'D') return 'st-d';
	if (letter === 'R' || letter === 'C') return 'st-r';
	return 'st-m';
}

function renderGit(state) {
	if (!state) {
		return;
	}

	el.branch.textContent = state.branch || 'no repo';
	el.track.hidden = !state.branch;

	const branchChanged = Boolean(state.branch) && state.branch !== lastBranchName;

	// The branch list only changes when the branch does, so refresh it then.
	if (branchChanged) {
		lastBranchName = state.branch;
		send({ type: 'branches' });
	}
	el.trackAhead.textContent = '\u2191' + state.ahead;
	el.trackAhead.classList.toggle('has', state.ahead > 0);
	el.trackBehind.textContent = '\u2193' + state.behind;
	el.trackBehind.classList.toggle('has', state.behind > 0);
	el.unstagedCount.textContent = String(state.unstaged.length);
	el.stagedCount.textContent = String(state.staged.length);
	el.pushCount.textContent = state.ahead > 0 ? '\u2191' + state.ahead : '';

	if (activeDiff) {
		collapseFileDiff();
	}
	renderList(el.unstaged, state.unstaged, '+', 'stage');
	renderList(el.staged, state.staged, '\u2212', 'unstage');
	if (branchChanged) {
		// Exception: the changed-files lists keep their scroll on normal updates,
		// but start at the top after switching branches.
		el.unstaged.scrollTop = 0;
		el.staged.scrollTop = 0;
	}

	stagedCount = state.staged.length;
	aheadCount = state.ahead;
	hasUpstream = Boolean(state.upstream);
	el.stageAll.disabled = state.unstaged.length === 0;
	el.unstageAll.disabled = state.staged.length === 0;
	updateCommitButton();
	updatePushButton();
}

el.stageAll.addEventListener('click', () => send({ type: 'stage-all' }));
el.unstageAll.addEventListener('click', () => send({ type: 'unstage-all' }));

const MAX_RENDERED_FILES = 500;

function renderList(container, files, action, kind) {
	const shown = files.slice(0, MAX_RENDERED_FILES);
	const rows = shown.map((file) => buildRow(file, action, kind));
	if (files.length > shown.length) {
		const more = document.createElement('div');
		more.className = 'gmore';
		more.textContent = `\u2026 ${files.length - shown.length} more files`;
		rows.push(more);
	}
	container.replaceChildren(...rows);
}

function buildRow(file, action, kind) {
	const row = document.createElement('div');
	row.className = 'gfile';
	row.title = file.path;

	const status = document.createElement('span');
	status.className = 'st ' + statusClass(file.letter);
	status.textContent = file.letter;

	const pathEl = document.createElement('span');
	pathEl.className = 'gpath';

	if (file.dir) {
		const dir = document.createElement('span');
		dir.className = 'gdir';
		dir.textContent = file.dir;
		pathEl.append(dir);
	}

	const name = document.createElement('span');
	name.className = 'gname';
	name.textContent = file.name;
	pathEl.append(name);

	const stats = document.createElement('span');
	stats.className = 'gstats';
	if (typeof file.added === 'number' && file.added > 0) {
		const add = document.createElement('span');
		add.className = 'is-add';
		add.textContent = `+${file.added}`;
		stats.append(add);
	}
	if (typeof file.deleted === 'number' && file.deleted > 0) {
		const del = document.createElement('span');
		del.className = 'is-del';
		del.textContent = `-${file.deleted}`;
		stats.append(del);
	}

	const button = document.createElement('button');
	button.className = 'gact';
	button.type = 'button';
	button.textContent = action;
	button.addEventListener('click', (event) => {
		event.stopPropagation();
		send({ type: kind, path: file.path });
	});

	row.setAttribute('aria-expanded', 'false');
	row.addEventListener('click', (event) => {
		if (event.shiftKey) {
			send({ type: kind, path: file.path });
			return;
		}
		toggleFileDiff(row, file, kind === 'unstage');
	});

	row.append(status, pathEl, stats, button);
	return row;
}

/* ---------- branches ---------- */

const branchButton = document.getElementById('branch');
const branchPop = document.getElementById('branch-pop');
const branchList = document.getElementById('branch-list');
let branchesOpen = false;
let branchCache = [];
let branchHasRemote = false;
let branchBusy = false;
let lastBranchName = '';

const branchModal = document.getElementById('branch-modal');
const branchModalInput = document.getElementById('branch-modal-input');
const branchModalError = document.getElementById('branch-modal-error');
const branchModalCancel = document.getElementById('branch-modal-cancel');
const branchModalCreate = document.getElementById('branch-modal-create');
const branchModalPush = document.getElementById('branch-modal-push');

const switchOverlay = document.getElementById('switch-overlay');
const switchSpinner = document.getElementById('switch-spinner');
const switchTitle = document.getElementById('switch-title');
const switchDetail = document.getElementById('switch-detail');
const switchClose = document.getElementById('switch-close');
let branchSwitchActive = false;
let switchSlowTimer = undefined;
const SWITCH_SLOW_MS = 12000;

function recoverAfterReconnect() {
	const wasBusy = branchBusy;
	branchBusy = false;
	if (branchSwitchActive || !switchOverlay.hidden) {
		endBranchSwitch();
	}
	if (wasBusy) {
		updateBranchModalButtons();
	}
}

function setBackgroundInert(inert) {
	for (const child of document.body.children) {
		if (child !== switchOverlay && child instanceof HTMLElement) {
			child.inert = inert;
		}
	}
}

function beginBranchSwitch(name) {
	if (branchBusy || branchSwitchActive) {
		return false;
	}
	branchBusy = true;
	branchSwitchActive = true;
	clearTimeout(switchSlowTimer);
	switchOverlay.classList.remove('is-error');
	switchSpinner.hidden = false;
	switchClose.hidden = true;
	switchTitle.textContent = `Switching to ${name}\u2026`;
	switchDetail.textContent = '';
	switchDetail.hidden = true;
	setBackgroundInert(true);
	showOverlayElement(switchOverlay);
	switchOverlay.focus({ preventScroll: true });
	switchSlowTimer = setTimeout(() => {
		if (!branchSwitchActive || !switchOverlay.classList.contains('is-visible')) {
			return;
		}
		switchTitle.textContent = `Still switching to ${name}\u2026`;
		switchDetail.textContent = 'Git is taking longer than expected. Close this to keep using the cockpit while it finishes.';
		switchDetail.hidden = false;
		switchClose.hidden = false;
		switchClose.focus({ preventScroll: true });
	}, SWITCH_SLOW_MS);
	return true;
}

function showBranchSwitchError(name, text) {
	clearTimeout(switchSlowTimer);
	switchSlowTimer = undefined;
	switchOverlay.classList.add('is-error');
	switchSpinner.hidden = true;
	switchTitle.textContent = `Could not switch to ${name}`;
	switchDetail.textContent = text;
	switchDetail.hidden = false;
	switchClose.hidden = false;
	switchClose.focus({ preventScroll: true });
}

function endBranchSwitch() {
	branchSwitchActive = false;
	branchBusy = false;
	clearTimeout(switchSlowTimer);
	switchSlowTimer = undefined;
	if (switchOverlay.contains(document.activeElement)) {
		document.activeElement.blur();
	}
	setBackgroundInert(false);
	hideOverlayElement(switchOverlay);
	switchOverlay.classList.remove('is-error');
}

switchClose.addEventListener('click', endBranchSwitch);

document.addEventListener(
	'keydown',
	(event) => {
		if (!branchSwitchActive) {
			return;
		}
		if (!switchClose.hidden) {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopImmediatePropagation();
				endBranchSwitch();
				return;
			}
			if (event.key === 'Tab' || event.key === 'Enter' || event.key === ' ') {
				return;
			}
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	},
	true
);

function renderBranchLoading() {
	const row = document.createElement('div');
	row.className = 'branch-row is-loading';
	row.textContent = 'loading\u2026';
	branchList.replaceChildren(row);
}

function positionBranchPop() {
	const zone = branchButton.closest('.zone-git');
	if (!zone) {
		return;
	}
	const buttonRect = branchButton.getBoundingClientRect();
	const zoneRect = zone.getBoundingClientRect();
	const popRect = branchPop.getBoundingClientRect();
	const alignedLeft = buttonRect.left - zoneRect.left;
	const maxLeft = Math.max(0, zoneRect.width - popRect.width - 8);
	branchPop.style.left = `${Math.round(Math.max(0, Math.min(alignedLeft, maxLeft)))}px`;
	branchPop.style.top = `${Math.round(buttonRect.bottom - zoneRect.top + 6)}px`;
}

function setBranchesOpen(open) {
	branchesOpen = open;
	branchPop.hidden = !open;
	branchButton.classList.toggle('is-open', open);
	if (open) {
		if (branchCache.length > 0) {
			renderBranches(branchCache);
		} else {
			renderBranchLoading();
		}
		branchList.scrollTop = 0;
		positionBranchPop();
		send({ type: 'branches' });
	}
}

window.addEventListener('resize', () => {
	if (branchesOpen) {
		positionBranchPop();
	}
});

branchButton.addEventListener('click', (event) => {
	event.stopPropagation();
	setBranchesOpen(!branchesOpen);
});

branchPop.addEventListener('click', (event) => {
	event.stopPropagation();
});

document.addEventListener('click', () => {
	if (branchesOpen) {
		setBranchesOpen(false);
	}
});

document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && branchesOpen) {
		setBranchesOpen(false);
	}
});

function renderBranches(list) {
	branchCache = list;
	const localNames = new Set(list.filter((branch) => !branch.remote).map((branch) => branch.name));
	const popup = list.filter(
		(branch) => !branch.remote || !localNames.has(branch.name.replace(/^[^/]+\//, ''))
	);
	branchList.replaceChildren(
		...popup.map((branch) => {
			const row = document.createElement('button');
			row.type = 'button';
			row.className = 'branch-row' + (branch.current ? ' is-current' : '');
			row.textContent = branch.name;
			row.title = branch.name;
			row.addEventListener('click', () => {
				if (branchBusy) {
					return;
				}
				setBranchesOpen(false);
				if (!branch.current) {
					if (!beginBranchSwitch(branch.name)) {
						return;
					}
					send({ type: 'checkout', branch: branch.name, remote: branch.remote });
				}
			});
			return row;
		})
	);
}

/* ---------- branch manager (settings) ---------- */

function updateBranchModalButtons() {
	const disabled = branchBusy || !branchModalInput.value.trim();
	branchModalCreate.disabled = disabled;
	branchModalPush.disabled = disabled;
	branchModalInput.disabled = branchBusy;
	branchModalCancel.disabled = branchBusy;
}

function openBranchModal() {
	if (branchBusy) {
		return;
	}
	branchModalInput.value = '';
	branchModalError.textContent = '';
	branchModalPush.hidden = !branchHasRemote;
	updateBranchModalButtons();
	showOverlayElement(branchModal);
	branchModalInput.focus();
}

function closeBranchModal() {
	if (branchBusy) {
		return;
	}
	hideOverlayElement(branchModal);
	branchModalError.textContent = '';
	branchModalInput.value = '';
}

function submitBranchModal(push) {
	const name = branchModalInput.value.trim();
	if (!name || branchBusy) {
		return;
	}
	branchBusy = true;
	branchModalError.textContent = '';
	updateBranchModalButtons();
	send({ type: 'create-branch', branch: name, push });
}

branchModalInput.addEventListener('input', () => {
	branchModalError.textContent = '';
	updateBranchModalButtons();
});
branchModalInput.addEventListener('keydown', (event) => {
	if (event.key === 'Escape') {
		event.preventDefault();
		event.stopPropagation();
		closeBranchModal();
	} else if (event.key === 'Enter' && !branchBusy) {
		event.preventDefault();
		event.stopPropagation();
		submitBranchModal(false);
	}
});
branchModalCreate.addEventListener('click', () => submitBranchModal(false));
branchModalPush.addEventListener('click', () => submitBranchModal(true));
branchModalCancel.addEventListener('click', closeBranchModal);

document.addEventListener('keydown', (event) => {
	if (branchModal.hidden) {
		return;
	}
	if (event.key === 'Escape') {
		event.preventDefault();
		event.stopImmediatePropagation();
		closeBranchModal();
	}
});

async function deleteLocalBranchFlow(branch) {
	if (branchBusy || branch.current) {
		return;
	}
	const name = branch.name;
	const typed = await typeConfirm(
		`This permanently deletes the local branch "${name}". Type "${name}" to confirm.`,
		'Delete local',
		name,
		'Delete local branch'
	);
	if (!typed) {
		return;
	}
	branchBusy = true;
	renderSettingsSection();
	send({ type: 'delete-branch', branch: name, remote: false });
}

async function deleteRemoteBranchFlow(remoteRef) {
	if (branchBusy) {
		return;
	}
	const typed = await typeConfirm(
		`This deletes the remote branch "${remoteRef}". Type "${remoteRef}" to confirm.`,
		'Delete remote',
		remoteRef,
		'Delete remote branch'
	);
	if (!typed) {
		return;
	}
	branchBusy = true;
	renderSettingsSection();
	send({ type: 'delete-remote-branch', branch: remoteRef });
}

function renderBranchManager() {
	const root = document.createElement('div');
	root.className = 'branch-manager';

	const toolbar = document.createElement('div');
	toolbar.className = 'branch-toolbar';
	const newBranch = document.createElement('button');
	newBranch.type = 'button';
	newBranch.className = 'modal-btn is-primary branch-new-btn';
	newBranch.textContent = 'New branch';
	newBranch.disabled = branchBusy;
	newBranch.addEventListener('click', openBranchModal);
	toolbar.append(newBranch);

	const rows = document.createElement('div');
	rows.className = 'branch-rows';
	const all = branchCache || [];
	const locals = all.filter((branch) => !branch.remote);
	const remotes = all.filter((branch) => branch.remote);
	const localNames = new Set(locals.map((branch) => branch.name));
	const remoteByLocal = new Map();
	for (const remote of remotes) {
		const slash = remote.name.indexOf('/');
		const short = slash === -1 ? remote.name : remote.name.slice(slash + 1);
		if (!remoteByLocal.has(short)) {
			remoteByLocal.set(short, remote.name);
		}
	}
	const remoteOnly = remotes.filter((remote) => {
		const slash = remote.name.indexOf('/');
		return !localNames.has(slash === -1 ? remote.name : remote.name.slice(slash + 1));
	});

	const rowsModel = [
		...locals.map((branch) => ({
			...branch,
			remoteRef: remoteByLocal.get(branch.name) ?? branch.upstream ?? null,
		})),
		...remoteOnly.map((branch) => ({ ...branch })),
	];

	for (const branch of rowsModel) {
		const row = document.createElement('div');
		row.className = 'branch-item' + (branch.current ? ' is-current' : ' is-switchable');
		if (!branch.current) {
			row.title = branch.remote ? `Check out ${branch.name}` : `Switch to ${branch.name}`;
			row.addEventListener('click', (event) => {
				if (branchBusy || event.target.closest('button')) {
					return;
				}
				if (!beginBranchSwitch(branch.name)) {
					return;
				}
				send({ type: 'checkout', branch: branch.name, remote: branch.remote });
			});
		}

		const main = document.createElement('div');
		main.className = 'branch-main';

		const name = document.createElement('span');
		name.className = 'branch-name';
		name.textContent = branch.name;
		name.title = branch.name;
		main.append(name);

		if (branch.current) {
			const currentTag = document.createElement('span');
			currentTag.className = 'branch-tag is-current';
			currentTag.textContent = 'current';
			main.append(currentTag);
		}

		const tags = document.createElement('span');
		tags.className = 'branch-tags';

		if (!branch.remote) {
			const localTag = document.createElement('span');
			localTag.className = 'branch-tag is-local';
			localTag.textContent = 'local';
			tags.append(localTag);
		}

		if (branch.remote || branch.remoteRef) {
			const remoteTag = document.createElement('span');
			remoteTag.className = 'branch-tag is-remote';
			remoteTag.textContent = 'remote';
			tags.append(remoteTag);
		}

		main.append(tags);

		const sub = document.createElement('div');
		sub.className = 'branch-sub';

		const info = document.createElement('span');
		info.className = 'branch-upstream';
		if (branch.remote) {
			info.textContent = 'remote only';
		} else if (branch.remoteRef || branch.upstream) {
			const ref = branch.remoteRef ?? branch.upstream;
			info.textContent = `\u2192 ${ref}`;
			info.title = `Upstream: ${ref}`;
		} else {
			info.textContent = 'local only';
		}
		sub.append(info);

		const actions = document.createElement('span');
		actions.className = 'branch-actions';
		if (branch.current) {
			actions.title = 'The checked out branch cannot be deleted';
		}

		if (!branch.remote) {
			const deleteLocal = document.createElement('button');
			deleteLocal.type = 'button';
			deleteLocal.className = 'modal-btn is-danger branch-delete';
			deleteLocal.textContent = 'Delete local';
			deleteLocal.disabled = branchBusy || branch.current;
			if (!branch.current) {
				deleteLocal.addEventListener('click', (event) => {
					event.stopPropagation();
					void deleteLocalBranchFlow(branch);
				});
			}
			actions.append(deleteLocal);

			if (branch.remoteRef) {
				const deleteRemote = document.createElement('button');
				deleteRemote.type = 'button';
				deleteRemote.className = 'modal-btn is-danger branch-delete';
				deleteRemote.textContent = 'Delete remote';
				deleteRemote.disabled = branchBusy;
				deleteRemote.addEventListener('click', (event) => {
					event.stopPropagation();
					void deleteRemoteBranchFlow(branch.remoteRef);
				});
				actions.append(deleteRemote);
			}
		} else {
			const deleteRemote = document.createElement('button');
			deleteRemote.type = 'button';
			deleteRemote.className = 'modal-btn is-danger branch-delete';
			deleteRemote.textContent = 'Delete remote';
			deleteRemote.disabled = branchBusy;
			deleteRemote.addEventListener('click', (event) => {
				event.stopPropagation();
				void deleteRemoteBranchFlow(branch.name);
			});
			actions.append(deleteRemote);
		}

		sub.append(actions);
		row.append(main, sub);
		rows.append(row);
	}

	if (rowsModel.length === 0) {
		const empty = document.createElement('div');
		empty.className = 'branch-none';
		empty.textContent = 'No branches';
		rows.append(empty);
	}

	root.append(toolbar, rows);
	return root;
}

/* ---------- git diff ---------- */

const gitLists = document.getElementById('git-lists');
let activeDiff = null;
const MAX_DIFF_LINES = 4000;

function diffMessage(text) {
	const message = document.createElement('div');
	message.className = 'diff-empty';
	message.textContent = text;
	return message;
}

function collapseFileDiff() {
	if (!activeDiff) {
		return;
	}
	activeDiff.row.classList.remove('is-expanded');
	activeDiff.row.setAttribute('aria-expanded', 'false');
	activeDiff.container.remove();
	activeDiff = null;
}

function positionFileDiff() {
	if (!activeDiff) {
		return;
	}
	const rowRect = activeDiff.row.getBoundingClientRect();
	const listRect = gitLists.getBoundingClientRect();
	if (rowRect.bottom <= listRect.top || rowRect.top >= listRect.bottom) {
		collapseFileDiff();
		return;
	}
	const top = Math.max(0, rowRect.bottom - listRect.top + 1);
	const maxHeight = Math.max(36, listRect.bottom - rowRect.bottom - 6);
	activeDiff.container.style.top = `${Math.round(top)}px`;
	activeDiff.container.style.maxHeight = `${Math.round(maxHeight)}px`;
}

function toggleFileDiff(row, file, staged) {
	if (activeDiff && activeDiff.row === row) {
		collapseFileDiff();
		return;
	}
	collapseFileDiff();

	const container = document.createElement('div');
	container.className = 'gfile-diff';
	container.replaceChildren(diffMessage('Loading\u2026'));

	row.classList.add('is-expanded');
	row.setAttribute('aria-expanded', 'true');
	gitLists.append(container);
	activeDiff = { path: file.path, staged, row, container };
	positionFileDiff();
	send({ type: 'git-diff', path: file.path, staged, untracked: file.letter === '?' });
}

function parseUnifiedDiff(text) {
	const lines = String(text).split(/\r?\n/);
	if (lines.length > 0 && lines[lines.length - 1] === '') {
		lines.pop();
	}

	const chunks = [];
	let inHunk = false;
	let current = null;
	let oldNo = 0;
	let newNo = 0;

	for (const line of lines) {
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (hunk) {
			oldNo = Number(hunk[1]);
			newNo = Number(hunk[2]);
			inHunk = true;
			current = [];
			chunks.push(current);
			continue;
		}
		if (!inHunk || !current) {
			continue;
		}
		if (line.startsWith('+')) {
			current.push({ type: 'add', old: null, new: newNo++, text: line.slice(1) });
		} else if (line.startsWith('-')) {
			current.push({ type: 'del', old: oldNo++, new: null, text: line.slice(1) });
		} else if (line.startsWith(' ')) {
			oldNo++;
			newNo++;
		}
	}

	return chunks.filter((chunk) => chunk.length > 0);
}

function renderDiff(message) {
	const container = activeDiff.container;
	container.replaceChildren();

	if (message.error) {
		container.append(diffMessage(message.error));
		return;
	}
	if (message.binary) {
		container.append(diffMessage('Binary file \u2014 no text diff'));
		return;
	}

	const chunks = parseUnifiedDiff(message.text || '');
	if (chunks.length === 0) {
		container.append(diffMessage('No changes to show'));
		return;
	}

	let added = 0;
	let removed = 0;
	for (const chunk of chunks) {
		for (const entry of chunk) {
			if (entry.type === 'add') {
				added++;
			} else if (entry.type === 'del') {
				removed++;
			}
		}
	}

	const fragment = document.createDocumentFragment();
	if (added > 0 || removed > 0) {
		const meta = document.createElement('div');
		meta.className = 'diff-meta';
		if (added > 0) {
			const addStat = document.createElement('span');
			addStat.className = 'is-add';
			addStat.textContent = `+${added}`;
			meta.append(addStat);
		}
		if (removed > 0) {
			const delStat = document.createElement('span');
			delStat.className = 'is-del';
			delStat.textContent = `-${removed}`;
			meta.append(delStat);
		}
		fragment.append(meta);
	}

	let rendered = 0;
	let truncated = false;

	for (const chunk of chunks) {
		if (rendered > 0) {
			const gap = document.createElement('div');
			gap.className = 'diff-gap';
			fragment.append(gap);
		}
		for (const entry of chunk) {
			if (rendered >= MAX_DIFF_LINES) {
				truncated = true;
				break;
			}
			rendered++;

			const row = document.createElement('div');
			row.className = 'diff-line is-' + entry.type;

			const oldNoEl = document.createElement('span');
			oldNoEl.className = 'diff-no';
			oldNoEl.textContent = entry.old === null ? '' : String(entry.old);

			const newNoEl = document.createElement('span');
			newNoEl.className = 'diff-no';
			newNoEl.textContent = entry.new === null ? '' : String(entry.new);

			const text = document.createElement('span');
			text.className = 'diff-text';
			text.textContent = entry.text || ' ';

			row.append(oldNoEl, newNoEl, text);
			fragment.append(row);
		}
		if (truncated) {
			fragment.append(diffMessage(`\u2026 diff truncated (${added + removed - MAX_DIFF_LINES} more lines)`));
			break;
		}
	}

	container.append(fragment);
	positionFileDiff();
}

function handleGitDiff(message) {
	if (!activeDiff || message.path !== activeDiff.path || Boolean(message.staged) !== activeDiff.staged) {
		return;
	}
	renderDiff(message);
}

gitLists.addEventListener(
	'scroll',
	(event) => {
		if (activeDiff && event.target !== activeDiff.container) {
			positionFileDiff();
		}
	},
	true
);

window.addEventListener('resize', () => {
	if (activeDiff) {
		positionFileDiff();
	}
});

document.addEventListener('click', (event) => {
	if (!activeDiff) {
		return;
	}
	if (activeDiff.container.contains(event.target) || activeDiff.row.contains(event.target)) {
		return;
	}
	collapseFileDiff();
});

/* ---------- notes ---------- */

/* ---------- notes ---------- */

const noteList = document.getElementById('note-list');
const noteText = document.getElementById('note-text');
const noteNew = document.getElementById('note-new');
const noteDelete = document.getElementById('note-delete');
const noteTools = document.getElementById('note-tools');
const noteEmpty = document.getElementById('note-empty');
const noteEmptyNew = document.getElementById('note-empty-new');
const noteSize = document.getElementById('note-size');
const NOTE_LIMIT = 15;

const QuillCtor = window.Quill && (window.Quill.default || window.Quill);

// Text size is an inline character property, so it can differ inside one line.
// Sizes are inline styles rather than classes, and scale with the UI.
if (QuillCtor) {
	const SizeStyle = QuillCtor.import('attributors/style/size');
	SizeStyle.whitelist = ['0.85em', '1em', '1.15em', '1.35em', '1.6em', '2em'];
	QuillCtor.register(SizeStyle, true);
}

// One editor instance for the life of the page. Quill owns selection, blocks
// and typing; we only load, save and drive its formatting API.
const quill = QuillCtor
	? new QuillCtor(noteText, {
			theme: 'snow',
			modules: { toolbar: false },
			formats: ['header', 'color', 'bold', 'italic', 'underline', 'size'],
			readOnly: true,
		})
	: null;

let currentNote = '';
let saveTimer = undefined;
let loadingNote = false;
const NOTE_SIZES = ['0.85em', '1em', '1.15em', '1.35em', '1.6em', '2em'];
const NOTE_DEFAULT_SIZE = '1em';
const NOTE_COLORS = ['#ccd3dd', '#7aa2f7', '#6fbf73', '#d9a45b', '#e06c75'];
const NOTE_DEFAULT_COLOR = '#ccd3dd';
let armedSize = NOTE_DEFAULT_SIZE;
let armedColor = null;
let appliedNoteSize = NOTE_DEFAULT_SIZE;
let appliedNoteColor = NOTE_DEFAULT_COLOR;

/** Applies changed default size/colour from settings to the armed typing format. */
function syncNoteDefaultsFromSettings() {
	const size = NOTE_SIZES.includes(settingsState.noteSize) ? settingsState.noteSize : NOTE_DEFAULT_SIZE;
	const color = NOTE_COLORS.includes(settingsState.noteColor) ? settingsState.noteColor : NOTE_DEFAULT_COLOR;
	if (size === appliedNoteSize && color === appliedNoteColor) {
		return;
	}
	appliedNoteSize = size;
	appliedNoteColor = color;
	armedSize = size;
	armedColor = color === NOTE_DEFAULT_COLOR ? null : color;
	updateToolState();
}

function isHtmlNote(name) {
	return /\.html$/i.test(name);
}

function baseName(name) {
	return name.replace(/\.(md|html)$/i, '');
}

function updateEmptyState() {
	const empty = !currentNote;
	noteEmpty.hidden = !empty;
	document.querySelector('.notes-body').hidden = empty;
}

function setReadOnly(readOnly) {
	if (quill) {
		quill.enable(!readOnly);
	}
	noteDelete.disabled = readOnly;
	noteTools.classList.toggle('is-disabled', readOnly);
}

noteEmptyNew.addEventListener('click', () => send({ type: 'note-create' }));

function renderNotes(list) {
	noteList.replaceChildren(
		...list.map((note) => {
			const row = document.createElement('div');
			row.className = 'note-item' + (note.name === currentNote ? ' is-active' : '');
			row.textContent = baseName(note.name);
			row.title = note.name;
			row.addEventListener('click', () => openNote(note.name));
			row.addEventListener('dblclick', () => startRename(row, note));
			return row;
		})
	);

	// Keep the rail usable: stop offering new notes once the list is full.
	const full = list.length >= NOTE_LIMIT;
	noteNew.disabled = full;
	noteEmptyNew.disabled = full;

	if (!currentNote && list.length > 0) {
		openNote(list[0].name);
		return;
	}

	if (!currentNote) {
		updateEmptyState();
	}
}

/** Double-click a rail row to rename it in place. */
function startRename(row, note) {
	const current = baseName(note.name);
	const input = document.createElement('input');
	input.className = 'note-rename';
	input.type = 'text';
	input.value = current;
	input.spellcheck = false;
	input.autocomplete = 'off';

	row.replaceChildren(input);
	input.focus();
	input.select();

	let done = false;
	const finish = (commit) => {
		if (done) {
			return;
		}
		done = true;

		const next = input.value.trim();
		if (commit && next && next !== current) {
			flushSave();
			send({ type: 'note-rename', from: note.name, name: next });
		}

		// The host re-renders the list; restore the label in case the rename fails.
		row.textContent = current;
	};

	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') {
			event.preventDefault();
			finish(true);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			finish(false);
		}
	});
	input.addEventListener('blur', () => finish(true));
	input.addEventListener('click', (event) => event.stopPropagation());
	input.addEventListener('dblclick', (event) => event.stopPropagation());
}

const scrollPositions = new Map();
const NOTE_HISTORY_LIMIT = 5;
const noteHistories = new Map();

/** Save the active Quill undo/redo stack before leaving a note. Kept in memory
 *  only, newest 5 notes (LRU), never persisted. */
function saveNoteHistory(name) {
	if (!quill || !quill.history || !name) {
		return;
	}
	const state = {
		undo: quill.history.stack.undo,
		redo: quill.history.stack.redo,
	};
	noteHistories.delete(name);
	noteHistories.set(name, state);
	while (noteHistories.size > NOTE_HISTORY_LIMIT) {
		noteHistories.delete(noteHistories.keys().next().value);
	}
}

function restoreNoteHistory(name) {
	if (!quill || !quill.history) {
		return;
	}
	const history = quill.history;
	history.stack = { undo: [], redo: [] };
	history.currentRange = null;
	history.lastRecorded = 0;
	const state = noteHistories.get(name);
	if (state) {
		noteHistories.delete(name);
		noteHistories.set(name, state);
		history.stack.undo = state.undo;
		history.stack.redo = state.redo;
	}
}

function openNote(name) {
	if (name === currentNote) {
		return;
	}
	if (currentNote) {
		scrollPositions.set(currentNote, noteText.scrollTop);
	}
	flushSave();
	send({ type: 'note-open', name });
}

function showNote(name, text) {
	if (quill) {
		if (currentNote && currentNote !== name) {
			saveNoteHistory(currentNote);
		}
		quill.history.clear();
	}
	currentNote = name;
	loadingNote = true;

	if (quill) {
		quill.setContents([]);
		if (isHtmlNote(name)) {
			if (text && text.trim()) {
				quill.clipboard.dangerouslyPasteHTML(text);
			}
		} else {
			quill.setText(text || '');
		}
		restoreNoteHistory(name);
	} else {
		noteText.textContent = text || '';
	}

	loadingNote = false;
	setReadOnly(false);
	updateToolState();
	markActiveNote();
	updateEmptyState();

	// Restore where this note was scrolled to, once the content has laid out.
	const top = scrollPositions.get(name) || 0;
	requestAnimationFrame(() => {
		noteText.scrollTop = top;
	});
}

function clearEditor(showEmpty = true) {
	if (currentNote) {
		scrollPositions.delete(currentNote);
	}
	currentNote = '';
	if (quill) {
		quill.setContents([]);
		quill.history.clear();
	} else {
		noteText.textContent = '';
	}
	if (showEmpty) {
		// Only the "no notes at all" case needs the controls disabled; toggling
		// them for a delete that will immediately open another note just flickers.
		setReadOnly(true);
		updateEmptyState();
	}
}

/** Deleting a note also triggers a fresh list that may open another note.
 *  Wait a beat before claiming there are no notes, so the empty state does
 *  not flash in between. */
let emptyStateTimer = undefined;

function deferEmptyState() {
	clearTimeout(emptyStateTimer);
	emptyStateTimer = setTimeout(() => {
		if (!currentNote) {
			updateEmptyState();
		}
	}, 200);
}

function markActiveNote() {
	for (const row of noteList.children) {
		row.classList.toggle('is-active', row.title === currentNote);
	}
}

function scheduleSave() {
	if (!currentNote || loadingNote) {
		return;
	}
	clearTimeout(saveTimer);
	saveTimer = setTimeout(flushSave, 400);
}

/** Serialise the editor. An untouched note is saved empty instead of Quill's
 *  <p><br></p> placeholder, and trailing blank lines are dropped: the file
 *  ends at the last visible character. */
function serializeNote() {
	if (!quill) {
		return noteText.innerHTML;
	}

	if (!isHtmlNote(currentNote)) {
		return quill.getText().replace(/\n+$/, '');
	}

	if (quill.getText().trim() === '') {
		return '';
	}

	const holder = document.createElement('div');
	holder.innerHTML = quill.root.innerHTML;

	const hasMedia = (element) => Boolean(element.querySelector('img, video, iframe'));
	const isBlank = (element) => element.textContent.trim() === '' && !hasMedia(element);

	while (holder.lastElementChild && isBlank(holder.lastElementChild)) {
		holder.lastElementChild.remove();
	}
	while (holder.lastChild && holder.lastChild.nodeType === Node.TEXT_NODE && !holder.lastChild.textContent.trim()) {
		holder.lastChild.remove();
	}

	return holder.innerHTML;
}

function flushSave() {
	if (!currentNote || loadingNote) {
		return;
	}
	clearTimeout(saveTimer);
	saveTimer = undefined;

	send({ type: 'note-save', name: currentNote, text: serializeNote() });
}

function updateToolState() {
	if (!quill || !currentNote) {
		return;
	}

	const activeColor = armedColor || '#ccd3dd';
	for (const dot of noteTools.querySelectorAll('.color-dot')) {
		dot.classList.toggle('is-active', dot.dataset.color === activeColor);
	}

	// The size box shows what was chosen, not what the caret happens to sit in.
	noteSize.value = armedSize;
}

if (quill) {
	quill.on('text-change', scheduleSave);
	quill.on('selection-change', () => updateToolState());
	quill.root.addEventListener('blur', flushSave);

	for (const dot of noteTools.querySelectorAll('.color-dot')) {
		dot.addEventListener('mousedown', (event) => event.preventDefault());
		dot.addEventListener('click', () => {
			armedColor = dot.dataset.color;
			quill.format('color', armedColor);
			updateToolState();
		});
	}

	noteSize.addEventListener('change', () => {
		armedSize = noteSize.value || '1em';
		quill.focus();
		quill.format('size', armedSize);
		updateToolState();
	});

	// Typing always uses the chosen size, even inside text that is another size.
	// The browser normally inherits the format of the character before the caret;
	// we override the cursor format before the character is inserted.
	quill.root.addEventListener('keydown', (event) => {
		if (!quill || event.ctrlKey || event.metaKey || event.altKey) {
			return;
		}

		const range = quill.getSelection();
		if (!range || range.length > 0) {
			return;
		}

		if (event.key === 'Enter') {
			requestAnimationFrame(() => {
				quill.format('size', armedSize);
				quill.format('color', armedColor || false);
			});
			return;
		}

		if (event.key.length === 1) {
			quill.format('size', armedSize);
			quill.format('color', armedColor || false);
		}
	});
} else {
	noteTools.classList.add('is-disabled');
}

noteNew.addEventListener('click', () => send({ type: 'note-create' }));

noteDelete.addEventListener('click', async () => {
	if (!currentNote) {
		return;
	}
	const ok = await confirmAction('Delete ' + baseName(currentNote) + '? This cannot be undone.', 'Delete');
	if (ok) {
		send({ type: 'note-delete', name: currentNote });
	}
});

setReadOnly(true);
/* ---------- modal ---------- */

const modal = document.getElementById('modal');
const modalText = document.getElementById('modal-text');
const modalOk = document.getElementById('modal-ok');
const modalCancel = document.getElementById('modal-cancel');
const modalExtra = document.getElementById('modal-extra');
let modalResolve = null;

function confirmAction(text, okLabel, extraLabel, severity = 'danger') {
	modal.className = 'modal-backdrop ' + (severity === 'critical' ? 'is-critical' : 'is-danger');
	modalText.textContent = text;
	modalOk.textContent = okLabel;
	modalExtra.hidden = !extraLabel;
	modalExtra.textContent = extraLabel || '';
	showOverlayElement(modal);
	return new Promise((resolve) => {
		modalResolve = resolve;
	});
}

function closeModal(result) {
	hideOverlayElement(modal);
	const resolve = modalResolve;
	modalResolve = null;
	if (resolve) {
		resolve(result);
	}
}

modalOk.addEventListener('click', () => closeModal('ok'));
modalExtra.addEventListener('click', () => closeModal('extra'));
modalCancel.addEventListener('click', () => closeModal(null));
document.addEventListener('keydown', (event) => {
	if (modal.hidden) {
		return;
	}
	if (event.key === 'Escape') {
		closeModal(null);
	} else if (event.key === 'Enter') {
		closeModal('ok');
	}
});

/* ---------- typed confirmation ---------- */

const phraseModal = document.getElementById('phrase-modal');
const phraseTitle = document.getElementById('phrase-title');
const phraseText = document.getElementById('phrase-text');
const phraseInput = document.getElementById('phrase-input');
const phraseOk = document.getElementById('phrase-ok');
const phraseCancel = document.getElementById('phrase-cancel');
let phraseResolve = null;
let phraseExpected = 'confirm';

function typeConfirm(text, okLabel, expected = 'confirm', title = 'Discard & push') {
	phraseTitle.textContent = title;
	phraseExpected = expected.trim();
	phraseText.textContent = text;
	phraseOk.textContent = okLabel;
	phraseInput.value = '';
	phraseOk.disabled = true;
	showOverlayElement(phraseModal);
	phraseInput.focus();

	return new Promise((resolve) => {
		phraseResolve = resolve;
	});
}

function closePhrase(result) {
	hideOverlayElement(phraseModal);
	const resolve = phraseResolve;
	phraseResolve = null;
	if (resolve) {
		resolve(result);
	}
}

phraseInput.addEventListener('input', () => {
	phraseOk.disabled = phraseInput.value.trim().toLowerCase() !== phraseExpected.toLowerCase();
});
phraseOk.addEventListener('click', () => closePhrase(true));
phraseCancel.addEventListener('click', () => closePhrase(false));
phraseInput.addEventListener('keydown', (event) => {
	if (event.key === 'Escape') {
		closePhrase(false);
	} else if (event.key === 'Enter' && !phraseOk.disabled) {
		closePhrase(true);
	}
});

/* ---------- servers ---------- */

const serverList = document.getElementById('server-list');
const serverAdd = document.getElementById('server-add');
const serverDialog = document.getElementById('server-dialog');
const serverDialogTitle = document.getElementById('server-dialog-title');
const serverNameInput = document.getElementById('server-name');
const serverSave = document.getElementById('server-save');
const serverCancel = document.getElementById('server-cancel');
const serverDelete = document.getElementById('server-delete');
const serverError = document.getElementById('server-error');
const serverCommandError = document.getElementById('server-command-error');
const commandBtn = document.getElementById('server-command-btn');
const commandValue = document.getElementById('server-command-value');
const commandPop = document.getElementById('server-command-pop');
const commandList = document.getElementById('server-command-list');
const customInput = document.getElementById('server-custom');

const RESERVED_NAMES = ['git', 'cmd', 'all'];

let editingServerId = '';
let serverEntries = [];
let commandPresets = [];
let selectedCommand = '';
let customMode = false;

function setCommandLabel() {
	const value = customMode ? 'Custom' : selectedCommand;
	commandValue.textContent = value || 'Choose a command\u2026';
	commandValue.classList.toggle('is-empty', !selectedCommand && !customMode);
}

function renderCommandRows() {
	const nodes = [];
	let lastGroup = '';

	for (const preset of commandPresets) {
		if (preset.group !== lastGroup) {
			lastGroup = preset.group;
			const head = document.createElement('div');
			head.className = 'command-group';
			head.textContent = preset.group;
			nodes.push(head);
		}

		const row = document.createElement('button');
		row.type = 'button';
		row.className = 'command-row' + (!customMode && preset.command === selectedCommand ? ' is-active' : '');
		row.textContent = preset.command;

		row.addEventListener('click', () => {
			customMode = false;
			selectedCommand = preset.command;
			customInput.hidden = true;
			commandPop.hidden = true;
			serverCommandError.textContent = '';
			setCommandLabel();
		});

		nodes.push(row);
	}

	const divider = document.createElement('div');
	divider.className = 'command-divider';

	const custom = document.createElement('button');
	custom.type = 'button';
	custom.className = 'command-row command-custom' + (customMode ? ' is-active' : '');
	custom.textContent = 'Custom';
	custom.addEventListener('click', () => {
		customMode = true;
		selectedCommand = '';
		customInput.hidden = false;
		commandPop.hidden = true;
		customInput.focus();
		setCommandLabel();
	});

	nodes.push(divider, custom);
	commandList.replaceChildren(...nodes);
}

function openCommandPop() {
	renderCommandRows();
	commandPop.hidden = false;
}

function closeCommandPop() {
	commandPop.hidden = true;
}

commandBtn.addEventListener('click', (event) => {
	event.stopPropagation();
	if (commandPop.hidden) {
		openCommandPop();
	} else {
		closeCommandPop();
	}
});

commandPop.addEventListener('click', (event) => event.stopPropagation());

document.addEventListener('click', () => {
	if (!commandPop.hidden) {
		closeCommandPop();
	}
});

customInput.addEventListener('input', setCommandLabel);

function actionButton(glyph, title, disabled, onClick, variant) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'icon-btn' + (variant ? ' ' + variant : '');
	button.textContent = glyph;
	button.title = title;
	button.disabled = disabled;
	button.addEventListener('click', (event) => {
		event.stopPropagation();
		onClick();
	});
	return button;
}

function buildServerRow(entry) {
	const row = document.createElement('div');
	row.className = 'server-row';

	const dot = document.createElement('span');
	dot.className =
		'dot' +
		(entry.status === 'running' ? ' dot-on' : '') +
		(entry.status === 'crashed' ? ' dot-err' : '');

	const name = document.createElement('span');
	name.className = 'server-name';
	name.textContent = entry.name;

	const command = document.createElement('span');
	command.className = 'server-command';
	command.textContent = entry.command;
	command.title = entry.command;

	const actions = document.createElement('span');
	actions.className = 'row-actions';
	const edit = actionButton('\u270e', 'Edit', false, () => openServerDialog(entry));
	edit.classList.add('is-separated');
	actions.append(
		actionButton(
			'\u25b6',
			'Start',
			entry.status === 'running',
			() => send({ type: 'server-start', id: entry.id }),
			'is-start'
		),
		actionButton('\u21bb', 'Restart', entry.status !== 'running', () =>
			send({ type: 'server-restart', id: entry.id })
		),
		actionButton(
			'\u25a0',
			'Stop',
			entry.status !== 'running',
			() => send({ type: 'server-stop', id: entry.id }),
			'is-stop'
		),
		edit
	);

	row.append(dot, name, actions, command);

	return row;
}

function renderServers(list) {
	serverEntries = list;
	const names = list.map((entry) => entry.name).reverse();
	sources = ['git', 'cmd', ...names];

	if (activeSource !== 'all' && !sources.includes(activeSource)) {
		activeSource = 'all';
	}

	renderFilters();
	applyFilter();

	serverList.replaceChildren(...list.map(buildServerRow));
	serverAdd.disabled = list.length >= 5;
}

function openServerDialog(entry) {
	editingServerId = entry ? entry.id : '';
	serverDialogTitle.textContent = entry ? 'Edit server' : 'New server';
	serverError.textContent = '';
	serverCommandError.textContent = '';
	serverDelete.hidden = !entry;

	const defaultPreset = commandPresets[0];
	const defaultCommand = defaultPreset?.command ?? '';
	const defaultTaken = !entry && serverEntries.some((server) => server.command === defaultCommand);

	serverNameInput.value = entry ? entry.name : defaultTaken ? '' : (defaultPreset?.label ?? '');

	customMode = entry ? !commandPresets.some((preset) => preset.command === entry.command) : false;
	selectedCommand = customMode ? '' : entry ? entry.command : defaultTaken ? '' : defaultCommand;
	customInput.value = customMode ? entry.command : '';
	customInput.hidden = !customMode;
	setCommandLabel();

	closeCommandPop();
	showOverlayElement(serverDialog);
	serverNameInput.focus();
}

function closeServerDialog() {
	hideOverlayElement(serverDialog);
	editingServerId = '';
	closeCommandPop();
}

function saveServerDialog() {
	const name = serverNameInput.value.trim();
	const command = customMode ? customInput.value.trim() : selectedCommand.trim();

	serverError.textContent = '';
	serverCommandError.textContent = '';

	if (!name) {
		serverError.textContent = 'name is required';
		serverNameInput.focus();
		return;
	}

	if (RESERVED_NAMES.includes(name.toLowerCase())) {
		serverError.textContent = 'reserved name';
		serverNameInput.focus();
		return;
	}

	if (!command) {
		serverCommandError.textContent = 'command is required';
		return;
	}

	const duplicate = serverEntries.some(
		(entry) => entry.id !== editingServerId && entry.name.toLowerCase() === name.toLowerCase()
	);

	if (duplicate) {
		serverError.textContent = 'name already used';
		return;
	}

	send({ type: 'server-save', id: editingServerId || undefined, name, command });
	closeServerDialog();
}

serverNameInput.addEventListener('input', () => {
	serverError.textContent = '';
});

customInput.addEventListener('input', () => {
	serverCommandError.textContent = '';
});

serverAdd.addEventListener('click', () => openServerDialog());
serverCancel.addEventListener('click', closeServerDialog);
serverSave.addEventListener('click', saveServerDialog);
serverDialog.addEventListener('keydown', (event) => {
	if (event.key === 'Escape') {
		closeServerDialog();
	}
});

for (const input of [serverNameInput, customInput]) {
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Enter') {
			saveServerDialog();
		}
	});
}

serverDelete.addEventListener('click', async () => {
	if (!editingServerId) {
		return;
	}
	const ok = await confirmAction('Delete this server?', 'Delete');
	if (!ok) {
		return;
	}
	send({ type: 'server-delete', id: editingServerId });
	closeServerDialog();
});

/* ---------- terminal ---------- */

const cmdField = document.getElementById('cmd-field');
const cmdEcho = document.getElementById('cmd-echo');
const cmdStatus = document.getElementById('cmd-status');
const cmdRoot = document.getElementById('cmd-root');
const fakeCaret = document.getElementById('fake-caret');
const liveCaret = document.getElementById('live-caret');
const measureCanvas = document.createElement('canvas');
const measureContext = measureCanvas.getContext('2d');

function updateLiveCaret() {
	const focused = document.activeElement === cmdField;
	const collapsed = cmdField.selectionStart === cmdField.selectionEnd;

	if (!focused || !collapsed) {
		liveCaret.hidden = true;
		return;
	}

	const style = getComputedStyle(cmdField);
	measureContext.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;

	const before = cmdField.value.slice(0, cmdField.selectionStart ?? 0);
	const offset = measureContext.measureText(before).width - cmdField.scrollLeft;

	liveCaret.style.transform = `translateX(${offset}px)`;
	liveCaret.hidden = false;
}
let running = false;
let resetPending = false;
let runTick = undefined;
let runStarted = 0;

function setRunStatus(text, tone) {
	cmdStatus.textContent = text;
	cmdStatus.className = 'cmd-status' + (tone ? ' is-' + tone : '');
}

function startRunClock() {
	clearInterval(runTick);
	runTick = setInterval(() => {
		setRunStatus(Math.round((Date.now() - runStarted) / 1000) + 's', 'run');
	}, 250);
}

function startRunUi(command) {
	running = true;
	runStarted = Date.now();
	cmdEcho.textContent = '\u203a ' + command;
	cmdField.value = '';
	cmdField.readOnly = true;
	updateFakeCaret();
	setRunStatus('running', 'run');
	followOutput = true;

	// The pane exists from the start, so even silent commands leave a trace.
	makeLivePane('cmd');
	syncPtySize();
	startRunClock();
}

/** The host still owns a run after a cockpit reload: restore the strip. */
function resumeRunUi(command, startedAt) {
	if (!command) {
		return;
	}

	running = true;
	runStarted = Number(startedAt) || Date.now();
	cmdEcho.textContent = '\u203a ' + command;
	cmdField.readOnly = true;
	updateFakeCaret();
	setRunStatus(Math.round((Date.now() - runStarted) / 1000) + 's', 'run');
	startRunClock();
}

function markRunStopping() {
	clearInterval(runTick);
	runTick = undefined;
	setRunStatus('stopping\u2026', 'run');
}

function markRunRunning() {
	if (!running) {
		return;
	}
	setRunStatus(Math.round((Date.now() - runStarted) / 1000) + 's', 'run');
	startRunClock();
}

function endRunUi(code) {
	running = false;
	clearInterval(runTick);
	runTick = undefined;
	cmdField.readOnly = false;

	const seconds = ((Date.now() - runStarted) / 1000).toFixed(1) + 's';
	if (code === 0) {
		setRunStatus('\u2713 ' + seconds, 'ok');
	} else if (code === null) {
		setRunStatus('cancelled', 'err');
	} else {
		setRunStatus('\u2717 exit ' + code + ' \u00b7 ' + seconds, 'err');
	}

	cmdField.focus();
}

function resetPrompt() {
	cmdEcho.textContent = '\u203a';
	setRunStatus('', '');
	cmdField.value = '';
	updateFakeCaret();
	cmdField.focus();
}

function updateFakeCaret() {
	fakeCaret.hidden = document.activeElement === cmdField || cmdField.value.length > 0;
	updateLiveCaret();
}

document.querySelector('.zone-cmd').addEventListener('click', () => {
	cmdField.focus();
});

cmdField.addEventListener('focus', updateFakeCaret);
cmdField.addEventListener('blur', updateFakeCaret);
cmdField.addEventListener('input', updateFakeCaret);
cmdField.addEventListener('click', updateFakeCaret);
cmdField.addEventListener('keyup', updateFakeCaret);
cmdField.addEventListener('select', updateFakeCaret);

cmdField.addEventListener('keydown', (event) => {	if (running) {
		if (event.ctrlKey && (event.key === 'c' || event.key === 'C')) {
			event.preventDefault();
			send({ type: 'run-cancel' });
			markRunStopping();
		}
		return;
	}

	if (event.key === 'Enter') {
		const command = cmdField.value.trim();
		if (command) {
			send({ type: 'run', command });
		}
	}
});

/* ---------- commit ---------- */

const commitInput = document.getElementById('commit-msg');
const commitButton = document.getElementById('commit-btn');
const pushButton = document.getElementById('push-btn');
const pullButton = document.getElementById('pull-btn');
let committing = false;
let pushing = false;
let pulling = false;
let commitPushing = false;
let amending = false;
let reverting = false;
let aheadCount = 0;
let hasUpstream = false;
let pushAfterCommit = false;

function updateCommitButton() {
	const ready = !committing && stagedCount > 0 && commitInput.value.trim().length > 0;
	commitButton.disabled = !ready;
	commitButton.textContent = committing
		? 'Committing\u2026'
		: pushAfterCommit
			? 'Commit & Push'
			: 'Commit';
}

function submitCommit() {
	const message = commitInput.value.trim();
	if (!message || stagedCount === 0 || committing) {
		return;
	}
	committing = true;
	commitPushing = pushAfterCommit;
	updateCommitButton();
	updatePushButton();
	send({ type: 'commit', message, push: pushAfterCommit });
}

commitInput.addEventListener('input', updateCommitButton);
commitInput.addEventListener('keydown', (event) => {
	if (event.key === 'Enter') {
		submitCommit();
	}
});
commitButton.addEventListener('click', submitCommit);

function updatePullButton() {
	pullButton.disabled = pulling || !hasUpstream || committing || pushing || commitPushing || amending || reverting;
	pullButton.firstChild.textContent = pulling ? 'Pulling ' : 'Pull ';
}

function updatePushButton() {
	pushButton.disabled = pushing || commitPushing || amending || reverting || (aheadCount === 0 && hasUpstream);
	pushButton.firstChild.textContent = pushing ? 'Pushing ' : 'Push ';
	updatePullButton();
}

function submitPull() {
	if (pulling || !hasUpstream) {
		return;
	}
	pulling = true;
	updatePullButton();
	send({ type: 'git-pull' });
}

pullButton.addEventListener('click', submitPull);

/* Keeps ahead/behind fresh while the window is visible; Pull works without it. */
setInterval(() => {
	if (!document.hidden) {
		send({ type: 'git-fetch' });
	}
}, 60_000);

window.addEventListener('focus', () => {
	send({ type: 'git-fetch' });
});

function submitPush() {
	if (pushing || committing || (aheadCount === 0 && hasUpstream)) {
		return;
	}
	pushing = true;
	updatePushButton();
	send({ type: 'push' });
}

pushButton.addEventListener('click', submitPush);

/* ---------- ansi ---------- */

const ANSI_COLORS = [
	'#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
	'#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#e5e5e5',
];

let ansiPalette = ANSI_COLORS.slice();

/* ---------- history ---------- */

const historyBtn = document.getElementById('history-btn');
const historyOverlay = document.getElementById('history-overlay');
const historyClose = document.getElementById('history-close');
const historyList = document.getElementById('history-list');
const historySearch = document.getElementById('history-search');
const commitMenu = document.getElementById('commit-menu');
const promptModal = document.getElementById('prompt-modal');
const promptTitle = document.getElementById('prompt-title');
const promptInput = document.getElementById('prompt-input');
const promptSave = document.getElementById('prompt-save');
const promptExtra = document.getElementById('prompt-extra');
const promptCancel = document.getElementById('prompt-cancel');

let historyCommits = [];
let promptResolve = null;

function closeHistory() {
	hideOverlayElement(historyOverlay);
	commitMenu.hidden = true;
}

function promptAction(title, initial, okLabel, extraLabel) {
	promptTitle.textContent = title;
	promptInput.value = initial;
	promptSave.textContent = okLabel;
	promptExtra.hidden = !extraLabel;
	promptExtra.textContent = extraLabel || '';
	showOverlayElement(promptModal);
	promptInput.focus();
	promptInput.select();

	return new Promise((resolve) => {
		promptResolve = resolve;
	});
}

function closePrompt(value) {
	hideOverlayElement(promptModal);
	const resolve = promptResolve;
	promptResolve = null;
	if (resolve) {
		resolve(value);
	}
}

promptSave.addEventListener('click', () => closePrompt({ text: promptInput.value, remote: false }));
promptExtra.addEventListener('click', () => closePrompt({ text: promptInput.value, remote: true }));
promptCancel.addEventListener('click', () => closePrompt(null));
promptInput.addEventListener('keydown', (event) => {
	if (event.key === 'Enter') {
		closePrompt({ text: promptInput.value, remote: false });
	} else if (event.key === 'Escape') {
		closePrompt(null);
	}
});

async function renameCommit(commit) {
	const result = await promptAction(
		'Rename commit',
		commit.subject,
		'Save',
		hasUpstream ? 'Save & push' : undefined
	);

	if (!result || !result.text.trim()) {
		return;
	}

	closeHistory();
	amending = true;
	updatePushButton();
	send({ type: 'git-amend', message: result.text.trim(), remote: result.remote });
}

async function revertCommitAction(commit) {
	const choice = await confirmAction(
		`Revert ${commit.hash}? This creates a new commit.`,
		'Revert',
		hasUpstream ? 'Revert & push' : undefined
	);

	if (!choice) {
		return;
	}

	closeHistory();
	reverting = true;
	updatePushButton();
	send({ type: 'git-revert', sha: commit.hash, remote: choice === 'extra' });
}

async function resetAction(commit, mode) {
	const text =
		mode === 'hard'
			? `Discard everything after ${commit.hash}? This cannot be undone.`
			: `Move the branch to ${commit.hash}? Later commits disappear, their changes stay staged.`;
	const okLabel = mode === 'hard' ? 'Discard' : 'Reset';
	const extraLabel = hasUpstream ? `${okLabel} & push` : undefined;

	const choice = await confirmAction(text, okLabel, extraLabel);
	if (!choice) {
		return;
	}

	if (choice === 'extra' && mode === 'hard') {
		const typed = await typeConfirm(text, `${okLabel} & push`);
		if (!typed) {
			return;
		}
	}

	closeHistory();
	send({ type: 'git-reset', sha: commit.hash, mode, remote: choice === 'extra' });
}

function menuItem(label, enabled, onClick) {
	const button = document.createElement('button');
	button.type = 'button';
	button.disabled = !enabled;
	button.textContent = label;

	if (enabled && onClick) {
		button.addEventListener('click', (event) => {
			event.stopPropagation();
			commitMenu.hidden = true;
			onClick();
		});
	}

	return button;
}

function openCommitMenu(commit, isHead, x, y) {
	commitMenu.replaceChildren(
		menuItem('Rename commit', isHead, () => renameCommit(commit)),
		menuItem('Revert commit', true, () => revertCommitAction(commit)),
		menuItem('Go back here (keep changes)', true, () => resetAction(commit, 'soft')),
		menuItem('Go back here (discard changes)', true, () => resetAction(commit, 'hard')),
		menuItem('Copy hash', true, () => navigator.clipboard.writeText(commit.hash))
	);

	commitMenu.hidden = false;

	const rect = commitMenu.getBoundingClientRect();
	commitMenu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
	commitMenu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
}

function renderHistory() {
	const query = historySearch.value.trim().toLowerCase();
	const visible = query
		? historyCommits.filter(
				(commit) =>
					commit.hash.toLowerCase().includes(query) || commit.subject.toLowerCase().includes(query)
			)
		: historyCommits;

	const headHash = historyCommits.length > 0 ? historyCommits[0].hash : '';

	historyList.replaceChildren(
		...visible.map((commit) => {
			const row = document.createElement('div');
			row.className = 'commit-row';

			const hash = document.createElement('span');
			hash.className = 'commit-hash';
			hash.textContent = commit.hash;

			const subject = document.createElement('span');
			subject.className = 'commit-subject';
			subject.textContent = commit.subject;

			const when = document.createElement('span');
			when.className = 'commit-when';
			when.textContent = commit.when;

			row.append(hash, subject, when);

			row.addEventListener('contextmenu', (event) => {
				event.preventDefault();
				event.stopPropagation();
				openCommitMenu(commit, commit.hash === headHash, event.clientX, event.clientY);
			});

			return row;
		})
	);
}

historySearch.addEventListener('input', renderHistory);

historyBtn.addEventListener('click', () => {
	showOverlayElement(historyOverlay);
	historyCommits = [];
	historySearch.value = '';
	historyList.scrollTop = 0;
	const loading = document.createElement('div');
	loading.className = 'history-loading';
	loading.textContent = 'Loading\u2026';
	historyList.replaceChildren(loading);
	historySearch.focus();
	send({ type: 'git-log' });
});

historyClose.addEventListener('click', closeHistory);

const settingsOverlay = document.getElementById('settings-overlay');
const settingsClose = document.getElementById('settings-close');
const settingsContent = document.getElementById('settings-content');
const settingsTabs = [...document.querySelectorAll('.settings-tab')];

const settingsLabels = {
	cockpit: 'Cockpit',
	notes: 'Notes',
	git: 'Git',
	servers: 'Servers',
	console: 'Console',
};

const settingsDescriptions = {
	cockpit: 'Layout, scale and theme for the cockpit window.',
	git: 'Create and remove branches without leaving the cockpit.',
};
let settingsSection = 'cockpit';
let settingsSchema = [];
let settingsState = {};

const LAYOUTS = ['notes-git-servers', 'notes-servers-git', 'git-notes-servers', 'git-servers-notes', 'servers-notes-git', 'servers-git-notes'];
const DEFAULT_LAYOUT = 'notes-git-servers';
const LAYOUT_PANEL_WIDTHS = { notes: 47, git: 33, servers: 20 };

function applyLayout(value) {
	const cockpit = document.querySelector('.cockpit');
	if (!cockpit) {
		return;
	}
	cockpit.dataset.layout = LAYOUTS.includes(value) ? value : DEFAULT_LAYOUT;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const LAYOUT_ICON_START_X = 58;
const LAYOUT_ICON_PANEL_GAP = 14;
const LAYOUT_ICON_PANEL_SPACE = 1056;

function svgNode(tag, attrs) {
	const node = document.createElementNS(SVG_NS, tag);
	for (const [key, value] of Object.entries(attrs || {})) {
		node.setAttribute(key, String(value));
	}
	return node;
}

function panelGlyph(panel, tx, ty) {
	const g = svgNode('g', { transform: `translate(${tx},${ty})` });

	if (panel === 'notes') {
		g.append(
			svgNode('path', {
				d: 'M-31 -43 H13 L34 -22 V42 Q34 49 27 49 H-31 Q-38 49 -38 42 V-36 Q-38 -43 -31 -43 Z',
				class: 'lp-icon',
			}),
			svgNode('path', { d: 'M13 -43 V-22 H34', class: 'lp-cut-line' }),
			svgNode('path', { d: 'M-22 -12 H18 M-22 5 H18 M-22 22 H9', class: 'lp-cut-line' })
		);
	} else if (panel === 'git') {
		g.setAttribute('class', 'lp-glyph-stroke');
		g.append(
			svgNode('path', { d: 'M-20 -34 V34' }),
			svgNode('path', { d: 'M-20 2 C-20 -7 3 -7 20 -25' }),
			svgNode('circle', { cx: -20, cy: -36, r: 10, class: 'lp-cut-fill' }),
			svgNode('circle', { cx: -20, cy: 36, r: 10, class: 'lp-cut-fill' }),
			svgNode('circle', { cx: 22, cy: -28, r: 10, class: 'lp-cut-fill' })
		);
	} else if (panel === 'servers') {
		g.append(
			svgNode('rect', { x: -39, y: -29, width: 78, height: 25, rx: 8, class: 'lp-icon' }),
			svgNode('rect', { x: -39, y: 6, width: 78, height: 25, rx: 8, class: 'lp-icon' }),
			svgNode('circle', { cx: -24, cy: -16.5, r: 4.5, class: 'lp-cut-fill' }),
			svgNode('circle', { cx: -24, cy: 18.5, r: 4.5, class: 'lp-cut-fill' }),
			svgNode('path', { d: 'M-11 -16.5 H24 M-11 18.5 H24', class: 'lp-cut-stroke' })
		);
	}

	return g;
}

function makeLayoutIcon(value) {
	const svg = svgNode('svg', {
		viewBox: '0 0 1200 800',
		class: 'layout-icon',
		'aria-hidden': 'true',
		focusable: 'false',
	});
	svg.append(svgNode('rect', { x: 36, y: 24, width: 1128, height: 752, rx: 30, class: 'lp-window' }));

	let x = LAYOUT_ICON_START_X;
	for (const panel of String(value).split('-')) {
		const width = (LAYOUT_ICON_PANEL_SPACE * (LAYOUT_PANEL_WIDTHS[panel] || 1)) / 100;
		svg.append(
			svgNode('rect', { x: x.toFixed(2), y: 56, width: width.toFixed(2), height: 174, rx: 20, class: 'lp-panel' })
		);
		svg.append(panelGlyph(panel, (x + width / 2).toFixed(2), 143));
		x += width + LAYOUT_ICON_PANEL_GAP;
	}

	svg.append(
		svgNode('rect', { x: 58, y: 248, width: 1084, height: 398, rx: 18, class: 'lp-console' }),
		svgNode('rect', { x: 82, y: 278, width: 8, height: 42, rx: 4, class: 'lp-accent' }),
		svgNode('rect', { x: 58, y: 662, width: 1084, height: 70, rx: 16, class: 'lp-panel' }),
		svgNode('rect', { x: 78, y: 680, width: 1018, height: 34, rx: 10, class: 'lp-input' }),
		svgNode('path', { d: 'M1110 686 L1124 697 L1110 708', class: 'lp-chevron' })
	);

	return svg;
}

function makeLayoutCheck() {
	const check = document.createElement('span');
	check.className = 'layout-check';
	const icon = svgNode('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
	icon.append(svgNode('path', { d: 'M3.5 8.5 L6.5 11.5 L12.5 4.5' }));
	check.append(icon);
	return check;
}

function setLayoutCardActive(card, active) {
	card.classList.toggle('is-active', active);
	card.setAttribute('aria-pressed', String(active));
	const existing = card.querySelector('.layout-check');
	if (active && !existing) {
		card.append(makeLayoutCheck());
	} else if (!active && existing) {
		existing.remove();
	}
}

function syncSettingsSection() {
	for (const button of settingsContent.querySelectorAll('.switch[data-key]')) {
		const on = Boolean(settingsState[button.dataset.key]);
		button.classList.toggle('is-on', on);
		button.setAttribute('aria-checked', String(on));
	}

	for (const button of settingsContent.querySelectorAll('.segmented button[data-key]')) {
		const active = String(settingsState[button.dataset.key] ?? '') === button.dataset.value;
		button.classList.toggle('is-active', active);
	}

	for (const card of settingsContent.querySelectorAll('.layout-card[data-key]')) {
		const active = String(settingsState[card.dataset.key] ?? '') === card.dataset.value;
		setLayoutCardActive(card, active);
	}

	for (const input of settingsContent.querySelectorAll('.number-input[data-key]')) {
		const value = settingsState[input.dataset.key];
		if (value !== undefined && document.activeElement !== input && input.value !== String(value)) {
			input.value = String(value);
		}
	}
}

function renderSettingControl(def) {
	if (def.type === 'toggle') {
		const on = Boolean(settingsState[def.key]);
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'switch' + (on ? ' is-on' : '');
		button.dataset.key = def.key;
		button.setAttribute('role', 'switch');
		button.setAttribute('aria-checked', String(on));
		const knob = document.createElement('span');
		knob.className = 'knob';
		button.append(knob);
		button.addEventListener('click', () => {
			const next = !Boolean(settingsState[def.key]);
			settingsState[def.key] = next;
			button.classList.toggle('is-on', next);
			button.setAttribute('aria-checked', String(next));
			send({ type: 'set-setting', key: def.key, value: next });
		});
		return button;
	}

	if (def.type === 'choice') {
		const wrap = document.createElement('div');
		wrap.className = 'segmented';
		for (const option of def.options || []) {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = option.label;
			button.dataset.key = def.key;
			button.dataset.value = String(option.value);
			button.classList.toggle('is-active', settingsState[def.key] === option.value);
			button.addEventListener('click', () => {
				settingsState[def.key] = option.value;
				for (const sibling of wrap.querySelectorAll('button[data-key]')) {
					sibling.classList.toggle('is-active', sibling === button);
				}
				send({ type: 'set-setting', key: def.key, value: option.value });
			});
			wrap.append(button);
		}
		return wrap;
	}

	if (def.type === 'layout') {
		const grid = document.createElement('div');
		grid.className = 'layout-grid';
		for (const option of def.options || []) {
			const card = document.createElement('button');
			card.type = 'button';
			card.className = 'layout-card';
			card.title = option.label;
			card.dataset.key = def.key;
			card.dataset.value = String(option.value);
			card.setAttribute('aria-label', option.label);
			card.append(makeLayoutIcon(option.value));
			setLayoutCardActive(card, settingsState[def.key] === option.value);

			card.addEventListener('click', () => {
				settingsState[def.key] = option.value;
				applyLayout(option.value);
				for (const sibling of grid.querySelectorAll('.layout-card[data-key]')) {
					setLayoutCardActive(sibling, sibling === card);
				}
				send({ type: 'set-setting', key: def.key, value: option.value });
			});
			grid.append(card);
		}
		return grid;
	}

	if (def.type === 'number') {
		const wrap = document.createElement('div');
		wrap.className = 'number-control';
		const input = document.createElement('input');
		input.type = 'number';
		input.className = 'number-input';
		input.dataset.key = def.key;
		input.step = '1';
		if (def.min !== undefined) {
			input.min = String(def.min);
		}
		if (def.max !== undefined) {
			input.max = String(def.max);
		}
		input.value = String(settingsState[def.key] ?? '');
		input.addEventListener('change', () => {
			let value = Math.round(Number(input.value));
			if (!Number.isFinite(value)) {
				value = Number(settingsState[def.key] ?? def.min ?? 0);
			}
			if (def.min !== undefined) {
				value = Math.max(def.min, value);
			}
			if (def.max !== undefined) {
				value = Math.min(def.max, value);
			}
			input.value = String(value);
			if (value === settingsState[def.key]) {
				return;
			}
			settingsState[def.key] = value;
			send({ type: 'set-setting', key: def.key, value });
		});
		input.addEventListener('keydown', (event) => {
			if (event.key === 'Enter') {
				event.preventDefault();
				input.blur();
			}
		});
		wrap.append(input);
		return wrap;
	}

	if (def.type === 'branches') {
		return renderBranchManager();
	}

	return document.createElement('span');
}

function renderSettingsSection() {
	for (const tab of settingsTabs) {
		tab.classList.toggle('is-active', tab.dataset.section === settingsSection);
	}

	const header = document.createElement('div');
	header.className = 'settings-section-head';
	const title = document.createElement('div');
	title.className = 'settings-section-title';
	title.textContent = settingsLabels[settingsSection] ?? settingsSection;
	header.append(title);
	if (settingsDescriptions[settingsSection]) {
		const desc = document.createElement('div');
		desc.className = 'settings-section-desc';
		desc.textContent = settingsDescriptions[settingsSection];
		header.append(desc);
	}

	const defs = settingsSchema.filter((def) => def.section === settingsSection);
	if (defs.length === 0) {
		const empty = document.createElement('div');
		empty.className = 'settings-empty';
		empty.textContent = 'No settings here yet.';
		settingsContent.replaceChildren(header, empty);
		return;
	}

	const groups = new Map();
	for (const def of defs) {
		const name = def.group || '';
		if (!groups.has(name)) {
			groups.set(name, []);
		}
		groups.get(name).push(def);
	}

	const nodes = [header];
	for (const [name, list] of groups) {
		const group = document.createElement('div');
		group.className = 'setting-group';

		if (name) {
			const heading = document.createElement('div');
			heading.className = 'setting-group-title';
			heading.textContent = name;
			group.append(heading);
		}

		for (const def of list) {
			const card = document.createElement('div');
			card.className = 'setting-card';

			const row = document.createElement('div');
			row.className =
				'setting-row' + (def.type === 'toggle' || def.type === 'number' ? ' is-inline' : '') + (def.type === 'branches' ? ' is-branches' : '');

			const text = document.createElement('div');
			text.className = 'setting-text';
			const label = document.createElement('div');
			label.className = 'setting-label';
			label.textContent = def.label;
			text.append(label);
			if (def.description) {
				const desc = document.createElement('div');
				desc.className = 'setting-desc';
				desc.textContent = def.description;
				text.append(desc);
			}

			const control = document.createElement('div');
			control.className = 'setting-control';
			control.append(renderSettingControl(def));

			row.append(text, control);
			card.append(row);
			group.append(card);
		}

		nodes.push(group);
	}

	settingsContent.replaceChildren(...nodes);
}

for (const tab of settingsTabs) {
	tab.addEventListener('click', () => {
		settingsSection = tab.dataset.section;
		renderSettingsSection();
		settingsContent.scrollTop = 0;
		if (settingsSection === 'git') {
			send({ type: 'branches' });
		}
	});
}

function openSettings() {
	settingsSection = 'cockpit';
	showOverlayElement(settingsOverlay);
	renderSettingsSection();
	settingsContent.scrollTop = 0;
}

function closeSettings() {
	hideOverlayElement(settingsOverlay);
}

settingsClose.addEventListener('click', closeSettings);
document.getElementById('open-settings').addEventListener('click', openSettings);

document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && !settingsOverlay.hidden) {
		closeSettings();
	}
});

document.addEventListener('click', () => {
	commitMenu.hidden = true;
});

document.addEventListener('keydown', (event) => {
	if (event.key === 'Escape' && !historyOverlay.hidden) {
		closeHistory();
	}
});

/* ---------- app window lockdown ---------- */

document.addEventListener('contextmenu', (event) => event.preventDefault());
document.addEventListener('dragstart', (event) => event.preventDefault());

// No user-facing reload. F5 stays available while building the cockpit.
document.addEventListener('keydown', (event) => {
	const key = event.key.toLowerCase();
	if ((event.ctrlKey || event.metaKey) && key === 'r') {
		event.preventDefault();
	}
});

/*
 * Orion owns the UI scale. Swallow the browser's zoom shortcuts so they cannot
 * stack on top of it. Ctrl+0 is deliberately left alone: it resets page zoom
 * to 100%, which is the baseline Orion assumes.
 */
document.addEventListener('keydown', (event) => {
	if (!(event.ctrlKey || event.metaKey) || event.altKey) {
		return;
	}
	const zoomKeys = ['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract'];
	if (zoomKeys.includes(event.code) || event.key === '+' || event.key === '=' || event.key === '-' || event.key === '_') {
		event.preventDefault();
	}
}, { capture: true });

document.addEventListener('wheel', (event) => {
	if (event.ctrlKey) {
		event.preventDefault();
	}
}, { passive: false, capture: true });

/* ---------- output ---------- */
/* ---------- output ---------- */

const outBody = document.getElementById('out-body');
const outFilters = document.getElementById('out-filters');
const MAX_PANES = 120;
const RENDER_INTERVAL = 100;
const EMULATOR_ROWS = 30;
const EMULATOR_SCROLLBACK = 20000;

const consoleFontFamily = getComputedStyle(outBody).fontFamily || 'Consolas, monospace';

const HeadlessTerminal = window.exports && window.exports.Terminal;

/**
 * The console sets its own font size and measures a cell once. Both follow the
 * root scale, so they are recomputed whenever the scale changes.
 */
let consoleFontSize = 0;
let CELL_WIDTH = 8;

function measureConsoleFont() {
	const uiFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 13;
	consoleFontSize = Math.round(uiFontSize * 0.95);
	outBody.style.fontSize = `${consoleFontSize}px`;
	outBody.style.setProperty('--tag-font', `${Math.round(consoleFontSize * 0.85)}px`);

	const probe = document.createElement('span');
	probe.textContent = 'MMMMMMMMMM';
	probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-family:${consoleFontFamily};font-size:${consoleFontSize}px`;
	document.body.append(probe);
	CELL_WIDTH = probe.getBoundingClientRect().width / 10 || 8;
	probe.remove();
}

let activeSource = 'all';
let sources = ['git', 'cmd'];
const panes = [];
const livePanes = new Map();

/* ---------- ui scale ---------- */

/*
 * The scale lives in the page, not in a setting, so it can be applied the
 * moment the document is ready. It is stored per origin in localStorage.
 */
const UI_SCALES = [0.85, 1, 1.15, 1.3, 1.45, 1.6, 1.75];
const UI_BASE_INDEX = 3;
const UI_SCALE_KEY = 'orion.uiScale';
const BASE_FONT_PX = 13;

function readUiScale() {
	try {
		const saved = Number(localStorage.getItem(UI_SCALE_KEY));
		return UI_SCALES.includes(saved) ? saved : 1.3;
	} catch {
		return 1.3;
	}
}

function saveUiScale(value) {
	try {
		localStorage.setItem(UI_SCALE_KEY, String(value));
	} catch {
		// storage unavailable: the scale still applies for this session
	}
}

let currentUiScale = 0;

function applyUiScale(scale) {
	if (!UI_SCALES.includes(scale)) {
		return;
	}

	currentUiScale = scale;
	document.documentElement.style.fontSize = `${BASE_FONT_PX * scale}px`;
	measureConsoleFont();

	for (const pane of livePanes.values()) {
		if (pane.em) {
			sizeEmulator(pane);
			pane.signature = '';
			renderPane(pane);
		}
	}
	syncPtySize();
}

/** The VS Code setting is authoritative once it arrives. */
function syncUiScale(value) {
	if (typeof value !== 'number' || !UI_SCALES.includes(value) || value === currentUiScale) {
		return;
	}
	saveUiScale(value);
	applyUiScale(value);
}

function stepUiScale(direction) {
	const index = UI_SCALES.indexOf(currentUiScale);
	const next = UI_SCALES[Math.min(UI_SCALES.length - 1, Math.max(0, index + direction))];
	if (next === currentUiScale) {
		return;
	}
	saveUiScale(next);
	applyUiScale(next);
	send({ type: 'set-ui-scale', value: next });
}

/* Ctrl+Alt+= / Ctrl+Alt+- step the scale. Codes keep this layout-independent. */
document.addEventListener('keydown', (event) => {
	if (!(event.ctrlKey || event.metaKey) || !event.altKey) {
		return;
	}
	if (event.code === 'Equal' || event.code === 'NumpadAdd' || event.key === '+' || event.key === '=') {
		event.preventDefault();
		stepUiScale(1);
	} else if (event.code === 'Minus' || event.code === 'NumpadSubtract' || event.key === '-' || event.key === '_') {
		event.preventDefault();
		stepUiScale(-1);
	}
}, { capture: true });

applyUiScale(readUiScale());

let followOutput = true;

function nearBottom() {
	return outBody.scrollHeight - outBody.scrollTop - outBody.clientHeight < 48;
}

function scrollToBottom() {
	followOutput = true;
	outBody.scrollTop = outBody.scrollHeight;
	requestAnimationFrame(() => {
		outBody.scrollTop = outBody.scrollHeight;
	});
}

/* Scrolling up releases the latch; returning to the bottom re-arms it. */
outBody.addEventListener('scroll', () => {
	followOutput = nearBottom();
});

function trimPanes() {
	while (panes.length > MAX_PANES) {
		const old = panes.shift();
		for (const [name, pane] of livePanes) {
			if (pane === old) {
				livePanes.delete(name);
			}
		}
		old.el.remove();
	}
}

function applyFilter() {
	const all = activeSource === 'all';
	outBody.classList.toggle('is-all', all);

	for (const pane of panes) {
		if (all) {
			// All is an event feed: raw server output lives behind its own chip.
			pane.el.hidden =
				pane.el.dataset.detail === '1' ||
				(pane.el.dataset.raw === '1' && pane.source !== 'cmd');
		} else {
			pane.el.hidden = pane.source !== activeSource || pane.el.dataset.event === '1';
		}
	}
}

function createPane(source) {
	const el = document.createElement('div');
	el.className = 'pane';
	el.dataset.source = source;

	const body = document.createElement('div');
	body.className = 'pane-body';
	el.append(body);

	outBody.append(el);

	const pane = { source, el, body, em: null, signature: '' };
	panes.push(pane);
	trimPanes();
	applyFilter();

	if (followOutput) {
		scrollToBottom();
	}

	return pane;
}

function labelChip(source) {
	const chip = document.createElement('span');
	chip.className = 'pane-tag ' + (source === 'git' ? 'tag-git' : source === 'cmd' ? 'tag-cmd' : 'tag-srv');
	chip.textContent = source;
	return chip;
}

function ansiCss(index) {
	if (index < 16) {
		return ansiPalette[index];
	}
	if (index >= 232) {
		const level = 8 + (index - 232) * 10;
		return `rgb(${level},${level},${level})`;
	}
	const value = index - 16;
	const step = (n) => (n === 0 ? 0 : 55 + n * 40);
	return `rgb(${step(Math.floor(value / 36))},${step(Math.floor((value % 36) / 6))},${step(value % 6)})`;
}

function cellStyle(cell) {
	const parts = [];

	if (!cell.isFgDefault()) {
		const color = cell.getFgColor();
		parts.push(
			cell.isFgRGB()
				? `color:rgb(${(color >> 16) & 255},${(color >> 8) & 255},${color & 255})`
				: `color:${ansiCss(color)}`
		);
	}

	if (!cell.isBgDefault()) {
		const color = cell.getBgColor();
		parts.push(
			cell.isBgRGB()
				? `background:rgb(${(color >> 16) & 255},${(color >> 8) & 255},${color & 255})`
				: `background:${ansiCss(color)}`
		);
	}

	if (cell.isBold()) {
		parts.push('font-weight:600');
	}
	if (cell.isDim()) {
		parts.push('opacity:0.65');
	}
	if (cell.isUnderline()) {
		parts.push('text-decoration:underline');
	}

	return parts.join(';');
}

function contentWidth(line) {
	let last = 0;
	for (let x = 0; x < line.length; x += 1) {
		const cell = line.getCell(x);
		if (!cell) {
			break;
		}
		const chars = cell.getChars() || ' ';
		if (chars !== ' ' || !cell.isFgDefault() || !cell.isBgDefault()) {
			last = x + 1;
		}
	}
	return last;
}

/** Turn an emulator's screen into rows: chip on the first line, styles on every cell. */
function rowsFromEmulator(emulator, source) {
	const buffer = emulator.buffer.active;
	const fragment = document.createDocumentFragment();
	const built = [];

	for (let i = 0; i < buffer.length; i += 1) {
		const line = buffer.getLine(i);
		if (!line) {
			continue;
		}

		const row = document.createElement('div');
		row.className = 'pane-line';

		const text = document.createElement('span');
		text.className = 'pane-text';
		row.append(text);

		let run = null;
		const width = contentWidth(line);
		for (let x = 0; x < width; x += 1) {
			const cell = line.getCell(x);
			if (!cell) {
				break;
			}
			const chars = cell.getChars() || ' ';
			const style = cellStyle(cell);

			if (!run || run.style !== style) {
				const span = document.createElement('span');
				if (style) {
					span.setAttribute('style', style);
				}
				text.append(span);
				run = { span, style };
			}
			run.span.append(chars);
		}

		built.push({ row, empty: width === 0 });
	}

	while (built.length > 0 && built[built.length - 1].empty) {
		built.pop();
	}

	built.forEach((entry, index) => {
		if (index === 0) {
			entry.row.prepend(labelChip(source));
		} else {
			const spacer = document.createElement('span');
			spacer.className = 'pane-tag is-empty';
			entry.row.prepend(spacer);
		}
		fragment.append(entry.row);
	});

	return fragment;
}

function paneSignature(pane) {
	const buffer = pane.em.buffer.active;
	const last = buffer.getLine(buffer.length - 1);
	const text = last ? last.translateToString(true) : '';
	return `${buffer.length}:${buffer.cursorX},${buffer.cursorY}:${text}`;
}

function renderPane(pane) {
	if (!pane.em) {
		return;
	}
	pane.body.replaceChildren(rowsFromEmulator(pane.em, pane.source));
	if (followOutput) {
		scrollToBottom();
	}
}

function sizeEmulator(pane) {
	if (!pane.em) {
		return;
	}
	// A few pixels of slack: the measured cell width can be a hair narrow, and
	// one extra column would push the text past the panel edge.
	const cols = Math.max(20, Math.floor((pane.body.clientWidth - 20) / CELL_WIDTH));
	if (cols !== pane.em.cols) {
		pane.em.resize(cols, EMULATOR_ROWS);
		pane.signature = '';
	}
}

function makeLivePane(source) {
	const pane = createPane(source);
	pane.el.classList.add('is-live');
	pane.el.dataset.raw = '1';
	applyFilter();

	if (!HeadlessTerminal) {
		pane.body.textContent = 'terminal emulator failed to load';
		return pane;
	}

	pane.em = new HeadlessTerminal({
		cols: Math.max(20, Math.floor((pane.body.clientWidth - 20) / CELL_WIDTH)),
		rows: EMULATOR_ROWS,
		scrollback: EMULATOR_SCROLLBACK,
		allowProposedApi: true,
	});

	livePanes.set(source, pane);
	pane.signature = paneSignature(pane);
	renderPane(pane);
	return pane;
}

function writeTerm(source, data) {
	// A reset in progress must not refill the console before everything dies.
	if (resetPending) {
		return;
	}

	let pane = livePanes.get(source);
	if (!pane) {
		pane = makeLivePane(source);
	}
	if (!pane.em) {
		return;
	}
	pane.em.write(data);
}

function finishLive(source, code) {
	const pane = livePanes.get(source);
	if (!pane || !pane.em) {
		return;
	}

	if (typeof code === 'number' && code !== 0) {
		pane.em.write(`\r\n\u001b[2m[exit ${code}]\u001b[0m\r\n`);
	}

	// Let the parser catch up, then draw the final screen once.
	setTimeout(() => {
		if (!pane.em) {
			return;
		}
		renderPane(pane);
		livePanes.delete(source);
		pane.em.dispose();
		pane.em = null;
		pane.el.classList.remove('is-live');
	}, 60);
}

function textPane(source, text, tone, detail, event) {
	const pane = createPane(source);
	if (detail) {
		pane.el.dataset.detail = '1';
	}
	if (event) {
		pane.el.dataset.event = '1';
	}

	const row = document.createElement('div');
	row.className = 'pane-line';
	row.append(labelChip(source));

	const span = document.createElement('span');
	const sourceClass = source === 'git' ? ' source-git' : source === 'cmd' ? '' : ' source-srv';
	span.className =
		'pane-text' +
		(tone === 'error' ? ' tone-error' : tone === 'ok' ? ' tone-ok' : '') +
		sourceClass;
	span.textContent = text;
	row.append(span);

	pane.body.append(row);
	applyFilter();
	return pane;
}

function addEntry(entry) {
	if (resetPending) {
		return;
	}

	const source = entry.source || 'cmd';

	// Detail lines belong to the action above them: one message, not one per line.
	if (entry.detail) {
		for (let i = panes.length - 1; i >= 0; i -= 1) {
			const pane = panes[i];
			if (pane.source === source && pane.el.dataset.raw !== '1' && pane.el.dataset.event !== '1') {
				const row = document.createElement('div');
				row.className = 'pane-detail' + (entry.tone === 'error' ? ' tone-error' : '');
				row.textContent = entry.text;
				pane.body.append(row);
				return;
			}
		}
	}

	textPane(source, entry.text, entry.tone, Boolean(entry.detail));
}

/** A status transition, shown in All instead of the raw server stream. */
function addEvent(source, text, tone) {
	if (resetPending) {
		return;
	}
	textPane(source, text || '', tone || 'plain', false, true);
}

function renderFilters() {
	const core = ['all', 'git', 'cmd'];
	const serverChips = sources.filter((name) => !core.includes(name));

	const makeChip = (name) => {
		const chip = document.createElement('button');
		chip.type = 'button';
		chip.className = 'chip' + (activeSource === name ? ' is-on' : '');
		chip.textContent = name === 'all' ? 'All' : name;
		chip.addEventListener('click', () => {
			activeSource = name;
			followOutput = true;
			renderFilters();
			applyFilter();
			scrollToBottom();
		});
		return chip;
	};

	const nodes = core.map(makeChip);

	if (serverChips.length > 0) {
		const separator = document.createElement('span');
		separator.className = 'filter-sep';
		nodes.push(separator, ...serverChips.map(makeChip));
	}

	outFilters.replaceChildren(...nodes);
}

function paneText(pane) {
	if (pane.em) {
		const buffer = pane.em.buffer.active;
		const lines = [];
		for (let i = 0; i < buffer.length; i += 1) {
			const line = buffer.getLine(i);
			if (line) {
				lines.push(line.translateToString(true));
			}
		}
		return lines.join('\n').trimEnd();
	}

	return pane.body.innerText.trimEnd();
}

function visibleText() {
	return panes
		.filter((pane) => !pane.el.hidden)
		.map(paneText)
		.filter(Boolean)
		.join('\n\n');
}

function resetOutput() {
	for (const pane of livePanes.values()) {
		if (pane.em) {
			pane.em.dispose();
			pane.em = null;
		}
	}

	panes.length = 0;
	livePanes.clear();
	outBody.replaceChildren();
	activeSource = 'all';
	sources = ['git', 'cmd', ...serverEntries.map((entry) => entry.name).reverse()];
	renderFilters();
}

function syncPtySize() {
	const pane = livePanes.get('cmd');
	if (pane && pane.em) {
		send({ type: 'term-resize', cols: pane.em.cols, rows: pane.em.rows });
	}
}

renderFilters();

setInterval(() => {
	for (const pane of livePanes.values()) {
		if (!pane.em) {
			continue;
		}
		const signature = paneSignature(pane);
		if (signature !== pane.signature) {
			pane.signature = signature;
			renderPane(pane);
		}
	}
}, RENDER_INTERVAL);

window.addEventListener('resize', () => {
	for (const pane of livePanes.values()) {
		sizeEmulator(pane);
	}
	syncPtySize();
});

if (typeof ResizeObserver !== 'undefined') {
	new ResizeObserver(() => {
		for (const pane of livePanes.values()) {
			sizeEmulator(pane);
		}
		syncPtySize();
	}).observe(outBody);
}
	const copyButton = document.getElementById('copy-output');

copyButton.addEventListener('click', () => {
	const selection = window.getSelection()?.toString() ?? '';
	const text = selection || visibleText();
	if (!text) {
		return;
	}

	void navigator.clipboard.writeText(text);
	const label = copyButton.textContent;
	copyButton.textContent = 'Copied';
	setTimeout(() => {
		copyButton.textContent = label;
	}, 900);
});

/* Ctrl+C inside the console output copies a text selection; the strip keeps
 * its cancel binding. Everywhere else (notes etc.) native/Quill copy handles
 * the selection so rich formatting is preserved. */
document.addEventListener('keydown', (event) => {
	if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c' || document.activeElement === cmdField) {
		return;
	}

	const selection = window.getSelection();
	const anchor = selection?.anchorNode;
	const anchorElement = anchor && anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : anchor;
	if (!selection || !anchorElement || !outBody.contains(anchorElement)) {
		return;
	}

	const text = selection.toString();
	if (text) {
		event.preventDefault();
		void navigator.clipboard.writeText(text);
	}
});

document.getElementById('clear-output').addEventListener('click', () => {
	resetOutput();
});

document.getElementById('reset-output').addEventListener('click', async () => {
	if (resetPending) {
		return;
	}

	const ok = await confirmAction(
		'Reset the terminal? This stops the command and all servers, then clears the log and the prompt.',
		'Reset',
		undefined,
		'critical'
	);
	if (!ok) {
		return;
	}

	resetPending = true;
	resetOutput();
	if (running) {
		markRunStopping();
	}
	send({ type: 'reset-terminal' });
});

updateCommitButton();

updateFakeCaret();
