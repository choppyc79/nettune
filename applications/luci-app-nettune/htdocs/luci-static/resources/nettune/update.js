'use strict';
'require baseclass';
'require dom';
'require rpc';
'require uci';

const KEY = 'nettune-update';
// a failed check (e.g. a login just after boot, before the WAN is up) is asked again after this
const RETRY = 300000;

const callCheck = rpc.declare({ object: 'luci.nettune', method: 'check' });

return baseclass.extend({
	// { installed, latest, available, via }, or null when update_check is 0 or GitHub cannot be
	// reached. GitHub is asked once per login: the answer is kept against the LuCI session, so
	// every page and browser tab shares it. force asks again, even with update_check off
	check(force) {
		const sid = L.env.sessionid;

		if (force)
			return this.ask(sid);

		return uci.load('nettune').then(() => {
			let c = null;

			if (uci.get('nettune', 'main', 'update_check') == '0')
				return null;

			try { c = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}

			return (c && c.sid == sid && (c.r || Date.now() - c.t < RETRY)) ? c.r : this.ask(sid);
		}).catch(() => null);
	},

	// one request at a time: the Status page include polls while the first may still be waiting
	ask(sid) {
		if (!this.pending)
			this.pending = callCheck().then(function(r) {
				r = (r && !r.error) ? r : null;

				// a failure is kept for a few minutes, so a router without internet is not asked on every poll
				try { localStorage.setItem(KEY, JSON.stringify({ sid: sid, r: r, t: Date.now() })); } catch (e) {}

				return r;
			}).catch(() => null).finally(() => { this.pending = null; });

		return this.pending;
	},

	// after an update the installed version has changed
	forget() {
		try { localStorage.removeItem(KEY); } catch (e) {}
	},

	// notice at the top of a page, filled in later so a slow or missing GitHub never holds the page
	banner() {
		const n = E('div');

		this.check().then(u => dom.content(n, (u && u.available) ? E('div', { 'class': 'alert-message notice' }, [
			E('strong', _('Update available')), ' ',
			_('nettune %s is out, %s is installed.').format(u.latest, u.installed), ' ',
			E('a', { 'href': L.url('admin/network/nettune/advanced') }, _('Update on the Advanced tab'))
		]) : E([])));

		return n;
	}
});
