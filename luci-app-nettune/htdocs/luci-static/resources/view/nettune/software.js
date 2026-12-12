'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require nettune.update as update';

const CALL = '/usr/libexec/nettune-call';
const ro = !L.hasViewPermission() || null;

// what each package is used for
const USE = {
	'irqbalance': _('Spreads interrupts over CPUs. Used by Automatic and irqbalance interrupt modes. Removing it also removes luci-app-irqbalance.'),
	'ethtool': _('Needed for Port features (EEE, flow control, GRO).'),
	'luci-app-irqbalance': _('LuCI page for irqbalance. Reload after install or remove to update the menu.')
};

return view.extend({
	load() {
		return L.resolveDefault(fs.exec(CALL, [ 'packages' ]).then(res => JSON.parse(res.stdout)), {});
	},

	handlePackage(action, name) {
		return fs.exec_direct(CALL, [ action, name ], 'json').then(function(r) {
			if (r.error)
				throw new Error(r.error);

			ui.addNotification(null, E('p', (action == 'install' ? _('%s is installed.') : _('%s is removed.')).format(name)), 'info');
		}).catch(function(e) {
			ui.addNotification(null, E('div', [
				E('p', (action == 'install' ? _('Installing %s failed:') : _('Removing %s failed:')).format(name)),
				E('pre', {}, e.message)
			]), 'error');
		}).then(L.bind(this.load, this)).then(L.bind(function(d) {
			dom.content(document.getElementById('nettune-packages'), this.table(d));
		}, this));
	},

	table(d) {
		const head = [ _('Package'), _('Used for'), _('Status'), '' ];

		return E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, head.map(t => E('th', { 'class': 'th' }, t)))
		].concat((d.packages || []).map(p => E('tr', { 'class': 'tr' }, [
			p.name,
			USE[p.name] || '',
			E('span', { 'class': 'label ' + (p.installed ? 'success' : 'warning') },
				p.installed ? _('Installed') : _('Not installed')),
			E('button', {
				'class': 'btn cbi-button ' + (p.installed ? 'cbi-button-remove' : 'cbi-button-apply'),
				'click': ui.createHandlerFn(this, 'handlePackage', p.installed ? 'remove' : 'install', p.name),
				'disabled': ro
			}, p.installed ? _('Remove') : _('Install'))
		].map((c, i) => E('td', { 'class': 'td', 'data-title': head[i] }, c))))));
	},

	render(d) {
		return E([], [
			update.banner(),
			E('h2', 'nettune'),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Packages')),
				E('div', { 'class': 'cbi-section-descr' },
					_('Optional helpers. nettune works without them, but settings that need a missing package do nothing. Install uses %s and needs internet.').format(d.manager || '-')),
				E('div', { 'id': 'nettune-packages' },
					d.packages ? this.table(d) : E('em', _('Could not read the package list from %s.').format(CALL)))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
