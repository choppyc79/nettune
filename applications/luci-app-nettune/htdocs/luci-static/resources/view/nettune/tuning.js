'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require poll';
'require nettune.update as update';

// "4-7" style text for a list of CPU objects
function range(list) {
	const ids = list.map(c => c.id);

	if (!ids.length)
		return '-';

	return ids.every((id, i) => !i || id == ids[i - 1] + 1) && ids.length > 1
		? ids[0] + '-' + ids[ids.length - 1]
		: ids.join(', ');
}

// 2500 -> "2.5 Gb/s", 100 -> "100 Mb/s"
function mbps(v) {
	return v >= 1000 ? '%s Gb/s'.format(v / 1000) : '%d Mb/s'.format(v);
}

// "eth1 (r8169, now 1 Gb/s)"
function portLabel(p) {
	return '%s (%s%s)'.format(p.name, p.driver, p.speed > 0 ? ', ' + _('now %s').format(mbps(p.speed)) : '');
}

const callStatus = rpc.declare({ object: 'luci.nettune', method: 'status' });

return view.extend({
	load() {
		return L.resolveDefault(callStatus(), {});
	},

	render(st) {
		const cpus = st.cpus || [],
		      ports = st.ports || [],
		      fast = cpus.filter(c => c.fast),
		      mixed = fast.length < cpus.length;
		let m, s, o;

		const cpuLabel = c => 'CPU %d%s%s'.format(c.id,
			c.mhz ? ' · %s GHz'.format((c.mhz / 1000).toFixed(1)) : '',
			mixed ? (c.fast ? ' · ' + _('fast') : ' · ' + _('efficiency')) : '');

		// an "all / fast / choose" selector plus the CPU tick list it opens
		const pick = function(tab, name, title, descr, dep) {
			let o = s.taboption(tab, form.ListValue, name, title, descr);

			o.value('all', _('All CPUs (%s)').format(range(cpus)));
			o.value('fast', mixed ? _('Fast cores only (%s)').format(range(fast)) : _('Fast cores only (all cores are the same here)'));
			o.value('custom', _('Choose...'));
			o.default = 'all';

			if (dep)
				o.depends.apply(o, dep);

			let l = s.taboption(tab, form.MultiValue, name + '_cpus', _('CPUs'));

			cpus.forEach(c => l.value(String(c.id), cpuLabel(c)));

			const want = {};

			want[name] = 'custom';

			if (dep)
				want[dep[0]] = dep[1];

			l.depends(want);

			return o;
		};

		const keep = function(tab, name, title, descr) {
			let o = s.taboption(tab, form.ListValue, name, title, descr);

			o.value('keep', _('Do not change'));
			o.value('on', _('On'));
			o.value('off', _('Off'));
			o.default = 'keep';

			return o;
		};

		// an optional kernel limit within a sane range; the placeholder is the value in effect now
		const limit = function(tab, name, title, descr, min, max) {
			let o = s.taboption(tab, form.Value, name, title,
				_('%s %d to %d, blank: unchanged.').format(descr, min, max));

			o.datatype = 'range(%d,%d)'.format(min, max);
			o.optional = true;
			o.placeholder = (st.sysctl || {})[name];

			return o;
		};

		m = new form.Map('nettune', 'nettune',
			_('Used by Apply. Save & Apply re-applies at once while tuning is active.'));

		s = m.section(form.NamedSection, 'main', 'nettune');
		s.tab('steer', _('Packet steering'));
		s.tab('irq', _('Interrupts'));
		s.tab('cpu', _('CPU'));
		s.tab('nic', _('Port features'));
		s.tab('ct', _('Connections'));
		s.tab('expert', _('Expert'));

		/* packet steering */

		o = s.taboption('steer', form.DummyValue, '_ports', _('Detected ports'));
		o.cfgvalue = function() {
			return ports.length
				? ports.map(p => '%s (%s, %d RX / %d TX%s)'.format(p.name, p.driver, p.rxq, p.txq,
					p.rss ? ', ' + _('hardware RSS') : '')).join(' · ')
				: _('none');
		};

		o = s.taboption('steer', form.ListValue, 'steering', _('Receive steering (RPS/XPS)'),
			_('Spreads packet processing over CPUs in software. Automatic skips only ports with an RSS queue per CPU.'));
		o.value('auto', _('Automatic'));
		o.value('on', _('On for every port'));
		o.value('off', _('Off'));
		o.default = 'auto';

		pick('steer', 'rps', _('Receive CPUs (RPS)'),
			_('CPUs that process received packets. Fast cores are the usual pick.'));

		pick('steer', 'xps', _('Transmit CPUs (XPS)'),
			_('CPUs that send per TX queue. Needs more than one TX queue.'));

		o = s.taboption('steer', form.ListValue, 'rfs_flows', _('RFS flows per queue'),
			_('Keeps a flow on the CPU running its program. Only helps traffic ending on the router (VPN, proxy, file sharing).'));
		o.value('0', _('Off'));
		[ 128, 256, 512, 1024, 2048, 4096, 8192 ].forEach(v => o.value(String(v),
			v == 128 ? _('%d (default, light use)').format(v) : v == 8192 ? _('%d (busy server)').format(v) : String(v)));
		o.default = '128';
		// keep a value set by hand before this was a list
		o.load = function(sid) {
			const v = this.super('load', [ sid ]);
			if (v != null && !this.keylist.includes(v))
				this.value(v);
			return v;
		};

		o = s.taboption('steer', form.ListValue, 'packet_steering', _('OpenWrt packet steering'),
			_('Rewrites these masks on network events, so keep it off while nettune steers.'));
		o.value('off', _('Turn off (recommended)'));
		o.value('keep', _('Do not change'));
		o.default = 'off';

		/* interrupts */

		o = s.taboption('irq', form.ListValue, 'irq', _('NIC interrupts'),
			_('CPUs that take port interrupts. Automatic uses irqbalance only for ports with hardware RSS.'));
		o.value('auto', _('Automatic'));
		o.value('pin', _('Pin to chosen CPUs'));
		o.value('map', _('Choose per interrupt'));
		o.value('irqbalance', _('Let irqbalance decide') + (st.irqbalance == 'not installed' ? ' ' + _('(not installed)') : ''));
		o.value('off', _('irqbalance off, no pinning'));
		o.value('keep', _('Do not change'));
		o.default = 'auto';

		o = pick('irq', 'irq_pin', _('Interrupt CPUs'),
			_('Port interrupts are spread round-robin over these CPUs.'), [ 'irq', 'pin' ]);
		o.default = 'fast';

		// one CPU list per interrupt, all kept in irq_map as "port=cpu,cpu" by position
		const mapped = p => (L.toArray(uci.get('nettune', 'main', 'irq_map'))
			.find(e => e.split('=')[0] == p.name) || '').split('=').slice(1).join('').split(',');
		const irqs = ports.flatMap(p => (p.irqs || []).map(q => [ p, q ]));

		irqs.forEach(([ p, q ], n) => {
			o = s.taboption('irq', form.ListValue, '_irq%d'.format(n), '%s · IRQ %d'.format(p.name, q.irq));
			o.depends('irq', 'map');
			cpus.forEach(c => o.value(String(c.id), cpuLabel(c)));
			// not chosen yet: the CPU it is on now, saved as shown
			o.forcewrite = true;
			o.load = () => {
				const v = mapped(p)[q.pos - 1];
				return /^\d+$/.test(v) ? v : String(parseInt(q.cpus) || 0);
			};
			o.write = (sid, v) => {
				const cur = L.toArray(uci.get('nettune', 'main', 'irq_map')), l = mapped(p);

				l[q.pos - 1] = v;

				const e = p.name + '=' + Array.from(l, c => c || '-').join(',');

				if (!cur.includes(e))
					uci.set('nettune', 'main', 'irq_map', cur.filter(x => x.split('=')[0] != p.name).concat(e));
			};
			o.remove = () => uci.unset('nettune', 'main', 'irq_map');
		});

		if (!irqs.length) {
			o = s.taboption('irq', form.DummyValue, '_irqs', _('Interrupts'));
			o.depends('irq', 'map');
			o.cfgvalue = () => _('None found. Some drivers only show them once the port has been up.');
		}

		/* CPU */

		// without cpufreq there is nothing to choose, and start leaves the governor alone
		if (st.governors) {
			o = s.taboption('cpu', form.ListValue, 'governor', _('CPU governor'),
				_('Performance gives the steadiest packet handling. Now: %s.').format(st.governor));
			st.governors.split(/\s+/).filter(g => g).forEach(g => o.value(g));
			o.value('keep', _('Do not change'));
			o.default = 'performance';
		}
		else {
			o = s.taboption('cpu', form.DummyValue, '_governor', _('CPU governor'));
			o.cfgvalue = () => _('No CPU frequency scaling on this device, so nothing to set.');
		}

		/* port features */

		o = s.taboption('nic', form.MultiValue, 'nic_ports', _('Ports'),
			_('Ports these settings apply to. None selected: all.'));
		ports.forEach(p => o.value(p.name, portLabel(p)));

		// speeds any port supports; without ethtool they cannot be read, so the usual ones
		const speeds = [ ...new Set(ports.flatMap(p => (p.speeds || '').split(' ').filter(v => v > 0).map(Number))) ]
			.sort((a, b) => a - b);

		o = s.taboption('nic', form.ListValue, 'link_speed', _('Link speed'),
			_('Advertises only this speed, full duplex, e.g. to hold a 2.5G port at 1 Gb/s. Persists; re-negotiates the link.'));
		o.value('keep', _('Do not change'));
		(speeds.length ? speeds : [ 10, 100, 1000, 2500, 5000, 10000 ]).forEach(v => o.value(String(v), mbps(v)));
		o.default = 'keep';

		if (st.ethtool) {
			keep('nic', 'eee', _('Energy Efficient Ethernet'),
				_('Can add latency or link drops on some 2.5G ports. Re-negotiates the link.'));
			keep('nic', 'pause', _('Flow control (pause frames)'),
				_('Lets the far end pause traffic, which can work against QoS. Re-negotiates the link.'));
			keep('nic', 'gro', _('Receive offload (GRO)'),
				_('Merges received packets. Best left on.'));
		}
		else {
			o = s.taboption('nic', form.DummyValue, '_ethtool', _('More features'));
			o.cfgvalue = () => _('Install ethtool for EEE, flow control, GRO and real port speeds.');
		}

		/* connections */

		limit('ct', 'ct_udp', _('UDP timeout'),
			_('Seconds a one-way UDP flow is kept.'), 10, 3600);

		limit('ct', 'ct_udp_stream', _('UDP stream timeout'),
			_('Seconds an idle two-way UDP flow (game, call, VPN) is kept.'), 30, 3600);

		limit('ct', 'ct_tcp', _('TCP established timeout'),
			_('Seconds an idle established TCP connection is kept.'), 300, 432000);

		limit('ct', 'ct_max', _('Connection table size'),
			_('Max tracked connections; new ones drop when full.'), 1024, 2097152);

		/* expert */

		limit('expert', 'backlog', _('Backlog queue length'),
			_('Packets a CPU may queue before dropping.'), 100, 100000);

		limit('expert', 'budget', _('Packets per poll round'),
			_('Packets per network poll round.'), 50, 10000);

		limit('expert', 'budget_usecs', _('Poll round time limit'),
			_('Microseconds per network poll round.'), 500, 100000);

		// the speeds above are from page load; keep them live, as Apply re-negotiates the links.
		// Only the label: a multi-select item also holds the checkbox ui.Dropdown put in it
		poll.add(() => L.resolveDefault(callStatus(), {}).then(st => {
			const field = m.findElement('data-field', 'cbid.nettune.main.nic_ports');

			(st.ports || []).forEach(p => field && field.querySelectorAll('li[data-value="%s"]'.format(p.name))
				.forEach(li => (li.querySelector('label') || li).textContent = portLabel(p)));
		}), 15);

		return m.render().then(node => E([], [
			update.banner(),
			// without the status the CPU, port and ethtool details below are missing, not absent
			st.cpus ? '' : E('div', { 'class': 'alert-message warning' },
				_('Could not read the status from luci.nettune, so CPUs, ports and port features may be missing below. Saved settings still apply.')),
			node
		]));
	}
});
