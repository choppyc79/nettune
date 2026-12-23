'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require poll';
'require nettune.update as update';

const callStatus = rpc.declare({ object: 'luci.nettune', method: 'status' });
const callReport = rpc.declare({ object: 'luci.nettune', method: 'report', expect: { text: '' } });
const ro = !L.hasViewPermission() || null;

const STEER = { auto: _('Automatic'), on: _('On'), off: _('Off') };
// OpenWrt's own packet steering, in charge while nettune is not applied
const OWRT = { '': _('Default'), '0': _('Off'), '1': _('On'), '2': _('On, all CPUs') };
const FLOW = {
	off: _('Off'),
	software: _('Software'),
	hardware: _('Hardware')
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
function badge(ok, text) {
	return E('span', { 'class': 'label ' + (ok ? 'success' : 'warning'), 'style': 'margin-right:.3em' }, text);
}

function table(head, rows) {
	return E('table', { 'class': 'table', 'style': 'margin-bottom:1em' }, [
		E('tr', { 'class': 'tr table-titles' }, head.map(t => E('th', { 'class': 'th left' }, t)))
	].concat(rows.map(r => E('tr', { 'class': 'tr' },
		r.map((c, i) => E('td', { 'class': 'td left', 'data-title': head[i] }, Array.isArray(c) ? c : [ c ]))))));
}

const mono = t => E('code', { 'style': 'background:none;padding:0' }, [ t ]);

function pane(id, title, body) {
	return E('div', { 'data-tab': id, 'data-tab-title': title }, body);
}

// "00000000,000000ff" -> [ 0, ..., 7 ]
function maskCpus(m) {
	const h = (m || '').replace(/,/g, ''), out = [];

	if (/^[0-9a-f]+$/i.test(h))
		for (let i = 0; i < h.length; i++)
			for (let b = 0; b < 4; b++)
				if (parseInt(h[h.length - 1 - i], 16) >> b & 1)
					out.push(i * 4 + b);

	return out;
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

// [ 0, 1, 2, 3, 6 ] -> "0-3,6"; "-" when empty
function fmtCpus(a) {
	const r = [];

	a.forEach((c, i) => (i && c == a[i - 1] + 1) ? r[r.length - 1][1] = c : r.push([ c, c ]));

	return r.map(x => x[0] == x[1] ? x[0] : x[0] + (x[1] == x[0] + 1 ? ',' : '-') + x[1]).join(',') || '-';
}

// CPUs an IRQ is handled on: effective affinity, else the one it was set to
const irqCpus = q => { const e = listCpus(q.eff); return e.length ? e : listCpus(q.aff); };

const LINE = '1px solid rgba(128,128,128,.35)';
// position:static: the theme makes table headers sticky, which slides them over the first row
const CELL = 'padding:.4em .6em;border-bottom:' + LINE + ';position:static;vertical-align:middle';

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
		E('span', { 'style': 'background:' + c + ';color:#111;font-weight:bold;border-radius:2px;padding:0 .3em' }, [ fmtCpus(e) ]),
		q.n + (fmtCpus(listCpus(q.aff)) != fmtCpus(e) ? '*' : '')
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
		rows.push(E('tr', {}, [ mono(String(i)), p.rx[i] ? mono(fmtCpus(p.rx[i].cpus)) : '', p.rx[i] ? p.rx[i].flow : '', p.tx[i] ? mono(fmtCpus(p.tx[i].cpus)) : '' ]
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

// ports x CPUs: IRQs handled on each CPU (shaded by count), R/X when in an RPS/XPS mask; click a port for its detail
function portsPane(ports, cpus) {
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

			return E('td', { 'style': CELL + ';border-left:' + LINE + ';text-align:center' + (n ? ';background:rgba(66,139,202,' + Math.min(.15 + n * .12, .6) + ')' : '') }, [
				E('div', { 'style': 'font-weight:bold' + (n ? '' : ';opacity:.4') }, [ n ? String(n) : '·' ]),
				E('div', { 'style': 'font-size:.75em;font-family:monospace;opacity:.8' }, [ (rps.indexOf(c) > -1 ? 'R' : '') + (xps.indexOf(c) > -1 ? ' X' : '') ])
			]);
		}), E('td', { 'style': CELL + ';border-left:' + LINE + ';text-align:center' }, [ String(p.irq.length) ])));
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
			.concat(cpus.map(c => E('th', { 'style': CELL + ';border-left:' + LINE + ';text-align:center' }, _('CPU %s').format(c))),
				E('th', { 'style': CELL + ';border-left:' + LINE + ';text-align:center' }, _('IRQs'))), rows),
		E('div', { 'style': 'font-size:.8em;opacity:.7;margin-top:.4em;display:flex;flex-wrap:wrap;gap:1.2em' }, [
			E('span', _('Number: IRQs handled on that CPU (darker = more)')),
			E('span', _('R: in an RPS mask')),
			E('span', _('X: in an XPS mask')),
			E('span', _('*: IRQ set to more CPUs than it runs on'))
		]),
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

