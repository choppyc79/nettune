'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require uci';

const KEY = 'nettune-update';
// a failed check (e.g. a login just after boot, before the WAN is up) is asked again after this
const RETRY = 300000;

const callCheck = rpc.declare({ object: 'luci.nettune', method: 'check' });
const callService = rpc.declare({ object: 'luci.nettune', method: 'service', params: [ 'action' ] });
const callHealth = rpc.declare({ object: 'luci.nettune', method: 'health' });
const SERVICE_ERROR = {
	start: _('Failed to apply nettune: %s'),
	stop: _('Failed to turn off and restore nettune: %s'),
	enable: _('Failed to enable nettune at boot: %s'),
	disable: _('Failed to disable nettune at boot: %s')
};

const NOW = { on: _('On'), off: _('Off'), rx: _('Receive only'), tx: _('Send only') };

return baseclass.extend({
	// live counters and port settings; {} when they cannot be read
	health: () => L.resolveDefault(callHealth(), {}),

	// 2500 -> "2.5 Gb/s", 100 -> "100 Mb/s"
	mbps: v => v >= 1000 ? _('%s Gb/s').format(v / 1000) : _('%d Mb/s').format(v),

	// $k=speed|eee|pause|gro of a port as text, '' while it is not known
	feature(k, v) {
		return k == 'speed' ? (v > 0 ? this.mbps(v) : '') : NOW[v] || '';
	},

	// the port reports something else than nettune set
	differs(k, x) {
		return !!(x && x.want && x.now != x.want && this.feature(k, x.now));
	},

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

	// start|stop|enable|disable, then a page reload to show the result
	service(action) {
		return callService(action).then(function(r) {
			if (!r || r.code !== 0)
				throw new Error(r && (r.error || r.output) ? (r.error || r.output) : _('exit code %s').format(r ? r.code : '?'));

			window.location.reload();
		}).catch(function(e) {
			const msg = SERVICE_ERROR[action]
				? SERVICE_ERROR[action].format(e.message)
				: _('"nettune %s" failed: %s').format(action, e.message);

			ui.addNotification(null, E('p', [ msg ]), 'error');
		});
	},

	// a warning with an Apply button
	applyNotice(text) {
		return E('div', { 'class': 'alert-message warning' }, [
			text, ' ',
			E('button', {
				'class': 'btn cbi-button cbi-button-apply',
				'click': ui.createHandlerFn(this, 'service', 'start'),
				'disabled': !L.hasViewPermission() || null
			}, _('Apply now'))
		]);
	},

	// notice at the top of a page, filled in later so a slow or missing GitHub never holds the page
	banner() {
		const n = E('div');

		this.check().then(u => dom.content(n, (u && u.available) ? E('div', { 'class': 'alert-message notice' }, [
			E('strong', _('Update available')), ' ',
			_('nettune %s is out, %s is installed.').format(u.latest, u.installed), ' ',
			E('a', { 'href': L.url('admin/network/nettune/advanced') }, _('Update on the Updates & logs tab'))
		]) : E([])));

		return n;
	}
});
