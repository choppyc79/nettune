'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require form';
'require nettune.update as update';

const CALL = '/usr/libexec/nettune-call';
const REPO = 'https://github.com/choppyc79/nettune';

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(fs.exec(CALL, [ 'status' ]).then(res => JSON.parse(res.stdout)), {}),
			L.resolveDefault(fs.exec('/usr/sbin/nettune-status'), {})
		]);
	},

	// installed version, state badge once checked (u: reply of "check"), Check now
	version(installed, u) {
		return E('div', { 'style': 'display:flex;align-items:center;gap:.6em;flex-wrap:wrap' }, [
			E('strong', installed || _('unknown')),
			u ? E('span', { 'class': 'label ' + (u.available ? 'warning' : 'success') },
				u.available ? _('%s available').format(u.latest) : _('Up to date')) : '',
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(this, 'handleCheck')
			}, _('Check now'))
		]);
	},

	handleCheck() {
		return update.check(true).then(L.bind(function(u) {
			dom.content(this.ver, this.version(u.installed, u));
			dom.content(this.note, update.notice(u));
		}, this)).catch(function(e) {
			ui.addNotification(null, E('p', _('Update check failed: %s').format(e.message)), 'error');
		});
	},

	render(data) {
		const status = (data[1].stdout || '').trim();
		const m = new form.Map('nettune', 'nettune');
		const s = m.section(form.NamedSection, 'main', 'nettune', _('Updates'),
			_('Checked against GitHub once per login. Nothing installs until you confirm.'));
		let o;

		this.note = E('div');
		this.ver = this.version(data[0].version, null);

		update.auto().then(L.bind(function(u) {
			dom.content(this.note, update.notice(u));
			if (u)
				dom.content(this.ver, this.version(u.installed, u));
		}, this));

		o = s.option(form.DummyValue, '_version', _('Version'));
		o.renderWidget = L.bind(function() { return this.ver; }, this);

		o = s.option(form.Flag, 'update_check', _('Check automatically'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.DummyValue, '_source', _('Source'));
		o.renderWidget = () => E('a', { 'href': REPO, 'target': '_blank', 'rel': 'noreferrer' }, REPO);

		return m.render().then(L.bind(function(node) {
			return E([], [
				this.note,
				node,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', _('Diagnostics')),
					E('div', { 'class': 'cbi-section-descr' }, _('Output of nettune-status. Include it when reporting a problem.')),
					E('pre', { 'style': 'max-height:30em;overflow:auto;font-size:.85em;padding:.8em;border:1px solid rgba(128,128,128,.35);border-radius:4px' },
						status || _('Could not run /usr/sbin/nettune-status.'))
				])
			]);
		}, this));
	}
});
