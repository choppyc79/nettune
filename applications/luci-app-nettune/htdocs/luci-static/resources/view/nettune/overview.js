'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require poll';
'require uci';
'require nettune.update as update';

const callStatus = rpc.declare({ object: 'luci.nettune', method: 'status' });
const callReport = rpc.declare({ object: 'luci.nettune', method: 'report', expect: { text: '' } });
const ro = !L.hasViewPermission() || null;

const STEER = { auto: _('Automatic'), on: _('On'), off: _('Off') };
const FLOW = {
	off: [ _('Off'), '' ],
	software: [ _('Software'), _('offloaded flows still use this steering.') ],
	hardware: [ _('Hardware'), _('offloaded flows bypass the CPU; steering only affects the rest.') ]
};
const IRQ = {
	auto: _('Automatic'),
	pin: _('Share across chosen CPUs'),
	map: _('Choose a CPU for each port'),
	irqbalance: _('Balance automatically (irqbalance)'),
	off: _('irqbalance off, no pinning')
};
const RFS = { '0': _('Off'), '128': _('Light'), '1024': _('Medium'), '8192': _('Busy') };
const SYS_ITEM = {
	board: _('Board'),
	firmware: _('Firmware'),
	kernel: _('Kernel'),
	uptime: _('Uptime'),
	load: _('Load average')
};
const SERVICE = {
	packet_steering: _('Packet steering'),
	flow_offloading: _('Flow offloading')
};
const STATE_KEY = {
	applied: _('applied'),
	boot: _('boot'),
	version: _('version'),
	uci: _('UCI'),
	sw: _('software'),
	hw: _('hardware')
};
const STATE = {
	running: _('running'),
	stopped: _('stopped'),
	'not installed': _('not installed')
};
const IRQBALANCE = {
	running: _('Running'),
	stopped: _('Stopped'),
	'not installed': _('Not installed')
};
// nettune-status text -> { Title: [ lines ] } by its "== Title ==" headers
function sections(text) {
	const out = {};
	let cur;

	text.split('\n').forEach(function(l) {
		const m = l.match(/^== (.+) ==$/);

		if (m)
			cur = out[m[1]] = [];
		else if (cur && l.trim())
			cur.push(l);
	});

	return out;
}

// "key  rest" -> [ key, rest ]; "irq 63 ..." keeps "irq 63" as the key
function split(l) {
	const m = l.trim().match(/^(irq \S+|\S+)\s+(.*)$/);

	return m ? [ m[1], m[2] ] : [ l.trim(), '' ];
}

// "k=v" -> v; "-" for missing
function val(v, k) {
	const m = (v || '').match(new RegExp('(?:^|\\s)' + k + '=(\\S*)'));

	return m ? m[1] : '-';
}

// strings always go in as text: a lone string child of E() is set as innerHTML
// theme-neutral card: no ifacebox, its fixed light head stays white on dark themes
function tile(title, body) {
	return E('div', { 'style': 'padding:.6em .8em;border:1px solid rgba(128,128,128,.35);border-radius:4px' }, [
		E('div', { 'style': 'font-size:.8em;opacity:.7;margin-bottom:.3em' }, title),
		E('div', { 'style': 'font-weight:bold' }, [ body ])
	]);
}

function badge(ok, text) {
	return E('span', { 'class': 'label ' + (ok ? 'success' : 'warning'), 'style': 'margin-right:.3em;line-height:normal' }, [ text ]);
}

// "applied=yes boot=no running" -> green/amber badges for yes/no, plain text for the rest
function states(v) {
	if (v.indexOf('=') < 0)
		return [ E('span', { 'style': 'margin-right:.8em;white-space:nowrap' }, STATE[v] || v) ];

	return v.split(/\s+/).map(function(t) {
		const i = t.indexOf('='), k = t.slice(0, i), x = t.slice(i + 1);

		if (i > 0 && (x == 'yes' || x == 'no'))
			return badge(x == 'yes', STATE_KEY[k] || k);

		return E('span', { 'style': 'margin-right:.8em;white-space:nowrap' },
			i > 0 ? [ E('span', { 'style': 'opacity:.6' }, (STATE_KEY[k] || k) + ' '), x ] : STATE[t] || t);
	});
}

