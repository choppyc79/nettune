'use strict';
'require baseclass';
'require nettune.update as update';

// Status > Overview, the page LuCI opens after login: shown only when an update is out
return baseclass.extend({
	title: _('nettune'),

	load() {
		return update.check();
	},

	render(u) {
		if (!u || !u.available)
			return null;

		return E('div', { 'class': 'alert-message notice' }, [
			_('nettune %s is out, %s is installed.').format(u.latest, u.installed), ' ',
			E('a', { 'href': L.url('admin/network/nettune/advanced') }, _('Update on the Updates & logs tab'))
		]);
	}
});
