'use strict';
'require view';
'require form';
'require rpc';
'require poll';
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
		return Promise.all([ update.check(), L.resolveDefault(callUpdateStatus(), {}), L.resolveDefault(callLog(), '') ]);
	},

	// version table and buttons, redrawn after Check now and while an update runs
	draw() {
		const u = this.u, st = this.st, busy = st.running;

		return E([], [
			E('table', { 'class': 'table' }, [
				row(_('Installed'), st.installed || '-'),
				row(_('Latest on GitHub'), u ? u.latest : _('Not checked')),
				row(_('Installed with'), VIA[st.via] || '-')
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
				}, _('Changes'))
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

	// nettune lines of the system log, as on Status > System Log; stays at the end unless scrolled up
	showLog(text) {
		const t = this.log, end = t.scrollTop + t.clientHeight >= t.scrollHeight - 5;

		t.value = text || _('No nettune lines in the system log yet.');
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
		this.log = E('textarea', {
			'class': 'cbi-input-textarea', 'readonly': 'readonly', 'wrap': 'off', 'rows': 20,
			'style': 'width:100%;margin-top:1em;font-size:12px;font-family:monospace'
		});
		this.showLog(data[2]);
		this.support = E('div', {}, E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(this, 'handleSupport')
		}, _('Show support info')));
		this.log.scrollTop = this.log.scrollHeight;
		poll.add(() => this.refreshLog(), 5);

		if (this.st.running)
			this.watch();

		const m = new form.Map('nettune', null, null);
		const s = m.section(form.NamedSection, 'main', 'nettune');
		const o = s.option(form.Flag, 'update_check', _('Check for updates'),
			_('Asks GitHub once per login and shows a notice on Status > Overview and every nettune page.'));
		o.default = '1';
		o.rmempty = false;

		return m.render().then(node => E([], [
			E('h2', _('Updates & logs')),
			E('div', { 'class': 'cbi-map-descr' }, _('Version, updates and log for nettune and its LuCI app.')),
			E('div', { 'class': 'cbi-section' }, [ E('h3', _('Version')), this.node ]),
			node,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Support info')),
				E('div', { 'class': 'cbi-section-descr' }, _('Status and log in one block, to paste into a forum post. Includes device and OpenWrt version.')),
				this.support
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Log')),
				E('div', { 'class': 'cbi-section-descr' }, _('nettune lines of the system log (logread -e nettune): apply, restore, reloads with what triggered them, and updates. Refreshed every 5 seconds.')),
				this.log
			])
		]));
	}
});