// w: width of all columns but the last, to line tables up
function table(head, rows, w) {
	return E('table', { 'class': 'table', 'style': 'margin-bottom:1em' }, [
		E('tr', { 'class': 'tr table-titles' }, head.map((t, i) => E('th', { 'class': 'th left', 'style': w && i < head.length - 1 ? 'width:' + w : null }, t)))
	].concat(rows.map(r => E('tr', { 'class': 'tr' },
		r.map((c, i) => E('td', { 'class': 'td left', 'data-title': head[i] }, Array.isArray(c) ? c : [ c ]))))));
}

const mono = t => E('code', { 'style': 'background:none;padding:0' }, [ t ]);

function pane(id, title, body) {
	return E('div', { 'data-tab': id, 'data-tab-title': title }, body);
}

// "0-3,6" -> [ 0, 1, 2, 3, 6 ]
function listCpus(l) {
	const out = [];

	(l || '').split(',').forEach(function(r) {
		const m = r.match(/^(\d+)(?:-(\d+))?$/);

		if (m)
			for (let c = +m[1]; c <= +(m[2] || m[1]); c++)
				out.push(c);
	});

	return out;
}

// CPUs an IRQ is handled on: effective affinity, else the one it was set to
const irqCpus = q => { const e = listCpus(q.eff); return e.length ? e : listCpus(q.aff); };

const LINE = '1px solid rgba(128,128,128,.35)';
// position:static: the theme makes table headers sticky, which slides them over the first row
const CELL = 'padding:.4em .6em;border-bottom:' + LINE + ';position:static;vertical-align:middle';
const MID = CELL + ';border-left:' + LINE + ';text-align:center';

// plain table, not LuCI's .table: that one turns narrow tables into stacked cards
function grid(head, rows) {
	return E('div', { 'style': 'overflow-x:auto' }, E('table', { 'style': 'width:100%;border-collapse:collapse;border:' + LINE }, [
		E('thead', {}, E('tr', {}, head)),
		E('tbody', {}, rows)
	]));
}
const COL = [ '#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#76b7b2', '#edc948', '#b07aa1', '#ff9da7' ];

// IRQ number with its CPU in a box coloured by that CPU; * = set to more CPUs than it runs on
function chip(q) {
	const e = irqCpus(q), c = COL[(e[0] || 0) % COL.length];

	return E('span', {
		'title': _('IRQ %s: set to CPU %s, handled on CPU %s').format(q.n, q.aff, q.eff),
		'style': 'display:inline-flex;align-items:center;gap:.35em;padding:.1em .45em .1em .15em;border:1px solid ' + c + ';border-radius:3px;font-family:monospace'
	}, [
		E('span', { 'style': 'background:' + c + ';color:#111;font-weight:bold;border-radius:2px;padding:0 .3em' }, [ update.fmtCpus(e) ]),
		q.n + (update.fmtCpus(listCpus(q.aff)) != update.fmtCpus(e) ? '*' : '')
	]);
}

function portHead(p) {
	return E('h4', { 'style': 'display:flex;align-items:center;gap:.4em;flex-wrap:wrap' }, [
		p.name, ' ',
		badge(p.up, p.up ? _('up') : _('down')),
		E('span', { 'style': 'font-weight:normal;font-size:.85em;opacity:.7' },
			[ [ p.driver, p.speed > 0 ? p.speed + ' Mb/s' : '', _('%s RX / %s TX queues').format(val(p.q, 'rx'), val(p.q, 'tx')),
				val(p.q, 'rss') == 'yes' ? 'RSS' : '' ].filter(x => x).join(' · ') ])
	]);
}

