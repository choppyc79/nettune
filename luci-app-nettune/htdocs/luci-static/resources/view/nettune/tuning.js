'use strict';
'require view';
'require form';
'require fs';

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

return view.extend({
	load() {
		return L.resolveDefault(fs.exec('/usr/libexec/nettune-call', [ 'status' ]).then(res => JSON.parse(res.stdout)), {});
	},

	render(st) {
		const cpus = st.cpus || [],
		      ports = st.ports || [],
		      fast = cpus.filter(c => c.fast),
		      mixed = fast.length < cpus.length;
		let m, s, o;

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

			cpus.forEach(c => l.value(String(c.id), 'CPU %d%s%s'.format(c.id,
				c.mhz ? ' · %s GHz'.format((c.mhz / 1000).toFixed(1)) : '',
				mixed ? (c.fast ? ' · ' + _('fast') : ' · ' + _('efficiency')) : '')));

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

		// an optional kernel limit; the placeholder is the value in effect now
		const limit = function(tab, name, title, descr) {
			let o = s.taboption(tab, form.Value, name, title, descr + ' ' + _('Empty leaves it alone.'));

			o.datatype = 'uinteger';
			o.optional = true;
			o.placeholder = (st.sysctl || {})[name];

			return o;
		};

		m = new form.Map('nettune', 'nettune',
			_('What Apply sets. Save & Apply re-applies straight away while the tuning is applied; otherwise the settings are used at the next Apply or boot.'));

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
			_('Spreads packet processing over the chosen CPUs in software. Automatic leaves it off only on ports whose hardware already spreads the load over every CPU (RSS with an RX queue per CPU). An RSS port with fewer queues than CPUs, such as 4 queues on an 8-core router, gets both.'));
		o.value('auto', _('Automatic'));
		o.value('on', _('On for every port'));
		o.value('off', _('Off'));
		o.default = 'auto';

		pick('steer', 'rps', _('Receive CPUs (RPS)'),
			_('The CPUs that process received packets. On a router with fast and efficiency cores, the fast cores are the usual choice.'));

		pick('steer', 'xps', _('Transmit CPUs (XPS)'),
			_('The CPUs that send on each transmit queue. Only has an effect on ports with more than one TX queue.'));

		o = s.taboption('steer', form.ListValue, 'rfs_flows', _('RFS flows per queue'),
			_('Keeps a connection on the CPU where its program runs. Only helps traffic that ends on the router itself, such as a VPN, proxy or file sharing; more entries suit more of those connections at once. The kernel rounds the size up to a power of two.'));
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
			_('OpenWrt\'s own packet steering rewrites these masks on network events, so it should be off while steering is set here.'));
		o.value('off', _('Turn off (recommended)'));
		o.value('keep', _('Do not change'));
		o.default = 'off';

		/* interrupts */

		o = s.taboption('irq', form.ListValue, 'irq', _('NIC interrupts'),
			_('Which CPUs take the interrupts of the network ports. Automatic runs irqbalance only when a port spreads its load in hardware.'));
		o.value('auto', _('Automatic'));
		o.value('pin', _('Pin to chosen CPUs'));
		o.value('irqbalance', _('Let irqbalance decide') + (st.irqbalance == 'not installed' ? ' ' + _('(not installed, see the Software tab)') : ''));
		o.value('off', _('irqbalance off, no pinning'));
		o.value('keep', _('Do not change'));
		o.default = 'auto';

		o = pick('irq', 'irq_pin', _('Interrupt CPUs'),
			_('Each port interrupt goes to the next CPU in this list, so the ports are spread over them.'), [ 'irq', 'pin' ]);
		o.default = 'fast';

		/* CPU */

		o = s.taboption('cpu', form.ListValue, 'governor', _('CPU governor'),
			st.governors
				? _('Performance keeps the cores at full speed, which gives the steadiest packet handling. Currently %s.').format(st.governor)
				: _('This device has no CPU frequency scaling, so there is nothing to set.'));
		(st.governors || '').split(/\s+/).filter(g => g).forEach(g => o.value(g));
		o.value('keep', _('Do not change'));
		o.default = 'performance';

		/* port features */

		o = s.taboption('nic', form.MultiValue, 'nic_ports', _('Ports'),
			_('The ports these settings apply to. None selected means all of them.'));
		ports.forEach(p => o.value(p.name, '%s (%s%s)'.format(p.name, p.driver,
			p.speed > 0 ? ', ' + _('now %s').format(mbps(p.speed)) : '')));

		// speeds any port supports; without ethtool they cannot be read, so the usual ones
		const speeds = [ ...new Set(ports.flatMap(p => (p.speeds || '').split(' ').filter(v => v > 0).map(Number))) ]
			.sort((a, b) => a - b);

		o = s.taboption('nic', form.ListValue, 'link_speed', _('Link speed'),
			_('Advertises only this speed, at full duplex, so the link comes up at it or not at all. Useful to hold a 2.5G port at 1 Gb/s, for example. Set in the port\'s network device, so it holds after a reboot or re-plug. Changing it re-negotiates the link.'));
		o.value('keep', _('Do not change'));
		(speeds.length ? speeds : [ 10, 100, 1000, 2500, 5000, 10000 ]).forEach(v => o.value(String(v), mbps(v)));
		o.default = 'keep';

		if (st.ethtool) {
			keep('nic', 'eee', _('Energy Efficient Ethernet'),
				_('EEE saves a little power but can add latency or link drops on some 2.5G ports. Changing it re-negotiates the link.'));
			keep('nic', 'pause', _('Flow control (pause frames)'),
				_('Pause frames let the other end hold traffic back, which can work against QoS. Changing it re-negotiates the link.'));
			keep('nic', 'gro', _('Receive offload (GRO)'),
				_('Merges received packets before they are processed. Usually best left on for throughput.'));
		}
		else {
			o = s.taboption('nic', form.DummyValue, '_ethtool', _('More features'));
			o.cfgvalue = function() {
				return _('Install ethtool on the Software tab to change EEE, flow control and GRO, and to list only the speeds the ports support.');
			};
		}

		/* connections */

		limit('ct', 'ct_udp', _('UDP timeout'),
			_('Seconds a UDP flow that has only been seen in one direction is remembered (net.netfilter.nf_conntrack_udp_timeout).'));

		limit('ct', 'ct_udp_stream', _('UDP stream timeout'),
			_('Seconds an idle UDP flow with traffic both ways, such as a game, call or VPN, is remembered (net.netfilter.nf_conntrack_udp_timeout_stream).'));

		limit('ct', 'ct_tcp', _('TCP established timeout'),
			_('Seconds an idle established TCP connection is remembered (net.netfilter.nf_conntrack_tcp_timeout_established).'));

		limit('ct', 'ct_max', _('Connection table size'),
			_('Most connections tracked at once; new ones are dropped when it is full (net.netfilter.nf_conntrack_max).'));

		/* expert */

		limit('expert', 'backlog', _('Backlog queue length'),
			_('Packets a CPU may queue before dropping (net.core.netdev_max_backlog).'));

		limit('expert', 'budget', _('Packets per poll round'),
			_('Packets handled in one network poll round (net.core.netdev_budget).'));

		limit('expert', 'budget_usecs', _('Poll round time limit'),
			_('Microseconds one network poll round may run (net.core.netdev_budget_usecs).'));

		return m.render();
	}
});
