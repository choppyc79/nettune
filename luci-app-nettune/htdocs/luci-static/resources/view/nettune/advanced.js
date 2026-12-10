'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require form';
'require nettune.update as update';

const CALL = '/usr/libexec/nettune-call';
const REPO = 'https://github.com/choppyc79/nettune';
const ro = !L.hasViewPermission() || null;

function row(name, value) {
	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'width': '33%' }, name),
		E('td', { 'class': 'td left' }, value)
	]);
}

function call(cmd) {
	return fs.exec(CALL, [ cmd ]).then(res => JSON.parse(res.stdout));
}

function fail(what, e) {
	ui.addNotification(null, E('p', '%s: %s'.format(what, e.message)), 'error');
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(call('status'), {}),
			L.resolveDefault(fs.exec('/usr/sbin/nettune-status'), {})
		]);
	},

	// u: reply of "check", null before the first check
	update(installed, u) {
		const rows = [ row(_('Installed version'), installed || _('unknown')) ];
		const btns = [ E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(this, 'handleCheck')
		}, _('Check now')) ];

		if (u) {
			rows.push(row(_('Latest version'), u.latest));
			rows.push(row(_('Status'), E('span', {
				'class': 'label ' + (u.available ? 'warning' : 'success')
			}, u.available ? _('Update available') : _('Up to date'))));

			if (u.available)
				btns.push(' ', E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(update, 'ask', u),
					'disabled': ro
				}, _('Update to %s...').format(u.latest)));
		}

		rows.push(row(_('Source'), E('a', { 'href': REPO, 'target': '_blank', 'rel': 'noreferrer' }, REPO)));

		return [ E('table', { 'class': 'table' }, rows), E('div', { 'style': 'margin-top:1em' }, btns) ];
	},

	show(installed, u) {
		dom.content(document.getElementById('nettune-update'), this.update(installed, u));
	},

	handleCheck() {
		return update.check(true).then(L.bind(function(u) {
			this.show(u.installed, u);
		}, this)).catch(fail.bind(null, _('Update check failed')));
	},

	render(data) {
		const status = (data[1].stdout || '').trim();
		const m = new form.Map('nettune', 'nettune');
		const s = m.section(form.NamedSection, 'main', 'nettune', _('Update'),
			_('Updates come from the main branch on GitHub. With automatic checks on, the latest version is looked up once per login when a nettune page opens, and a notice offers the update; nothing is installed until you confirm it.'));
		const o = s.option(form.Flag, 'update_check', _('Check for updates automatically'));

		o.default = '1';
		o.rmempty = false;

		update.auto().then(L.bind(function(u) {
			if (u)
				this.show(u.installed, u);
		}, this));

		return m.render().then(L.bind(function(node) {
			node.querySelector('.cbi-section').appendChild(
				E('div', { 'id': 'nettune-update' }, this.update(data[0].version, null)));

			return E([], [
				node,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', _('Details')),
					E('pre', {}, status || _('Could not run /usr/sbin/nettune-status.'))
				])
			]);
		}, this));
	}
});
