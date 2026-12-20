export interface CockpitHtmlOptions {
	styleHref: string;
	headlessScriptHref: string;
	shimScriptHref: string;
	quillStyleHref: string;
	quillScriptHref: string;
	iconHref: string;
	scriptHref: string;
	token: string;
}

export function getCockpitHtml(options: CockpitHtmlOptions): string {
	return `<!DOCTYPE html>
<html lang="en" style="--ui-scale: 1.3">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; script-src 'self';" />
<meta name="orion-token" content="${options.token}" />
<link href="${options.quillStyleHref}" rel="stylesheet" />
<link href="${options.styleHref}" rel="stylesheet" />
<link rel="icon" href="${options.iconHref}" />
<title>Orion</title>
</head>
<body>
<div class="cockpit" data-layout="notes-git-servers">

	<section class="zone zone-servers">
		<header class="zone-head">
			<span class="zone-title">Servers</span>
			<span class="head-spacer"></span>
			<button class="ghost-btn" id="server-add" type="button">+ Add</button>
		</header>
		<div class="zone-body" id="server-list"></div>
	</section>

	<section class="zone zone-git">
		<header class="zone-head">
			<span class="git-left">
				<span class="zone-title">Git</span>
				<button class="branch" id="branch" type="button">&mdash;</button>
			</span>
			<span class="git-center">
				<span class="sync">
					<span class="track" id="track">
						<span class="track-count" id="ahead-count"></span>
						<span class="track-count" id="behind-count"></span>
					</span>
					<button class="sync-pull" id="pull-btn" type="button" disabled>Pull</button>
				</span>
			</span>
			<span class="git-right">
				<button class="ghost-btn history-btn" id="history-btn" type="button">history</button>
			</span>
		</header>

		<div class="branch-pop" id="branch-pop" hidden>
			<div class="branch-list" id="branch-list"></div>
		</div>

		<div class="git-lists" id="git-lists">
			<div class="glist">
				<div class="glist-head">
					<span>Unstaged</span>
					<span class="count" id="unstaged-count">0</span>
					<span class="head-spacer"></span>
					<button class="ghost-btn" id="stage-all" type="button">Stage all</button>
				</div>
				<div class="glist-body" id="unstaged"></div>
			</div>

			<div class="glist">
				<div class="glist-head">
					<span>Staged</span>
					<span class="count" id="staged-count">0</span>
					<span class="head-spacer"></span>
					<button class="ghost-btn" id="unstage-all" type="button">Unstage all</button>
				</div>
				<div class="glist-body" id="staged"></div>
			</div>
		</div>

		<div class="commit-bar">
			<input class="commit-msg" id="commit-msg" type="text" placeholder="Commit message" spellcheck="false" autocomplete="off" />
			<button class="primary-btn" id="commit-btn" type="button">Commit</button>
			<button class="pill-btn" id="push-btn" type="button">Push <span class="badge" id="push-count"></span></button>
		</div>

	</section>

	<section class="zone zone-notes">
		<header class="zone-head notes-head">
			<span class="zone-title">Notes</span>
			<span class="head-spacer"></span>
			<div class="note-tools" id="note-tools">
				<select class="tool-size" id="note-size" type="button" title="Text size">
					<option value="1em">Normal</option>
					<option value="0.85em">Small</option>
					<option value="1.15em">Large</option>
					<option value="1.35em">Larger</option>
					<option value="1.6em">Huge</option>
					<option value="2em">Massive</option>
				</select>
				<span class="tool-sep"></span>
				<button class="color-dot" data-color="#ccd3dd" style="--dot: #ccd3dd" title="Default"></button>
				<button class="color-dot" data-color="#7aa2f7" style="--dot: #7aa2f7" title="Blue"></button>
				<button class="color-dot" data-color="#6fbf73" style="--dot: #6fbf73" title="Green"></button>
				<button class="color-dot" data-color="#d9a45b" style="--dot: #d9a45b" title="Amber"></button>
				<button class="color-dot" data-color="#e06c75" style="--dot: #e06c75" title="Red"></button>
			</div>
			<button class="ghost-btn" id="note-new" type="button">+ New</button>
			<button class="ghost-btn" id="note-delete" type="button">Delete</button>
		</header>
		<div class="notes-body">
			<div class="note-list" id="note-list"></div>
			<div class="note-editor">
				<div class="note-text" id="note-text" spellcheck="false"></div>
			</div>
		</div>
		<div class="note-empty" id="note-empty" hidden>
			<span>No notes yet</span>
			<button class="ghost-btn" id="note-empty-new" type="button">+ New note</button>
		</div>
	</section>

	<section class="zone zone-output">
		<header class="zone-head">
			<span class="zone-title">Console</span>
			<div class="filters" id="out-filters"></div>
			<span class="head-spacer"></span>
			<button class="ghost-btn" id="copy-output" type="button">Copy</button>
			<button class="ghost-btn" id="clear-output" type="button">Clear</button>
			<button class="ghost-btn" id="reset-output" type="button">Reset terminal</button>
			<button class="ghost-btn settings-btn" id="open-settings" type="button">Settings</button>
		</header>
		<div class="zone-body out-body" id="out-body"></div>
	</section>

	<div class="zone zone-cmd">
		<div class="cmd-last">
			<span class="cmd-echo" id="cmd-echo">&rsaquo;</span>
			<span class="cmd-status" id="cmd-status"></span>
		</div>
		<div class="cmd-input">
			<span class="cmd-root" id="cmd-root"></span>
			<span class="prompt">&gt;</span>
			<span class="cmd-line">
				<span class="fake-caret" id="fake-caret"></span>
				<input id="cmd-field" type="text" spellcheck="false" autocomplete="off" />
				<span class="live-caret" id="live-caret" hidden></span>
			</span>
		</div>
	</div>

</div>

<div class="modal-backdrop is-danger" id="modal" hidden>
	<div class="modal">
		<div class="modal-text" id="modal-text"></div>
		<div class="modal-actions">
			<button class="modal-btn" id="modal-cancel" type="button">Cancel</button>
			<button class="modal-btn is-danger" id="modal-extra" type="button" hidden></button>
			<button class="modal-btn is-danger" id="modal-ok" type="button">Ok</button>
		</div>
	</div>
</div>

<div class="modal-backdrop is-form" id="server-dialog" hidden>
	<div class="modal">
		<div class="modal-title" id="server-dialog-title">New server</div>
		<label class="field">
			<span>Name</span>
			<input id="server-name" type="text" spellcheck="false" autocomplete="off" />
			<div class="field-error" id="server-error"></div>
		</label>
		<div class="field">
			<span>Command</span>
			<button class="command-btn" id="server-command-btn" type="button">
				<span class="command-value is-empty" id="server-command-value">Choose a command&hellip;</span>
				<span class="command-caret">&#9662;</span>
			</button>
			<div class="command-pop" id="server-command-pop" hidden>
				<div id="server-command-list"></div>
			</div>
			<input class="server-custom" id="server-custom" type="text" placeholder="custom command" spellcheck="false" autocomplete="off" hidden />
			<div class="field-error" id="server-command-error"></div>
		</div>
		<div class="modal-actions">
			<button class="modal-btn is-danger" id="server-delete" type="button">Delete</button>
			<span class="head-spacer"></span>
			<button class="modal-btn" id="server-cancel" type="button">Cancel</button>
			<button class="modal-btn is-primary" id="server-save" type="button">Save</button>
		</div>
	</div>
</div>

<div class="overlay" id="history-overlay" hidden>
	<div class="history">
		<header class="history-head">
			<span class="zone-title">History</span>
			<input class="history-search" id="history-search" type="text" placeholder="search hash or message" spellcheck="false" autocomplete="off" />
			<span class="head-spacer"></span>
			<button class="close-btn" id="history-close" type="button" title="Close (Esc)" aria-label="Close"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5"/></svg></button>
		</header>
		<div class="history-list" id="history-list"></div>
	</div>
</div>

<div class="overlay" id="settings-overlay" hidden>
	<div class="settings">
		<header class="settings-head">
			<span class="zone-title">Settings</span>
			<span class="head-spacer"></span>
			<button class="close-btn" id="settings-close" type="button" title="Close (Esc)" aria-label="Close"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5"/></svg></button>
		</header>
		<div class="settings-body">
			<nav class="settings-nav" id="settings-nav">
				<button class="settings-tab is-active" type="button" data-section="cockpit">Cockpit</button>
				<button class="settings-tab" type="button" data-section="git">Git</button>
				<button class="settings-tab" type="button" data-section="servers">Servers</button>
				<button class="settings-tab" type="button" data-section="console">Console</button>
				<button class="settings-tab" type="button" data-section="notes">Notes</button>
			</nav>
			<div class="settings-content" id="settings-content"></div>
		</div>
	</div>
</div>

<div class="context-menu" id="commit-menu" hidden></div>

<div class="modal-backdrop is-form" id="prompt-modal" hidden>
	<div class="modal">
		<div class="modal-title" id="prompt-title">Prompt</div>
		<label class="field">
			<span>Message</span>
			<input id="prompt-input" type="text" spellcheck="false" autocomplete="off" />
		</label>
		<div class="modal-actions">
			<span class="head-spacer"></span>
			<button class="modal-btn" id="prompt-cancel" type="button">Cancel</button>
			<button class="modal-btn is-primary" id="prompt-extra" type="button" hidden></button>
			<button class="modal-btn is-primary" id="prompt-save" type="button">Save</button>
		</div>
	</div>
</div>

<div class="modal-backdrop is-critical" id="phrase-modal" hidden>
	<div class="modal">
		<div class="modal-title" id="phrase-title">Discard &amp; push</div>
		<div class="modal-text" id="phrase-text"></div>
		<label class="field">
			<span>Type confirm</span>
			<input id="phrase-input" type="text" spellcheck="false" autocomplete="off" />
		</label>
		<div class="modal-actions">
			<span class="head-spacer"></span>
			<button class="modal-btn" id="phrase-cancel" type="button">Cancel</button>
			<button class="modal-btn is-danger" id="phrase-ok" type="button" disabled>Discard &amp; push</button>
		</div>
	</div>
</div>

<div class="modal-backdrop is-form" id="branch-modal" hidden>
	<div class="modal">
		<div class="modal-title">New branch</div>
		<label class="field">
			<span>Branch name</span>
			<input id="branch-modal-input" type="text" spellcheck="false" autocomplete="off" />
		</label>
		<div class="field-error" id="branch-modal-error"></div>
		<div class="modal-actions">
			<span class="head-spacer"></span>
			<button class="modal-btn" id="branch-modal-cancel" type="button">Cancel</button>
			<button class="modal-btn" id="branch-modal-push" type="button" hidden>Create &amp; push</button>
			<button class="modal-btn is-primary" id="branch-modal-create" type="button">Create</button>
		</div>
	</div>
</div>

<div class="modal-backdrop is-form switch-overlay" id="switch-overlay" tabindex="-1" hidden>
	<div class="switch-card">
		<div class="switch-spinner" id="switch-spinner" aria-hidden="true"></div>
		<div class="switch-title" id="switch-title">Switching branch&hellip;</div>
		<div class="switch-detail" id="switch-detail" hidden></div>
		<div class="switch-actions">
			<button class="modal-btn" id="switch-close" type="button" hidden>Close</button>
		</div>
	</div>
</div>

<script src="${options.quillScriptHref}"></script>
<script src="${options.shimScriptHref}"></script>
<script src="${options.headlessScriptHref}"></script>
<script src="${options.scriptHref}" defer></script>
</body>
</html>`;
}
