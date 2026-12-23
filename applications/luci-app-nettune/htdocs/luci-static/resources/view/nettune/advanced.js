'use strict';
'require view';
'require rpc';
'require poll';
'require uci';
'require ui';
'require nettune.update as update';

const callUpdate = rpc.declare({ object: 'luci.nettune', method: 'update' });
const callUpdateStatus = rpc.declare({ object: 'luci.nettune', method: 'update_status' });
const callLog = rpc.declare({ object: 'luci.nettune', method: 'log', expect: { text: '' } });
const callReport = rpc.declare({ object: 'luci.nettune', method: 'report', expect: { text: '' } });
const ro = !L.hasViewPermission() || null;

const VIA = { apk: _('apk package'), opkg: _('opkg package'), script: _('install.sh') };
const RPC_ERROR = {
	'An update is already running': _('An update is already running'),
	'Could not read the latest version from GitHub': _('Could not read the latest version from GitHub'),
	'unknown action': _('Unknown action')
};
const rpcError = e => RPC_ERROR[e] || e;

function row(k, v) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'width': '33%' }, [ k ]),
		E('td', { 'class': 'td left' }, [ v ])
	]);
}

return view.extend({
	load() {
		return Promise.all([ update.check(), L.resolveDefault(callUpdateStatus(), {}), L.resolveDefault(callLog(), ''), uci.load('nettune') ]);
	},

	// version table and buttons, redrawn after Check now and while an update runs
	draw() {
		const u = this.u, st = this.st, busy = st.running, auto = uci.get('nettune', 'main', 'update_check') != '0';

		return E([], [
			E('table', { 'class': 'table' }, [
				row(_('Installed'), st.installed || '-'),
				row(_('Latest on GitHub'), u ? u.latest : _('Not checked')),
				row(_('Installed with'), VIA[st.via] || '-'),
				row(_('Automatic check'), E('span', {}, [
					E('span', { 'class': 'label ' + (auto ? 'success' : 'warning'), 'style': 'margin:0 .5em 0 0' }, auto ? _('On') : _('Off')),
					auto ? _('Asks GitHub once per login.') : _('GitHub is only asked by Check now.')
				]))
			]),
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.4em;margin-top:1em' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, 'handleCheck'),
					'disabled': busy || null
				}, _('Check now')),
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, 'handleUpdate'),
					'disabled': (busy || !u || !u.available || ro) ? true : null
				}, busy ? _('Updating...') : (u && u.available) ? _('Update to %s').format(u.latest) : _('Up to date')),
				E('a', {
					'class': 'btn cbi-button',
					'href': 'https://github.com/choppyc79/nettune/commits/main',
					'target': '_blank', 'rel': 'noreferrer'
				}, _('Changes')),
				E('button', {
					'class': 'btn cbi-button cbi-button-' + (auto ? 'negative' : 'positive'),
					'click': ui.createHandlerFn(update, 'service', auto ? 'check_off' : 'check_on'),
					'disabled': ro
				}, auto ? _('Turn off automatic check') : _('Turn on automatic check'))
			])
		]);
	},

	// what the testers thread asks for: device, OpenWrt version (both in the report) and the log
	handleSupport() {
		return Promise.all([ L.resolveDefault(callReport(), ''), L.resolveDefault(callLog(), '') ]).then(d => {
			const t = E('textarea', {
				'class': 'cbi-input-textarea', 'readonly': 'readonly', 'wrap': 'off', 'rows': 20,
				'style': 'width:100%;font-size:12px;font-family:monospace'
			}, [ '[code]\n# nettune-status\n%s\n\n# logread -e nettune\n%s\n[/code]'.format(d[0].trim(), d[1].trim()) ]);

			// the clipboard needs https; over plain http the text is selected for Ctrl+C
			const copy = () => {
				t.select();
				return (navigator.clipboard && window.isSecureContext)
					? navigator.clipboard.writeText(t.value).then(() => ui.addNotification(null, E('p', _('Copied.')), 'info'))
					: Promise.resolve(document.execCommand('copy') && ui.addNotification(null, E('p', _('Copied.')), 'info'));
			};

			this.support.replaceChildren(t, E('div', { 'style': 'margin-top:.5em' }, [
				E('button', { 'class': 'btn cbi-button cbi-button-action', 'click': ui.createHandlerFn(this, copy) }, _('Copy'))
			]));
			t.select();
		});
	},

	// one log line: time and message, without the facility and tag that every line has
	line(l) {
		const m = l.match(/^\S+ (\S+) +(\d+) ([\d:]+) \d+ \S+ nettune(?:\[\d+\])?: (.*)$/);

		return E('div', { 'style': 'display:flex;gap:1.5em' }, [
			m ? E('span', { 'style': 'flex:none;opacity:.7' }, [ m[2] + ' ' + m[1] + ' ' + m[3] ]) : '',
			E('span', { 'style': 'min-width:0;overflow-wrap:anywhere' }, [ m ? m[4] : l ])
		]);
	},

	// nettune lines of the system log; stays at the end unless scrolled up, and is only drawn
	// again when it changed, so a selection is kept
	showLog(text) {
		const t = this.log, end = t.scrollTop + t.clientHeight >= t.scrollHeight - 5;

		if (text === this.text)
			return;

		this.text = text;
		t.replaceChildren(...(text ? text.trim().split('\n').map(l => this.line(l)) : [ _('No nettune lines in the system log yet.') ]));
		if (end)
			t.scrollTop = t.scrollHeight;
	},

	refreshLog() {
		return L.resolveDefault(callLog(), '').then(text => this.showLog(text));
	},

	redraw() {
		this.node.replaceChildren(this.draw());
	},

	handleCheck() {
		return update.check(true).then(u => {
			this.u = u;
			if (!u)
				ui.addNotification(null, E('p', _('Could not read the latest version from GitHub.')), 'warning');
			this.redraw();
		});
	},

	handleUpdate() {
		return callUpdate().then(r => {
			if (!r || r.error)
				throw new Error(r && r.error ? rpcError(r.error) : _('No answer from nettune.'));

			this.st.running = true;
			this.watch();
		}).catch(e => ui.addNotification(null, E('p', [ _('Update failed to start: %s').format(e.message) ]), 'error'));
	},

	// follow the update until it ends; new LuCI files need a page reload
	watch() {
		const fn = () => L.resolveDefault(callUpdateStatus(), {}).then(st => {
			// no answer while rpcd reloads for the new files: ask again next round
			if (st.running == null)
				return;

			this.st = st;
			this.redraw();
			this.refreshLog();

			if (st.running)
				return;

			poll.remove(fn);
			update.forget();

			if ((st.log || '').split('\n').pop().indexOf('done') == 0)
				ui.addNotification(null, E('p', [
					_('nettune %s is installed.').format(st.installed), ' ',
					E('a', { 'href': '#', 'click': () => location.reload() }, _('Reload the page'))
				]), 'info');
			else
				ui.addNotification(null, E('p', _('Update failed, see the log below.')), 'error');
		});

		this.redraw();
		poll.add(fn, 2);
	},

	render(data) {
		this.u = data[0];
		this.st = data[1];
		this.node = E('div', {}, this.draw());
		this.log = E('div', { 'style': 'height:22em;overflow:auto;border:1px solid rgba(128,128,128,.35);border-radius:3px;padding:.3em .6em;font:12px/1.6 monospace' });
		this.showLog(data[2]);
		this.support = E('div', {}, E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(this, 'handleSupport')
		}, _('Show support info')));
		poll.add(() => this.refreshLog(), 5);

		if (this.st.running)
			this.watch();

		// drawn off the page, so to the end once it is on it
		requestAnimationFrame(() => { this.log.scrollTop = this.log.scrollHeight; });

		return E([], [
			E('h2', _('Updates & logs')),
			E('div', { 'class': 'cbi-map-descr' }, _('For nettune and its LuCI app.')),
			E('div', { 'class': 'cbi-section' }, [ E('h3', _('Version')), this.node ]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Log')),
				E('div', { 'class': 'cbi-section-descr' }, _('nettune lines from the system log, newest at the bottom. Refreshed every 5 seconds.')),
				this.log
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Support info')),
				E('div', { 'class': 'cbi-section-descr' }, _('Status and full log to paste into a forum post.')),
				this.support
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
