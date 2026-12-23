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

// "eth1 (r8169, now 1 Gb/s)"
function portLabel(p) {
	return p.speed > 0
		? _('%s (%s, now %s)').format(p.name, p.driver, update.mbps(p.speed))
		: '%s (%s)'.format(p.name, p.driver);
}

const callStatus = rpc.declare({ object: 'luci.nettune', method: 'status' });

return view.extend({
	load() {
		return Promise.all([ L.resolveDefault(callStatus(), {}), uci.load('nettune'), update.health() ]);
	},

	// Save & Apply only re-applies while tuning is applied, so say when it is not
	notice(st) {
		return st.applied === false
			? update.applyNotice(_('nettune is not applied: Save & Apply only saves.'))
			: st.pending ? update.applyNotice(_('Some saved settings are not applied yet.')) : '';
	},

	render(data) {
		const st = data[0];
		const cpus = st.cpus || [],
		      ports = st.ports || [],
		      fast = cpus.filter(c => c.fast),
		      mixed = fast.length < cpus.length;
		let m, s, o;

		const cpuLabel = c => {
			const type = mixed ? (c.fast ? _('fast') : _('efficiency')) : '';
			const ghz = (c.mhz / 1000).toFixed(1);

			if (c.mhz)
				return type ? _('CPU %d · %s GHz · %s').format(c.id, ghz, type) : _('CPU %d · %s GHz').format(c.id, ghz);

			return type ? _('CPU %d · %s').format(c.id, type) : _('CPU %d').format(c.id);
		};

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

		// Default leaves the firmware's own state; Automatic (auto) is only for what nettune works out
		const keep = function(tab, name, title, descr, auto) {
			let o = s.taboption(tab, form.ListValue, name, title, descr);

			if (auto)
				o.value('auto', _('Automatic (recommended)'));
			o.value('keep', _('Default'));
			o.value('on', _('On'));
			o.value('off', _('Off'));
			o.default = auto ? 'auto' : 'keep';

			return o;
		};

		// an optional kernel setting within a sane range; the placeholder is the value in effect now
		const limit = function(tab, name, title, descr, min, max) {
			let o = s.taboption(tab, form.Value, name, title,
				_('%s %d to %d; blank: router default.').format(descr, min, max));

			o.datatype = 'range(%d,%d)'.format(min, max);
			o.optional = true;
			o.placeholder = (st.sysctl || {})[name];

			return o;
		};

		m = new form.Map('nettune', _('Tuning'),
			_('The defaults suit most routers. "Default" keeps the firmware\'s own setting.'));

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
				? ports.map(p => p.rss
					? _('%s (%s, %d RX / %d TX, hardware RSS)').format(p.name, p.driver, p.rxq, p.txq)
					: _('%s (%s, %d RX / %d TX)').format(p.name, p.driver, p.rxq, p.txq)).join(' · ')
				: _('none');
		};

		o = s.taboption('steer', form.ListValue, 'steering', _('Packet steering'),
			_('Shares packet work between the CPUs.'));
		o.value('auto', _('Automatic (recommended)'));
		o.value('on', _('On for every port'));
		o.value('off', _('Off'));
		o.default = 'auto';

		pick('steer', 'rps', _('Receive CPUs (RPS)'),
			_('CPUs for incoming packets.'), [ 'steering', 'auto', 'on' ]);

		pick('steer', 'xps', _('Send CPUs (XPS)'),
			_('CPUs for outgoing packets, on ports with several TX queues.'), [ 'steering', 'auto', 'on' ]);

		/* CPU and interrupts */

		// without cpufreq there is nothing to choose, and start leaves the governor alone
		if (st.governors) {
			o = s.taboption('cpu', form.ListValue, 'governor', _('CPU governor'),
				_('Performance is steadiest for network traffic.'));
			st.governors.split(/\s+/).filter(g => g).forEach(g => o.value(g));
			o.value('keep', _('Default'));
			o.default = 'performance';
		}
		else {
			o = s.taboption('cpu', form.DummyValue, '_governor', _('CPU governor'));
			o.cfgvalue = () => _('Not available on this device.');
		}

		// the help text follows the choice
		const irqHelp = {
			auto: _('Picks what suits this router.'),
			pin: _('Spreads port interrupts over the CPUs below.'),
			map: _('Give each busy port its own CPU.'),
			irqbalance: _('Moves interrupts between CPUs as the load changes.'),
			off: _('Leaves interrupts where they are.'),
			keep: _('Leaves them to the firmware.')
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
		o.value('keep', _('Default'));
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
			o = s.taboption('cpu', form.ListValue, '_irq%d'.format(n), _('%s (IRQ %d)').format(p.name, q.irq));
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
			o.cfgvalue = () => _('None found. Some only show once the port has been up.');
		}

		/* port features */

		o = s.taboption('nic', form.MultiValue, 'nic_ports', _('Ports'),
			_('None selected: all ports.'));
		ports.forEach(p => o.value(p.name, portLabel(p)));

		// speeds any port supports; without ethtool they cannot be read, so the usual ones
		const speeds = [ ...new Set(ports.flatMap(p => (p.speeds || '').split(' ').filter(v => v > 0).map(Number))) ]
			.sort((a, b) => a - b);

		o = s.taboption('nic', form.ListValue, 'link_speed', _('Link speed'),
			_('Fix a speed only to steady an unstable link; the other end must support it.'));
		o.value('keep', _('Automatic (recommended)'));
		(speeds.length ? speeds : [ 10, 100, 1000, 2500, 5000, 10000 ]).forEach(v => o.value(String(v), update.mbps(v)));
		o.default = 'keep';

		if (st.ethtool) {
			keep('nic', 'eee', _('Energy Efficient Ethernet'),
				_('Saves a little power. Turn off if a link keeps dropping.'));
			keep('nic', 'pause', _('Flow control (pause frames)'),
				_('Lets each end pause the other. Automatic turns it off while traffic shaping (e.g. SQM) runs.'), true);
		}
		else {
			o = s.taboption('nic', form.DummyValue, '_ethtool', _('More features'));
			o.cfgvalue = () => _('Install ethtool for EEE, flow control and GRO.');
		}

		/* connections */

		limit('ct', 'ct_udp', _('UDP timeout'),
			_('Seconds, before a reply.'), 10, 3600);

		limit('ct', 'ct_udp_stream', _('UDP stream timeout'),
			_('Seconds idle, e.g. a game, call or VPN.'), 30, 3600);

		limit('ct', 'ct_tcp', _('TCP timeout'),
			_('Seconds idle.'), 300, 432000);

		limit('ct', 'ct_max', _('Connection table size'),
			_('New connections are dropped when it is full.'), 1024, 2097152);

		/* expert */

		o = s.taboption('expert', form.ListValue, 'rfs_flows', _('Receive flow steering (RFS)'),
			_('Only helps traffic that ends on the router, e.g. VPN or file sharing.'));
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
			_('Overwrites nettune\'s steering, so best off.'));
		o.value('off', _('Turn off (recommended)'));
		o.value('keep', _('Default'));
		o.default = 'off';

		if (st.ethtool)
			keep('expert', 'gro', _('Receive offload (GRO)'),
				_('Saves CPU. For the ports selected on the Ports tab.'));

		limit('expert', 'backlog', _('Backlog queue length'),
			_('Packets queued per CPU before dropping.'), 100, 100000);

		limit('expert', 'budget', _('Packets per poll round'),
			_('Packets.'), 50, 10000);

		limit('expert', 'budget_usecs', _('Poll round time limit'),
			_('Microseconds.'), 20000, 100000);  // the kernel's minimum: two ticks, at OpenWrt's 100 Hz

		const note = E('div', {}, [ this.notice(st) ]);

		// what is in use now, beside each setting; found afresh each time, as Save draws the form again
		const now = (name, body) => {
			const f = m.findElement('data-field', 'cbid.nettune.main.' + name);
			const w = f && f.querySelector('.cbi-value-field > div');

			if (!w)
				return;
			if (!w.lastElementChild.classList.contains('nettune-now'))
				w.append(E('span', { 'class': 'nettune-now', 'style': 'margin-left:1em' }));
			dom.content(w.lastElementChild, body);
		};
		const text = t => t ? [ E('span', { 'style': 'opacity:.7' }, [ t ]) ] : [];

		const inUse = (st, h) => {
			const up = (h.ports || []).filter(p => p.up);
			// one value when all ports share it, else each port's; amber where it is not what nettune set
			const feature = k => {
				const l = up.filter(p => p[k] && update.feature(k, p[k].now)), v = p => update.feature(k, p[k].now);

				if (!l.length)
					return [];
				if (l.every(p => p[k].now == l[0][k].now && !update.differs(k, p[k])))
					return text(_('Now: %s').format(v(l[0])));

				return text(_('Now:')).concat(l.map(p => E('span', update.differs(k, p[k])
					? { 'class': 'label warning', 'style': 'margin-left:.5em' } : { 'style': 'margin-left:.5em;opacity:.7' }, [ p.name + ' ' + v(p) ])));
			};
			const steered = (st.ports || []).filter(p => p.rss || parseInt(p.rps, 16))
				.map(p => parseInt(p.rps, 16) ? p.name : _('%s (in hardware)').format(p.name));
			const irqs = (st.ports || []).filter(p => p.irq).map(p => _('%s on CPU %s').format(p.name, p.irq.split(' ').join(', ')));

			if (st.cpus) {
				now('steering', text(steered.length ? _('Now: receiving shared on %s').format(steered.join(', ')) : _('Now: receiving not shared')));
				now('irq', text(irqs.length ? _('Now: %s').format(irqs.join('; ')) : ''));
				now('governor', text(st.governor ? _('Now: %s').format(st.governor) : ''));
			}
			if (h.ports)
				[ [ 'link_speed', 'speed' ], [ 'eee', 'eee' ], [ 'pause', 'pause' ], [ 'gro', 'gro' ] ].forEach(x => now(x[0], feature(x[1])));
			if (h.conns_max > 0)
				now('ct_max', text(_('In use: %d (%d%%)').format(h.conns, Math.round(h.conns / h.conns_max * 100))));
			if (h.cpus)
				now('backlog', text(_('Dropped since boot: %d').format(h.cpus.reduce((n, c) => n + Number(c.dropped), 0))));
		};

		return m.render().then(node => {
			inUse(st, data[2]);
			// keep it live, as Apply re-negotiates the links. For the port list only the label: a
			// multi-select item also holds the checkbox ui.Dropdown put in it
			poll.add(() => Promise.all([ L.resolveDefault(callStatus(), {}), update.health() ]).then(([ st, h ]) => {
				dom.content(note, this.notice(st));
				inUse(st, h);

				const field = m.findElement('data-field', 'cbid.nettune.main.nic_ports');

				(st.ports || []).forEach(p => field && field.querySelectorAll('li[data-value="%s"]'.format(p.name))
					.forEach(li => (li.querySelector('label') || li).textContent = portLabel(p)));
			}), 10);

			return E([], [
				update.banner(),
				note,
				// without the status the CPU, port and ethtool details below are missing, not absent
				st.cpus ? '' : E('div', { 'class': 'alert-message warning' },
					_('Could not read the router status, so some options below may be missing.')),
				node
			]);
		});
	}
});
