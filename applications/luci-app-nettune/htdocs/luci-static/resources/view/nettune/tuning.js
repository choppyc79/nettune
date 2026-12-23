'use strict';
'require view';
'require form';
'require rpc';
'require uci';
'require poll';
'require dom';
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
		return Promise.all([ L.resolveDefault(callStatus(), {}), uci.load('nettune') ]);
	},

	// Save & Apply only re-applies while tuning is applied, so say when it is not
	notice(st) {
		return st.applied === false
			? update.applyNotice(_('nettune is not applied, so Save & Apply only saves your settings.'))
			: st.pending ? update.applyNotice(_('Some saved settings are not applied yet.')) : '';
	},

	render(data) {
		const st = data[0];
		const cpus = st.cpus || [],
		      ports = st.ports || [],
		      fast = cpus.filter(c => c.fast),
		      mixed = fast.length < cpus.length;
		let m, s, o;

		const cpuLabel = c => 'CPU %d%s%s'.format(c.id,
			c.mhz ? ' · %s GHz'.format((c.mhz / 1000).toFixed(1)) : '',
			mixed ? (c.fast ? ' · ' + _('fast') : ' · ' + _('efficiency')) : '');

		// an "all / fast / choose" selector plus the CPU tick list it opens, shown while option
		// dep[0] has one of the other values in dep; hidden ones keep what was chosen
		const pick = function(tab, name, title, descr, dep) {
			let o = s.taboption(tab, form.ListValue, name, title, descr);

			o.value('all', _('All CPUs (%s)').format(range(cpus)));
			o.value('fast', mixed ? _('Fast cores only (%s)').format(range(fast)) : _('Fast cores only (all cores are the same here)'));
			o.value('custom', _('Choose...'));
			o.default = 'all';
			o.retain = true;
			dep.slice(1).forEach(v => o.depends(dep[0], v));

			let l = s.taboption(tab, form.MultiValue, name + '_cpus', _('CPUs'));

			cpus.forEach(c => l.value(String(c.id), cpuLabel(c)));

			l.retain = true;
			dep.slice(1).forEach(v => l.depends({ [name]: 'custom', [dep[0]]: v }));

			return o;
		};

		const keep = function(tab, name, title, descr, auto) {
			let o = s.taboption(tab, form.ListValue, name, title, descr);

			if (auto)
				o.value('auto', _('Automatic (recommended)'));
			o.value('keep', _('Do not change'));
			o.value('on', _('On'));
			o.value('off', _('Off'));
			o.default = auto ? 'auto' : 'keep';

			return o;
		};

		// an optional kernel setting within a sane range; the placeholder is the value in effect now
		const limit = function(tab, name, title, descr, min, max) {
			let o = s.taboption(tab, form.Value, name, title,
				_('%s Allowed: %d to %d. Leave blank for the router\'s own value.').format(descr, min, max));

			o.datatype = 'range(%d,%d)'.format(min, max);
			o.optional = true;
			o.placeholder = (st.sysctl || {})[name];

			return o;
		};

		m = new form.Map('nettune', _('Tuning'),
			_('How nettune tunes this router. The defaults suit most routers.'));

		s = m.section(form.NamedSection, 'main', 'nettune');
		s.tab('steer', _('Packet steering'));
		s.tab('cpu', _('CPU & interrupts'));
		s.tab('nic', _('Ports'));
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

		o = s.taboption('steer', form.ListValue, 'steering', _('Packet steering'),
			_('Shares packet work between the CPUs. Automatic leaves receiving to the hardware on ports that already reach every CPU.'));
		o.value('auto', _('Automatic (recommended)'));
		o.value('on', _('On for every port'));
		o.value('off', _('Off'));
		o.default = 'auto';

		pick('steer', 'rps', _('Receive CPUs (RPS)'),
			_('CPUs that handle incoming packets.'), [ 'steering', 'auto', 'on' ]);

		pick('steer', 'xps', _('Send CPUs (XPS)'),
			_('CPUs that handle outgoing packets. Only used on ports with more than one TX queue.'), [ 'steering', 'auto', 'on' ]);

		/* CPU and interrupts */

		// without cpufreq there is nothing to choose, and start leaves the governor alone
		if (st.governors) {
			o = s.taboption('cpu', form.ListValue, 'governor', _('CPU governor'),
				_('How CPU speed is managed. Performance is steadiest for network traffic. Now: %s.').format(st.governor));
			st.governors.split(/\s+/).filter(g => g).forEach(g => o.value(g));
			o.value('keep', _('Do not change'));
			o.default = 'performance';
		}
		else {
			o = s.taboption('cpu', form.DummyValue, '_governor', _('CPU governor'));
			o.cfgvalue = () => _('No CPU frequency scaling on this device, so nothing to set.');
		}

		// the help text follows the choice
		const irqHelp = {
			auto: _('Picks what suits this router: irqbalance for ports with hardware RSS, or a fast core for each interrupt, or the router\'s own setup.'),
			pin: _('Port interrupts take turns over the CPUs below. Fast cores are the usual pick.'),
			map: _('Pick the CPU for each interrupt. Give each busy port its own fast core.'),
			irqbalance: _('irqbalance moves interrupts between CPUs as the load changes.'),
			off: _('Turns irqbalance off and leaves interrupts where they are.'),
			keep: _('nettune does not touch interrupts.')
		};
		const irqNow = uci.get('nettune', 'main', 'irq') || 'auto';

		o = s.taboption('cpu', form.ListValue, 'irq', _('Port interrupts'), irqHelp[irqNow]);
		o.value('auto', _('Automatic (recommended)'));
		o.value('pin', _('Share across chosen CPUs'));
		o.value('map', _('Choose a CPU for each port'));
		if (irqNow == 'irqbalance' || st.irqbalance != 'not installed')
			o.value('irqbalance', _('Balance automatically (irqbalance)'));
		// no longer offered, still shown where it is set
		if (irqNow == 'off')
			o.value('off', _('irqbalance off, no pinning'));
		o.value('keep', _('Leave as they are'));
		o.default = 'auto';
		o.onchange = (ev, sid, v) => {
			const d = document.querySelector('#cbi-nettune-main-irq .cbi-value-description');

			if (d)
				d.textContent = irqHelp[v];
		};

		o = pick('cpu', 'irq_pin', _('Interrupt CPUs'), null, [ 'irq', 'pin' ]);
		o.default = 'fast';

		// one CPU list per interrupt, all kept in irq_map as "port=cpu,cpu" by position
		const mapped = p => (L.toArray(uci.get('nettune', 'main', 'irq_map'))
			.find(e => e.split('=')[0] == p.name) || '').split('=').slice(1).join('').split(',');
		const irqs = ports.flatMap(p => (p.irqs || []).map(q => [ p, q ]));

		irqs.forEach(([ p, q ], n) => {
			o = s.taboption('cpu', form.ListValue, '_irq%d'.format(n), '%s (IRQ %d)'.format(p.name, q.irq));
			o.depends('irq', 'map');
			cpus.forEach(c => o.value(String(c.id), cpuLabel(c)));
			// not chosen yet: the CPU it is on now, saved as shown
			o.forcewrite = true;
			o.retain = true;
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
		});

		if (!irqs.length) {
			o = s.taboption('cpu', form.DummyValue, '_irqs', _('Interrupts'));
			o.depends('irq', 'map');
			o.cfgvalue = () => _('None found. Some drivers only show them once the port has been up.');
		}

		/* port features */

		o = s.taboption('nic', form.MultiValue, 'nic_ports', _('Ports'),
			_('Ports the settings below apply to. None selected: all ports.'));
		ports.forEach(p => o.value(p.name, portLabel(p)));

		// speeds any port supports; without ethtool they cannot be read, so the usual ones
		const speeds = [ ...new Set(ports.flatMap(p => (p.speeds || '').split(' ').filter(v => v > 0).map(Number))) ]
			.sort((a, b) => a - b);

		o = s.taboption('nic', form.ListValue, 'link_speed', _('Link speed'),
			_('Automatic uses the fastest speed both ends support, port by port. A fixed speed can steady an unstable link, e.g. a 2.5G port held at 1 Gb/s, but the link stays down if the other end does not support it. Ports that cannot do the speed are skipped.'));
		o.value('keep', _('Automatic (recommended)'));
		(speeds.length ? speeds : [ 10, 100, 1000, 2500, 5000, 10000 ]).forEach(v => o.value(String(v), mbps(v)));
		o.default = 'keep';

		if (st.ethtool) {
			keep('nic', 'eee', _('Energy Efficient Ethernet'),
				_('Saves a little power, but can cause link drops on 2.5G ports. Automatic turns it off on those and leaves the others alone. The link drops for a moment when this changes.'), true);
			keep('nic', 'pause', _('Flow control (pause frames)'),
				_('Lets the other end pause traffic, which can work against QoS. Automatic turns it off when it finds a traffic shaper running (SQM, qosify, QoS-Ex and others). The link drops for a moment when this changes.'), true);
		}
		else {
			o = s.taboption('nic', form.DummyValue, '_ethtool', _('More features'));
			o.cfgvalue = () => _('Install ethtool for EEE, flow control, GRO and real port speeds.');
		}

		/* connections */

		limit('ct', 'ct_udp', _('UDP timeout'),
			_('Seconds to remember a UDP connection with no reply yet.'), 10, 3600);

		limit('ct', 'ct_udp_stream', _('UDP stream timeout'),
			_('Seconds to remember an idle game, call or VPN.'), 30, 3600);

		limit('ct', 'ct_tcp', _('TCP timeout'),
			_('Seconds to remember an idle TCP connection.'), 300, 432000);

		limit('ct', 'ct_max', _('Connection table size'),
			_('Most connections tracked at once; new ones are dropped when it is full.'), 1024, 2097152);

		/* expert */

		o = s.taboption('expert', form.ListValue, 'rfs_flows', _('Receive flow steering (RFS)'),
			_('Keeps a connection on the CPU running its program. Only helps traffic that ends on the router (VPN, proxy, file sharing).'));
		o.value('0', _('Off'));
		o.value('128', _('Light (default)'));
		o.value('1024', _('Medium'));
		o.value('8192', _('Busy'));
		o.default = '128';
		o.retain = true;
		o.depends('steering', 'auto');
		o.depends('steering', 'on');
		// keep a value that is not in the list
		o.load = function(sid) {
			const v = this.super('load', [ sid ]);
			if (v != null && !this.keylist.includes(v))
				this.value(v, _('%s flows per queue').format(v));
			return v;
		};

		o = s.taboption('expert', form.ListValue, 'packet_steering', _('OpenWrt\'s own packet steering'),
			_('It overwrites nettune\'s steering on network changes, so leave it off while nettune steers.'));
		o.value('off', _('Turn off (recommended)'));
		o.value('keep', _('Do not change'));
		o.default = 'off';

		if (st.ethtool)
			keep('expert', 'gro', _('Receive offload (GRO)'),
				_('Joins received packets to save CPU. Best left on. Applies to the ports selected on the Ports tab.'));

		limit('expert', 'backlog', _('Backlog queue length'),
			_('Packets a CPU may queue before dropping.'), 100, 100000);

		limit('expert', 'budget', _('Packets per poll round'),
			_('Packets per network poll round.'), 50, 10000);

		limit('expert', 'budget_usecs', _('Poll round time limit'),
			_('Microseconds per network poll round.'), 500, 100000);

		const note = E('div', {}, [ this.notice(st) ]);

		return m.render().then(node => {
			// the speeds above are from page load; keep them live, as Apply re-negotiates the links.
			// Only the label: a multi-select item also holds the checkbox ui.Dropdown put in it
			poll.add(() => L.resolveDefault(callStatus(), {}).then(st => {
				dom.content(note, this.notice(st));

				const field = m.findElement('data-field', 'cbid.nettune.main.nic_ports');

				(st.ports || []).forEach(p => field && field.querySelectorAll('li[data-value="%s"]'.format(p.name))
					.forEach(li => (li.querySelector('label') || li).textContent = portLabel(p)));
			}), 15);

			return E([], [
				update.banner(),
				note,
				// without the status the CPU, port and ethtool details below are missing, not absent
				st.cpus ? '' : E('div', { 'class': 'alert-message warning' },
					_('Could not read the status from luci.nettune, so CPUs, ports and port features may be missing below. Saved settings still apply.')),
				node
			]);
		});
	}
});
