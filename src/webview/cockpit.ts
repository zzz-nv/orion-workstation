export interface CockpitHtmlOptions {
	styleHref: string;
	iconHref: string;
	scriptHref: string;
	token: string;
}

export function getCockpitHtml(options: CockpitHtmlOptions): string {
	return `<!DOCTYPE html>
<html lang="en" style="--ui-scale: 1.6">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; script-src 'self';" />
<meta name="orion-token" content="${options.token}" />
<link href="${options.styleHref}" rel="stylesheet" />
<link rel="icon" href="${options.iconHref}" />
<title>Orion</title>
</head>
<body>
<div class="cockpit">

	<section class="zone zone-servers">
		<header class="zone-head">
			<span class="zone-title">Servers</span>
			<button class="ghost-btn" type="button">+ Add</button>
		</header>
		<div class="zone-body">
			<div class="server-row">
				<span class="dot dot-on"></span>
				<span class="server-name">dev</span>
				<span class="server-port">:3000</span>
				<span class="row-actions">
					<button class="icon-btn" type="button">&#9654;</button>
					<button class="icon-btn" type="button">&#8635;</button>
					<button class="icon-btn" type="button">&#9632;</button>
				</span>
			</div>
			<div class="server-row">
				<span class="dot"></span>
				<span class="server-name">api</span>
				<span class="server-port">:3001</span>
				<span class="row-actions">
					<button class="icon-btn" type="button">&#9654;</button>
					<button class="icon-btn is-muted" type="button">&#8635;</button>
					<button class="icon-btn is-muted" type="button">&#9632;</button>
				</span>
			</div>
			<div class="server-row">
				<span class="dot dot-err"></span>
				<span class="server-name">worker</span>
				<span class="server-port">&mdash;</span>
				<span class="row-actions">
					<button class="icon-btn" type="button">&#9654;</button>
					<button class="icon-btn" type="button">&#8635;</button>
					<button class="icon-btn is-muted" type="button">&#9632;</button>
				</span>
			</div>
		</div>
	</section>

	<section class="zone zone-git">
		<header class="zone-head">
			<span class="zone-title">Git</span>
			<button class="branch" id="branch" type="button">&mdash;</button>
			<span class="head-spacer"></span>
			<span class="track" id="track"></span>
		</header>

		<div class="branch-pop" id="branch-pop" hidden>
			<div class="branch-list" id="branch-list"></div>
		</div>

		<div class="git-lists">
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
			<div class="auto-push">
				<span class="auto-push-label">auto push</span>
				<button class="switch" id="push-toggle" type="button" role="switch" aria-checked="false">
					<span class="knob"></span>
				</button>
			</div>
			<button class="primary-btn" id="commit-btn" type="button">Commit</button>
			<button class="pill-btn" id="push-btn" type="button">Push <span class="badge" id="push-count"></span></button>
		</div>
	</section>

	<section class="zone zone-notes">
		<header class="zone-head">
			<span class="zone-title">Notes</span>
			<span class="head-spacer"></span>
			<button class="ghost-btn" id="note-new" type="button">+ New</button>
			<button class="ghost-btn" id="note-delete" type="button">Delete</button>
		</header>
		<div class="notes-body">
			<div class="note-list" id="note-list"></div>
			<div class="note-editor">
				<div class="note-head">
					<input class="note-name" id="note-name" type="text" spellcheck="false" autocomplete="off" />
				</div>
				<textarea class="note-text" id="note-text" spellcheck="false"></textarea>
			</div>
		</div>
	</section>

	<section class="zone zone-output">
		<header class="zone-head">
			<span class="zone-title">Output</span>
			<div class="filters">
				<button class="chip is-on" type="button">All</button>
				<button class="chip" type="button">dev</button>
				<button class="chip" type="button">git</button>
				<button class="chip" type="button">cmd</button>
			</div>
			<span class="head-spacer"></span>
			<button class="ghost-btn" id="clear-output" type="button">Clear</button>
			<button class="ghost-btn" id="reset-output" type="button">Reset terminal</button>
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

<div class="modal-backdrop" id="modal" hidden>
	<div class="modal">
		<div class="modal-text" id="modal-text"></div>
		<div class="modal-actions">
			<button class="modal-btn" id="modal-cancel" type="button">Cancel</button>
			<button class="modal-btn is-danger" id="modal-ok" type="button">Ok</button>
		</div>
	</div>
</div>

<script src="${options.scriptHref}" defer></script>
</body>
</html>`;
}