// what needs attention, each as a warning
function warnings(h, dropped) {
	const text = {
		speed: _('%s: link speed is %s, but set to %s.'),
		eee: _('%s: EEE is %s, but set to %s.'),
		pause: _('%s: flow control is %s, but set to %s.'),
		gro: _('%s: GRO is %s, but set to %s.')
	};
	const out = [];

	(h.ports || []).filter(p => p.up).forEach(p => Object.keys(text).filter(k => update.differs(k, p[k])).forEach(k =>
		out.push(text[k].format(p.name, update.feature(k, p[k].now), update.feature(k, p[k].want)) + ' ' +
			_('The driver or the other end may not support it.'))));
	if (dropped)
		out.push(_('Packets are being dropped. Raise the backlog queue length under Tuning > Expert.'));
	if (h.conns_max > 0 && h.conns / h.conns_max >= .9)
		out.push(_('The connection table is nearly full. Raise its size under Tuning > Connections.'));

	return out.map(t => E('div', { 'class': 'alert-message warning' }, [ t ]));
}

// governors in use: one for all, or "CPU 0-3: x, CPU 4-7: y"
function governors(cpus) {
	const by = {};

	cpus.filter(c => c.governor).forEach(c => (by[c.governor] = by[c.governor] || []).push(c.id));

	const g = Object.keys(by);

	return g.length > 1 ? g.map(k => _('CPU %s: %s').format(fmtCpus(by[k]), k)).join(', ') : g[0] || '';
}

// the live parts: fills the nodes in at from one health answer; CPU load is the change since the last
function live(st, first, at) {
	const cpus = st.cpus || [], gov = governors(cpus), mixed = cpus.some(c => !c.fast);
	const drv = {}, type = {};
	let last = first, dropped = false;

	(st.ports || []).forEach(p => drv[p.name] = p.driver);
	cpus.forEach(c => type[c.id] = c.fast ? _('Fast') : _('Efficiency'));

	return function(h) {
		const was = {}, full = h.conns_max > 0 ? Math.round(h.conns / h.conns_max * 100) : 0;
		const mhz = h.cpus.some(c => c.mhz > 0);

		(last.cpus || []).forEach(c => was[c.id] = c);

		const rows = h.cpus.map(function(c) {
			const o = was[c.id] || c, d = k => c[k] - o[k], t = d('total');
			const load = t > 0 ? Math.round((t - d('idle')) / t * 100) : 0;

			dropped = dropped || d('dropped') > 0;

			// /proc/stat counts in hundredths of a second
			return [ _('CPU %s').format(c.id) ].concat(mixed ? type[c.id] || '-' : [], mhz ? '%d MHz'.format(c.mhz) : [],
				[ bar(load, t > 0 ? load + '%' : '…'), t > 0 ? String(Math.round(d('packets') / t * 100)) : '…', c.dropped ]);
		});

		last = h;
		dom.content(at.warn, warnings(h, dropped));
		dom.content(at.nic, [
			table([ _('Port'), _('Link'), _('Link drops'), _('EEE'), _('Flow control'), _('GRO') ], (h.ports || []).map(p => [
				[ E('strong', {}, [ p.name ]), ' ', E('span', { 'style': 'opacity:.7' }, [ drv[p.name] || '' ]) ],
				p.up ? match('speed', p.speed) : _('No link'),
				p.drops || '-'
			].concat([ 'eee', 'pause', 'gro' ].map(k => p.up ? match(k, p[k]) : '-')))),
			h.conns_max > 0 ? E('div', { 'style': 'max-width:32em' }, [
				E('div', {}, [ _('Connections: %d of %d (%d%%)').format(h.conns, h.conns_max, full) ]),
				E('div', { 'class': 'cbi-progressbar', 'style': 'margin:.3em 0' }, E('div', { 'style': 'width:%d%%'.format(full) }))
			]) : ''
		]);
		dom.content(at.cpu, [
			gov ? E('p', {}, [ _('CPU governor'), ': ', E('strong', {}, [ gov ]) ]) : '',
			table([ _('CPU') ].concat(mixed ? _('Type') : [], mhz ? _('Speed now') : [], [ _('Load'), _('Packets/s'), _('Dropped') ]), rows)
		]);
		dom.content(at.up, '%t'.format(h.uptime));
		dom.content(at.load, [ h.load ]);
	};
}