// one port: queues (rx-N and tx-N on one row) and its IRQs as chips
function portDetail(p) {
	const n = Math.max(p.rx.length, p.tx.length), rows = [];

	for (let i = 0; i < n; i++)
		rows.push(E('tr', {}, [ mono(String(i)), p.rx[i] ? mono(update.fmtCpus(p.rx[i].cpus)) : '', p.rx[i] ? p.rx[i].flow : '', p.tx[i] ? mono(update.fmtCpus(p.tx[i].cpus)) : '' ]
			.map(c => E('td', { 'style': CELL }, [ c ]))));

	return E('div', {}, [
		portHead(p),
		E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:1.5em;align-items:flex-start' }, [
			E('div', { 'style': 'flex:1 1 22em;min-width:0' }, grid([ _('Queue'), _('RPS CPUs'), _('Flows'), _('XPS CPUs') ].map(t => E('th', { 'style': CELL + ';text-align:left' }, t)), rows)),
			E('div', { 'style': 'flex:1 1 26em;min-width:0' }, [
				E('div', { 'style': 'font-size:.8em;opacity:.7;margin-bottom:.4em' }, _('IRQs (%d)').format(p.irq.length)),
				E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.35em' }, p.irq.length ? p.irq.map(chip) : [ E('em', _('None found')) ])
			])
		])
	]);
}

// ports x CPUs: IRQs handled on each CPU (shaded by count), R/X when in an RPS/XPS mask; then the live
// port settings; click a port for its detail
function portsPane(ports, cpus, settings) {
	const detail = E('div', { 'style': 'margin-top:1em' });
	const rows = ports.map(function(p, i) {
		const rps = [].concat.apply([], p.rx.map(q => q.cpus)), xps = [].concat.apply([], p.tx.map(q => q.cpus));
		const irq = [].concat.apply([], p.irq.map(irqCpus));

		return E('tr', {}, [
			E('th', { 'scope': 'row', 'style': CELL + ';text-align:left;font-weight:normal;white-space:nowrap' }, [
				E('a', { 'href': '#', 'style': 'font-weight:bold', 'click': ev => { ev.preventDefault(); select(i); } }, [ p.name ]), ' ',
				badge(p.up, p.up ? _('up') : _('down')),
				E('div', { 'style': 'font-size:.8em;opacity:.7' }, [ [ p.driver, p.speed > 0 ? p.speed + ' Mb/s' : '' ].filter(x => x).join(' · ') ])
			])
		].concat(cpus.map(function(c) {
			const n = irq.filter(x => x == c).length;

			return E('td', { 'style': MID + (n ? ';background:rgba(66,139,202,' + Math.min(.15 + n * .12, .6) + ')' : '') }, [
				E('div', { 'style': 'font-weight:bold' + (n ? '' : ';opacity:.4') }, [ n ? String(n) : '·' ]),
				E('div', { 'style': 'font-size:.75em;font-family:monospace;opacity:.8' }, [ (rps.indexOf(c) > -1 ? 'R' : '') + (xps.indexOf(c) > -1 ? ' X' : '') ])
			]);
		}), E('td', { 'style': MID }, [ String(p.irq.length) ])));
	});

	function select(i) {
		rows.forEach((r, j) => r.style.background = j == i ? 'rgba(128,128,128,.15)' : '');
		dom.content(detail, portDetail(ports[i]));
	}

	if (!ports.length)
		return E('em', _('No ports found.'));

	select(0);

	return E('div', {}, [
		grid([ E('th', { 'style': CELL + ';text-align:left' }, _('Port')) ]
			.concat(cpus.map(c => E('th', { 'style': MID }, _('CPU %s').format(c))),
				E('th', { 'style': MID }, _('IRQs'))), rows),
		E('div', { 'style': 'font-size:.8em;opacity:.7;margin-top:.4em;display:flex;flex-wrap:wrap;gap:1.2em' }, [
			E('span', _('Number: IRQs handled on that CPU (darker = more)')),
			E('span', _('R: in an RPS mask')),
			E('span', _('X: in an XPS mask')),
			E('span', _('*: IRQ set to more CPUs than it runs on'))
		]),
		settings,
		detail
	]);
}

