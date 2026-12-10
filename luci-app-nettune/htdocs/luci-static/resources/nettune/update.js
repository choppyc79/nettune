'use strict';
'require baseclass';
'require fs';
'require uci';
'require ui';

const CALL = '/usr/libexec/nettune-call';
const KEY = 'nettune-update';
const ro = !L.hasViewPermission() || null;

function forget() {
	try { sessionStorage.removeItem(KEY); } catch (e) {}
}

return baseclass.extend({
	// reply of "check"; kept for the browser session, so GitHub is asked once per login, not per page
	check(force) {
		let u = null;

		if (!force)
			try { u = JSON.parse(sessionStorage.getItem(KEY)); } catch (e) {}

		return u ? Promise.resolve(u) : fs.exec_direct(CALL, [ 'check' ], 'json').then(function(r) {
			if (r.error)
				throw new Error(r.error);

			try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch (e) {}

			return r;
		});
	},

	// the check the pages run on opening, unless update_check is 0; null when off or offline
	auto() {
		return uci.load('nettune').then(L.bind(function() {
			return uci.get('nettune', 'main', 'update_check') == '0' ? null : this.check(false);
		}, this)).catch(() => null);
	},

	// notice for the top of a page while an update is available
	notice(u) {
		return (u && u.available) ? E('div', { 'class': 'alert-message notice' }, [
			_('nettune %s is available, you have %s.').format(u.latest, u.installed), ' ',
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': ui.createHandlerFn(this, 'ask', u),
				'disabled': ro
			}, _('Update...'))
		]) : E([]);
	},

	ask(u) {
		ui.showModal(_('Update nettune'), [
			E('p', _('Update nettune from %s to %s? The scripts and these pages are replaced. Your settings and the tuning in effect are kept: press Re-apply on the Overview tab afterwards to run the new script.').format(u.installed, u.latest)),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				E('button', { 'class': 'btn cbi-button cbi-button-apply', 'click': ui.createHandlerFn(this, 'run') }, _('Update'))
			])
		]);
	},

	run() {
		ui.showModal(_('Update nettune'), [ E('p', { 'class': 'spinning' }, _('Downloading and installing...')) ]);

		return fs.exec_direct(CALL, [ 'update' ], 'json').then(function(u) {
			if (u.error)
				throw new Error(u.error);

			forget();
			if (!u.updated)
				return window.location.reload();

			ui.showModal(_('Update nettune'), [ E('p', { 'class': 'spinning' }, _('Updated to %s. Reloading the page...').format(u.installed)) ]);

			// refresh the browser's cached copies of the pages before reloading
			const v = L.env.resource_version ? '?v=' + L.env.resource_version : '';

			return Promise.all([ 'view/nettune/overview', 'view/nettune/tuning', 'view/nettune/software', 'view/nettune/advanced', 'nettune/update' ].map(n =>
				fetch('%s/%s.js%s'.format(L.env.base_url, n, v), { cache: 'reload' }).catch(() => null)
			)).then(() => window.setTimeout(() => window.location.reload(), 1500));
		}).catch(function(e) {
			ui.hideModal();
			ui.addNotification(null, E('p', _('Update failed: %s').format(e.message)), 'error');
		});
	}
});
