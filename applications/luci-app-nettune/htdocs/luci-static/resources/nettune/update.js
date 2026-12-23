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
// OpenWrt's own packet steering
const OWRT = { '': _('Default'), '0': _('Off'), '1': _('On'), '2': _('On, all CPUs') };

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

	// "00000000,000000ff" -> [ 0, ..., 7 ]
	maskCpus(m) {
		const h = (m || '').replace(/,/g, ''), out = [];

		if (/^[0-9a-f]+$/i.test(h))
			for (let i = 0; i < h.length; i++)
				for (let b = 0; b < 4; b++)
					if (parseInt(h[h.length - 1 - i], 16) >> b & 1)
						out.push(i * 4 + b);

		return out;
	},

	// [ 0, 1, 2, 3, 6 ] -> "0-3,6"; "-" when empty
	fmtCpus(a) {
		const r = [];

		a.forEach((c, i) => (i && c == a[i - 1] + 1) ? r[r.length - 1][1] = c : r.push([ c, c ]));

		return r.map(x => x[0] == x[1] ? x[0] : x[0] + (x[1] == x[0] + 1 ? ',' : '-') + x[1]).join(',') || '-';
	},

	owrt: st => OWRT[st.packet_steering] || _('On'),

	// what is in use now, by uci option: text, or for a port feature a list of { text, ok, bad },
	// ok where it is what nettune set and bad where it is not. One value when all ports share it,
	// else each port's
	inUse(st, h) {
		const all = st.ports || [], up = (h.ports || []).filter(p => p.up);
		const each = (l, v) => l.every(p => v(p) == v(l[0])) ? (l.length ? v(l[0]) : '') : l.map(p => p.name + ' ' + v(p)).join('; ');
		const cpus = k => p => parseInt(p[k], 16) ? this.fmtCpus(this.maskCpus(p[k])) : _('Off');
		const feature = k => {
			const l = up.filter(p => p[k] && this.feature(k, p[k].now)), v = p => this.feature(k, p[k].now);
			const item = (p, text) => ({ text: text, ok: !!p[k].want && !this.differs(k, p[k]), bad: this.differs(k, p[k]) });

			return l.length && l.every(p => p[k].now == l[0][k].now && !this.differs(k, p[k]))
				? [ item(l.find(p => p[k].want) || l[0], v(l[0])) ] : l.map(p => item(p, p.name + ' ' + v(p)));
		};

		return Object.assign({}, st.sysctl, {
			// ports whose receiving is shared
			steering: all.filter(p => p.rss || parseInt(p.rps, 16))
				.map(p => parseInt(p.rps, 16) ? p.name : _('%s (in hardware)').format(p.name)).join(', '),
			rps: each(all, cpus('rps')),
			xps: each(all.filter(p => p.txq > 1), cpus('xps')),
			rfs_flows: each(all, p => p.rfs > 0 ? _('%s flows per queue').format(p.rfs) : _('Off')),
			packet_steering: st.cpus ? this.owrt(st) : '',
			governor: st.governor || '',
			irq: all.filter(p => p.irq).map(p => _('%s on CPU %s').format(p.name, this.fmtCpus(p.irq.split(' ').map(Number)))).join('; '),
			link_speed: feature('speed'),
			eee: feature('eee'),
			pause: feature('pause'),
			gro: feature('gro')
		});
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