// load bar with its number beside it
function bar(pc, text) {
	return E('div', { 'style': 'display:flex;align-items:center;gap:.8em' }, [
		E('div', { 'class': 'cbi-progressbar', 'style': 'margin:0;min-width:5em;flex:1' }, E('div', { 'style': 'width:%d%%'.format(pc) })),
		E('span', { 'style': 'min-width:3em;white-space:nowrap' }, [ text ])
	]);
}

// a port's own state; green when it is what nettune set, amber when it is not
function match(k, x) {
	const now = x && update.feature(k, x.now);

	if (!now)
		return '-';

	return update.differs(k, x) ? badge(false, _('%s, set to %s').format(now, update.feature(k, x.want))) : x.want ? badge(true, now) : now;
}

// each port setting that is not as nettune set it, in words
function mismatches(ports) {
	const text = {
		speed: _('%s: link speed is %s, but set to %s.'),
		eee: _('%s: EEE is %s, but set to %s.'),
		pause: _('%s: flow control is %s, but set to %s.'),
		gro: _('%s: GRO is %s, but set to %s.')
	};

	return [].concat.apply([], ports.filter(p => p.up).map(p => Object.keys(text).filter(k => update.differs(k, p[k])).map(k =>
		text[k].format(p.name, update.feature(k, p[k].now), update.feature(k, p[k].want)) + ' ' +
			_('The driver or the other end may not support it.'))));
}

// each port's link and settings, in the same grid as the queues
function portSettings(ports) {
	return [
		grid([ E('th', { 'style': CELL + ';text-align:left' }, _('Port settings')) ]
			.concat([ _('Link'), _('Link drops'), _('EEE'), _('Flow control'), _('GRO') ].map(t => E('th', { 'style': MID }, t))),
		ports.map(p => E('tr', {}, [ E('th', { 'scope': 'row', 'style': CELL + ';text-align:left' }, [ p.name ]) ]
			.concat([ p.up ? match('speed', p.speed) : _('down'), p.drops || '-' ]
				.concat([ 'eee', 'pause', 'gro' ].map(k => p.up ? match(k, p[k]) : '-'))
				.map(c => E('td', { 'style': MID }, [ c ])))))),
		E('div', { 'style': 'font-size:.8em;opacity:.7;margin-top:.4em' }, _('Green: as nettune set it. Amber: not as set.'))
	];
}

