'use strict';
'require view';
'require form';
'require rpc';
'require poll';
'require ui';
'require nettune.update as update';

const callUpdate = rpc.declare({ object: 'luci.nettune', method: 'update' });
const callUpdateStatus = rpc.declare({ object: 'luci.nettune', method: 'update_status' });
const ro = !L.hasViewPermission() || null;

const VIA = { apk: _('apk package'), opkg: _('opkg package'), script: _('install.sh') };

function row(k, v) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'width': '33%' }, [ k ]),
		E('td', { 'class': 'td left' }, [ v ])
	]);
}

return view.extend({
	load() {
		return Promise.all([ update.check(), L.resolveDefault(callUpdateStatus(), {}) ]);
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
			]),
			st.log ? E('pre', { 'style': 'margin-top:1em;max-height:20em;overflow:auto;white-space:pre-wrap' }, [ st.log ]) : ''
		]);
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
				throw new Error(r && r.error ? r.error : _('no answer'));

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
				ui.addNotification(null, E('p', _('Update failed, see the output below.')), 'error');
		});

		this.redraw();
		poll.add(fn, 2);
	},

	render(data) {
		this.u = data[0];
		this.st = data[1];
		this.node = E('div', {}, this.draw());

		if (this.st.running)
			this.watch();

		const m = new form.Map('nettune', null, null);
		const s = m.section(form.NamedSection, 'main', 'nettune', _('Settings'));
		const o = s.option(form.Flag, 'update_check', _('Check for updates'),
			_('Asks GitHub once per login and shows a notice on Status > Overview and every nettune page.'));
		o.default = '1';
		o.rmempty = false;

		return m.render().then(node => E([], [
			E('h2', _('Advanced')),
			E('div', { 'class': 'cbi-map-descr' }, _('Version and updates for nettune and its LuCI app.')),
			E('div', { 'class': 'cbi-section' }, [ E('h3', _('Version')), this.node ]),
			node
		]));
	}
});