// Ports and CPU are live; the port queues and the settings are as nettune-status gave them
function tabs(st, health, text) {
	const s = sections(text);
	const sys = {};
	const at = { warn: E('div'), nic: E('div'), cpu: E('div'), up: E('span'), load: E('span') };

	(s.System || []).map(split).forEach(r => sys[r[0]] = r[1]);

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
				p.rx.push({ cpus: maskCpus(val(r[1], 'rps')), flow: val(r[1], 'flow') });
			else
				p.tx.push({ cpus: maskCpus(val(r[1], 'xps')) });
		}
	});

	const cpus = (s.CPU || []).map(l => (l.match(/^cpu(\d+)/) || [])[1]).filter(x => x != null).map(Number);

	const root = E('div', {}, E('div', {}, [
		pane('nic', _('Ports'), at.nic),
		pane('cpu', _('CPU'), at.cpu),
		pane('ports', _('Port queues & IRQs'), text ? portsPane(ports, cpus) : E('em', _('Could not run /usr/sbin/nettune-status.'))),
		pane('sys', _('System'), [
			table([ _('Item'), _('Value') ], [
				[ _('Board'), sys.board || '-' ],
				[ _('Firmware'), sys.firmware || '-' ],
				[ _('Kernel'), sys.kernel || '-' ],
				[ _('Uptime'), at.up ],
				[ _('Load average'), at.load ],
				[ _('Packet steering'), !st.cpus ? '-' : st.applied ? STEER[st.steering] || st.steering : _('OpenWrt: %s').format(OWRT[st.packet_steering] || _('On')) ],
				[ _('irqbalance'), IRQBALANCE[st.irqbalance] || st.irqbalance || '-' ],
				[ _('Flow offloading'), FLOW[st.flow] || '-' ]
			]),
			E('details', {}, [
				E('summary', { 'style': 'cursor:pointer;margin-bottom:.8em' }, _('Saved settings and kernel limits')),
				table([ _('Option'), _('Value') ], (s.Settings || []).map(l => {
					const m = l.match(/^([^=]+)='?(.*?)'?$/);
					return m ? [ mono(m[1]), m[2] ] : [ l, '' ];
				})),
				table([ _('Kernel setting'), _('Value') ], (s.Kernel || []).map(l => { const r = split(l); return [ mono(r[0]), r[1] ]; }))
			])
		])
	]));

	ui.tabs.initTabGroup(root.firstChild.childNodes);

	let draw;
	const show = h => {
		if (h.cpus) {
			draw = draw || live(st, h, at);
			draw(h);
		}
	};

	// until the first live answer
	[ at.nic, at.cpu ].forEach(n => dom.content(n, E('em', _('Could not read the live status.'))));
	dom.content(at.up, [ sys.uptime || '-' ]);
	dom.content(at.load, [ sys.load || '-' ]);
	show(health);
	// only while a live tab shows
	poll.add(() => root.querySelector('[data-tab="ports"][data-tab-active="true"]') ? Promise.resolve() : update.health().then(show), 5);

	return [ at.warn, root ];
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callReport(), ''),
			update.health()
		]);
	},

	button(text, style, action) {
		return E('button', {
			'class': 'btn cbi-button cbi-button-' + style,
			'click': ui.createHandlerFn(update, 'service', action),
			'disabled': ro
		}, text);
	},

	// title, state and the buttons on one line; without a status only the buttons that need none
	head(st) {
		return E('div', { 'style': 'display:flex;flex-wrap:wrap;align-items:center;gap:.6em;margin-bottom:1em' }, [
			E('h2', { 'style': 'margin:0' }, 'nettune'),
			st.applied == null ? '' : badge(st.applied, st.applied ? _('Applied') : _('Not applied')),
			st.boot == null ? '' : badge(st.boot, st.boot ? _('Starts at boot') : _('Off at boot')),
			E('div', { 'style': 'margin-left:auto;display:flex;flex-wrap:wrap;gap:.4em' }, [
				this.button(st.applied ? _('Re-apply') : _('Apply'), 'apply', 'start'),
				st.boot == null ? '' : st.boot
					? this.button(_('Disable at boot'), 'negative', 'disable')
					: this.button(_('Enable at boot'), 'positive', 'enable'),
				this.button(_('Turn off & restore'), 'reset', 'stop')
			])
		]);
	},

	render(data) {
		const st = data[0];

		return E([], [
			update.banner(),
			this.head(st),
			st.applied === false && st.boot ? E('div', { 'class': 'cbi-map-descr' }, _('It starts again at the next boot. To keep it off, disable it at boot too.')) : '',
			st.pending ? update.applyNotice(_('Some saved settings are not applied yet.')) : '',
			st.cpus ? '' : E('div', { 'class': 'alert-message warning' }, _('Could not read the status from luci.nettune.')),
			// the usual SQM pitfall: shaping only sees what is not offloaded
			st.sqm && st.flow != 'off' ? E('div', { 'class': 'alert-message warning' },
				st.flow == 'hardware'
					? _('Hardware flow offloading bypasses SQM. Turn offloading off under Network > Firewall.')
					: _('Software flow offloading can make SQM less accurate. If bufferbloat gets worse, turn it off under Network > Firewall.')) : '',
			E('div', { 'class': 'cbi-section' }, tabs(st, data[2], data[1].trim()))
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