// every setting as on the Tuning tab: what it is set to, and what is in use now
function settings(st, h) {
	const use = update.inUse(st, h), cpus = st.cpus || [], fast = cpus.filter(c => c.fast);
	const get = (k, d) => uci.get('nettune', 'main', k) || d, ids = l => update.fmtCpus(l.map(c => c.id));
	const grey = t => E('span', { 'style': 'opacity:.7' }, [ t ]), steer = get('steering', 'auto'), sel = L.toArray(get('nic_ports'));
	// auto only where it is the default: an eee=auto from older builds acts as Default
	const keep = (k, d) => ({ auto: d && _('Automatic'), on: _('On'), off: _('Off') })[get(k, d)] || grey(_('Default'));
	const pick = k => ({ all: _('All CPUs (%s)').format(ids(cpus)), fast: _('Fast cores only (%s)').format(ids(fast)) })[get(k, 'all')] ||
		_('CPU %s').format(update.fmtCpus(L.toArray(get(k + '_cpus')).flatMap(v => v.split(' ')).map(Number).sort((a, b) => a - b)));
	const now = v => Array.isArray(v)
		? v.length ? v.map(x => x.ok || x.bad ? badge(x.ok, x.text) : E('span', { 'style': 'margin-right:.8em' }, [ x.text ])) : '-' : v || '-';
	const limit = (k, title, unit) => [ title, get(k) ? get(k) + unit : grey(_('Router default')), use[k] ? use[k] + unit : '-' ];
	const sec = ' ' + _('seconds'), usec = ' ' + _('microseconds');
	const group = (title, rows) => table([ title, _('Set to'), _('In use now') ], rows.filter(r => r), '33%');
	const gov = get('governor', 'performance'), speed = get('link_speed', 'keep'), rfs = get('rfs_flows', '128');

	return [
		E('div', { 'class': 'cbi-section-descr' }, _('What is chosen under Tuning, and what the router is using.')),
		group(_('Packet steering'), [
			[ _('Packet steering'), STEER[steer] || steer, use.steering ? _('Shared on %s').format(use.steering) : _('Not shared') ],
			steer != 'off' && [ _('Receive CPUs (RPS)'), pick('rps'), now(use.rps) ],
			steer != 'off' && [ _('Send CPUs (XPS)'), pick('xps'), now(use.xps) ]
		]),
		group(_('CPU & interrupts'), [
			[ _('CPU governor'), gov == 'keep' ? grey(_('Default')) : gov, use.governor || _('Not available on this device.') ],
			[ _('Port interrupts'), IRQ[get('irq', 'auto')] || grey(_('Default')), now(use.irq) ]
		]),
		group(_('Ports'), [
			[ _('Ports'), sel.length ? sel.join(', ') : _('All'), (st.ports || []).map(p => p.name).filter(n => !sel.length || sel.includes(n)).join(', ') || '-' ],
			[ _('Link speed'), speed == 'keep' ? _('Automatic') : update.mbps(speed), now(use.link_speed) ],
			st.ethtool && [ _('Energy Efficient Ethernet'), keep('eee'), now(use.eee) ],
			st.ethtool && [ _('Flow control (pause frames)'), keep('pause', 'auto'), now(use.pause) ],
			st.ethtool && [ _('Receive offload (GRO)'), keep('gro'), now(use.gro) ]
		]),
		group(_('Connections'), [
			limit('ct_udp', _('UDP timeout'), sec),
			limit('ct_udp_stream', _('UDP stream timeout'), sec),
			limit('ct_tcp', _('TCP timeout'), sec),
			limit('ct_max', _('Connection table size'), '')
		]),
		group(_('Expert'), [
			steer != 'off' && [ _('Receive flow steering (RFS)'), RFS[rfs] || _('%s flows per queue').format(rfs), now(use.rfs_flows) ],
			[ _('OpenWrt\'s own packet steering'), get('packet_steering', 'off') == 'keep' ? grey(_('Default')) : _('Off'), now(use.packet_steering) ],
			limit('backlog', _('Backlog queue length'), ''),
			limit('budget', _('Packets per poll round'), ''),
			limit('budget_usecs', _('Poll round time limit'), usec)
		])
	];
}

// the live values: fills the nodes in at from one health answer and the latest status; the CPU
// columns are the change since the last answer
function live(first, at) {
	let last = first, dropped = false;

	return function(h, st) {
		const was = {}, info = {}, notes = mismatches(h.ports || []);
		const full = h.conns_max > 0 ? Math.round(h.conns / h.conns_max * 100) : 0;
		const mhz = v => v > 0 ? v + ' MHz' : '-';

		(last.cpus || []).forEach(c => was[c.id] = c);
		(st.cpus || []).forEach(c => info[c.id] = c);

		const cpus = h.cpus.map(function(c) {
			const o = was[c.id] || c, d = k => c[k] - o[k], t = d('total');
			const pc = v => t > 0 ? Math.round(v / t * 100) : 0, txt = v => t > 0 ? pc(v) + '%' : '…';

			dropped = dropped || d('dropped') > 0;

			// /proc/stat counts in hundredths of a second
			return { id: c.id, mhz: c.mhz, load: pc(t - d('idle')), text: txt(t - d('idle')), soft: txt(d('soft')),
				pps: t > 0 ? String(Math.round(d('packets') / t * 100)) : '…', dropped: c.dropped };
		});

		if (dropped)
			notes.push(_('Packets are being dropped. Raise the backlog queue length under Tuning > Expert.'));
		if (full >= 90)
			notes.push(_('The connection table is nearly full. Raise its size under Tuning > Connections.'));

		last = h;
		dom.content(at.notes, notes.map(t => E('div', { 'class': 'alert-message warning' }, [ t ])));
		dom.content(at.ports, portSettings(h.ports || []));
		dom.content(at.set, settings(st, h));
		dom.content(at.cpu, table([ _('CPU'), _('Type'), _('Governor'), _('Current'), _('Max'), _('Load'), _('Network load'), _('Packets/s'), _('Dropped') ], cpus.map(function(c) {
			const i = info[c.id] || {};

			return [ _('CPU %s').format(c.id), i.fast == null ? '-' : i.fast ? _('Fast') : _('Efficiency'), i.governor || '-', mhz(c.mhz), mhz(i.mhz), bar(c.load, c.text), c.soft, c.pps, c.dropped ];
		})));
		dom.content(at.conns, [ h.conns || '-' ]);
		dom.content(at.limit, [ h.conns_max || '-' ]);
		dom.content(at.used, [ h.conns_max > 0 ? full + '%' : '-' ]);
		dom.content(at.uptime, [ '%t'.format(h.uptime) ]);
		dom.content(at.load, [ h.load ]);
	};
}

