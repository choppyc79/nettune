'use strict';
'require baseclass';
'require dom';
'require rpc';
'require uci';

const KEY = 'nettune-update';

const callCheck = rpc.declare({ object: 'luci.nettune', method: 'check' });

return baseclass.extend({
	// { installed, latest, available }; kept for the browser session, so GitHub is asked once per login;
	// null when update_check is 0 or GitHub cannot be reached
	check() {
		let u = null;

		try { u = JSON.parse(sessionStorage.getItem(KEY)); } catch (e) {}
		if (u)
			return Promise.resolve(u);

		return uci.load('nettune').then(function() {
			return uci.get('nettune', 'main', 'update_check') == '0' ? null : callCheck();
		}).then(function(r) {
			if (!r || r.error)
				return null;

			try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch (e) {}

			return r;
		}).catch(() => null);
	},

	// notice at the top of a page, filled in later so a slow or missing GitHub never holds the page
	banner() {
		const n = E('div');

		this.check().then(u => dom.content(n, (u && u.available) ? E('div', { 'class': 'alert-message notice' }, [
			E('strong', _('Update available')), ' ',
			_('nettune %s is on GitHub, %s is installed. Update with the package manager, or re-run install.sh if installed that way.').format(u.latest, u.installed)
		]) : E([])));

		return n;
	}
});