// the live warnings, then one LuCI tab per area of nettune-status. latest() gives the current status
function tabs(text, health, latest) {
	const s = sections(text);
	const at = { notes: E('div'), cpu: E('div', { 'style': 'overflow-x:auto' }), ports: E('div', { 'style': 'margin-top:1em' }), set: E('div') };
	const draw = live(health, at);

	[ 'uptime', 'load', 'conns', 'limit', 'used' ].forEach(k => at[k] = E('span', [ '-' ]));

	const cpu = (s.CPU || []).map(function(l) {
		const m = l.trim().match(/^cpu(\S+)\s+(\S+)\s+(\S+)\s+(\S+) MHz \(max (\S+)\)/);
		const mhz = v => /^\d+$/.test(v) ? v + ' MHz' : '-';

		return m ? [ _('CPU %s').format(m[1]), m[2] == 'fast' ? _('Fast') : _('Efficiency'), m[3], mhz(m[4]), mhz(m[5]) ] : [ l.trim(), '', '', '', '' ];
	});
	const ports = [];

	(s.Interfaces || []).forEach(function(l) {
		const m = l.match(/^(\S+): (\S+)[^,]*, (\S+), (-?\d+|-)Mb\/s, (.*)$/);
		const p = ports[ports.length - 1];

		if (m)
			ports.push({ name: m[1], driver: m[2], up: m[3] == 'up', speed: m[4], q: m[5], rx: [], tx: [], irq: [] });
		else if (p) {
			const r = split(l);

			if (r[0].indexOf('irq ') == 0)
				p.irq.push({ n: r[0].slice(4), aff: val(r[1], 'cpus'), eff: val(r[1], 'eff') });
			else if (r[0].indexOf('rx-') == 0)
				p.rx.push({ cpus: update.maskCpus(val(r[1], 'rps')), flow: val(r[1], 'flow') });
			else
				p.tx.push({ cpus: update.maskCpus(val(r[1], 'xps')) });
		}
	});

	const cpus = (s.CPU || []).map(l => (l.match(/^cpu(\d+)/) || [])[1]).filter(x => x != null).map(Number);

	const root = E('div', {}, [ at.notes, E('div', {}, [
		pane('sys', _('Router & services'), [
			table([ _('Item'), _('Value') ], (s.System || []).map(l => { const r = split(l); if (at[r[0]]) dom.content(at[r[0]], [ r[1] ]); return [ SYS_ITEM[r[0]] || r[0], at[r[0]] || r[1] ]; }), '30%'),
			table([ _('Service'), _('State') ], (s.Services || []).map(l => { const r = split(l); return [ SERVICE[r[0]] || r[0], states(r[1]) ]; }), '30%'),
			table([ _('Connections'), _('Value') ], [ [ _('Active'), at.conns ], [ _('Limit'), at.limit ], [ _('Used'), at.used ] ], '30%')
		]),
		pane('cpu', _('CPU cores'), at.cpu),
		pane('ports', _('Port queues & IRQs'), portsPane(ports, cpus, at.ports)),
		pane('set', _('Settings'), at.set)
	]) ]);

	ui.tabs.initTabGroup(root.lastChild.childNodes);

	// what the page has until the first live answer
	dom.content(at.notes, E('div', { 'class': 'alert-message warning' }, _('Could not read the live status.')));
	dom.content(at.cpu, table([ _('CPU'), _('Type'), _('Governor'), _('Current'), _('Max') ], cpu));
	dom.content(at.set, settings(latest(), health));
	if (health.cpus)
		draw(health, latest());
	poll.add(() => update.health().then(h => h.cpus && draw(h, latest())), 5);

	return root;
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callReport(), ''),
			update.health(),
			uci.load('nettune')
		]);
	},

	button(text, style, action) {
		return E('button', {
			'class': 'btn cbi-button cbi-button-' + style,
			'click': action ? ui.createHandlerFn(update, 'service', action) : () => window.location.reload(),
			'disabled': action ? ro : null
		}, text);
	},

	// apply/restore/boot buttons; without a status only the ones that need none
	buttons(st) {
		return E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.4em;margin-top:1em' }, [
			this.button(st.applied ? _('Re-apply') : _('Apply'), 'apply', 'start'),
			this.button(_('Turn off & restore'), 'reset', 'stop'),
			st.boot == null ? '' : st.boot
				? this.button(_('Disable at boot'), 'negative', 'disable')
				: this.button(_('Enable at boot'), 'positive', 'enable'),
			this.button(_('Refresh'), 'action')
		]);
	},

	// tiles plus the buttons
	state(st) {
		const flow = FLOW[st.flow] || FLOW.off;

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fill,minmax(10em,1fr));gap:.6em' }, [
				tile(_('Tuning'), badge(st.applied, st.applied ? _('Applied') : _('Not applied'))),
				tile(_('Start at boot'), badge(st.boot, st.boot ? _('Enabled') : _('Disabled'))),
				tile(_('CPU governor'), st.governor || _('Not available')),
				tile(_('Packet steering'), st.applied ? STEER[st.steering] || st.steering : _('OpenWrt: %s').format(update.owrt(st))),
				tile(_('irqbalance'), IRQBALANCE[st.irqbalance] || st.irqbalance || '-'),
				tile(_('Flow offloading'), flow[0])
			]),
			flow[1] ? E('div', { 'class': 'cbi-section-descr', 'style': 'margin-top:.5em' }, _('Flow offloading: %s').format(flow[1])) : '',
			// the usual SQM pitfall: shaping only sees what is not offloaded
			st.sqm && st.flow != 'off' ? E('div', { 'class': 'alert-message warning', 'style': 'margin-top:.5em' },
				st.flow == 'hardware'
					? _('Hardware flow offloading bypasses SQM. Turn offloading off under Network > Firewall.')
					: _('Software flow offloading can make SQM less accurate. If bufferbloat gets worse, turn it off under Network > Firewall.')) : '',
			st.applied || !st.boot ? '' : E('div', { 'class': 'cbi-section-descr', 'style': 'margin-top:.5em' },
				_('It starts again at the next boot. To keep it off, disable it at boot too.')),
			this.buttons(st)
		]);
	},

	// the notice, tiles and buttons
	top(st) {
		return [
			st.pending ? update.applyNotice(_('Some saved settings are not applied yet.')) : '',
			st.cpus ? this.state(st) : E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'alert-message warning' }, _('Could not read the status from luci.nettune.')),
				this.buttons({})
			])
		];
	},

	render(data) {
		const status = (data[1] || '').trim();
		const node = E('div', {}, this.top(data[0]));
		let st = data[0];

		// drawn again only when something changed, so a button is not swapped while it is used
		poll.add(() => L.resolveDefault(callStatus(), {}).then(n => {
			if (n.cpus && JSON.stringify(n) != JSON.stringify(st)) {
				st = n;
				dom.content(node, this.top(st));
			}
		}), 10);

		return E([], [
			update.banner(),
			E('h2', 'nettune'),
			E('div', { 'class': 'cbi-map-descr' },
				_('Spreads network load over the CPU cores.')),
			node,
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Diagnostics')),
				status ? tabs(status, data[2], () => st) : E('em', _('Could not run /usr/sbin/nettune-status.'))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
