'use strict';
'require view';
'require rpc';
'require ui';
'require dom';
'require poll';
'require nettune.update as update';

const callStatus = rpc.declare({ object: 'luci.nettune', method: 'status' });
const callReport = rpc.declare({ object: 'luci.nettune', method: 'report', expect: { text: '' } });
const callHealth = rpc.declare({ object: 'luci.nettune', method: 'health' });
const ro = !L.hasViewPermission() || null;

const STEER = { auto: _('Automatic'), on: _('On'), off: _('Off') };
// OpenWrt's own packet steering, in charge while nettune is not applied
const OWRT = { '': _('Default'), '0': _('Off'), '1': _('On'), '2': _('On, all CPUs') };
const FLOW = {
	off: [ _('Off'), '' ],
	software: [ _('Software'), _('offloaded flows still use this steering.') ],
	hardware: [ _('Hardware'), _('offloaded flows bypass the CPU; steering only affects the rest.') ]
};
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
	return E('span', { 'class': 'label ' + (ok ? 'success' : 'warning'), 'style': 'margin-right:.3em' }, text);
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

const NOW = { on: _('On'), off: _('Off'), rx: _('Receive only'), tx: _('Send only') };
const mbps = v => v >= 1000 ? '%s Gb/s'.format(v / 1000) : '%d Mb/s'.format(v);

// a port's own state; green when it is what nettune set, amber when it is not
function match(x, fmt) {
	const now = x && fmt(x.now);

	if (!now)
		return '-';
	if (!x.want)
		return now;

	return x.now == x.want ? badge(true, now) : badge(false, _('%s, set to %s').format(now, fmt(x.want)));
}

// live health of the router; the CPU columns are the change since the last call
function healthPane(first) {
	const node = E('div');
	let last = first, dropped = false;

	function draw(h) {
		const was = {}, notes = [];
		const bad = (h.ports || []).filter(p => p.up && [ p.speed, p.eee, p.pause, p.gro ].some(x => x && x.want && x.now != x.want && x.now != 'unknown'));

		(last.cpus || []).forEach(c => was[c.id] = c);

		const cpus = (h.cpus || []).map(function(c) {
			const o = was[c.id] || c, d = k => c[k] - o[k], t = d('total');
			const pc = v => t > 0 ? '%d%%'.format(Math.round(v / t * 100)) : '…';

			dropped = dropped || d('dropped') > 0;

			// /proc/stat counts in hundredths of a second
			return [ _('CPU %s').format(c.id), pc(t - d('idle')), pc(d('soft')), t > 0 ? String(Math.round(d('packets') / t * 100)) : '…', c.dropped ];
		});
		const full = h.conns_max > 0 ? Math.round(h.conns / h.conns_max * 100) : 0;

		if (!h.applied)
			notes.push([ '', _('nettune is not applied.') ]);
		else if (bad.length)
			notes.push([ 'warning', _('Not as set: %s. The driver or the other end may not support it.').format(bad.map(p => p.name).join(', ')) ]);
		else
			notes.push([ 'success', _('Port settings are in place.') ]);
		if (dropped)
			notes.push([ 'warning', _('Packets are being dropped. Raise the backlog queue length under Tuning > Expert.') ]);
		if (full >= 90)
			notes.push([ 'warning', _('The connection table is nearly full. Raise its size under Tuning > Connections.') ]);

		last = h;
		dom.content(node, [
			E('div', {}, notes.map(n => E('div', { 'class': 'alert-message ' + n[0] }, [ n[1] ]))),
			table([ _('Port'), _('Link'), _('Link drops'), _('EEE'), _('Flow control'), _('GRO') ], (h.ports || []).map(p => [
				p.name,
				p.up ? match(p.speed, v => v > 0 ? mbps(v) : '') : _('down'),
				p.drops || '-'
			].concat([ p.eee, p.pause, p.gro ].map(x => p.up ? match(x, v => NOW[v]) : '-')))),
			table([ _('CPU'), _('Load'), _('Network load'), _('Packets/s'), _('Dropped') ], cpus),
			table([ _('Connections'), _('Limit'), _('Used') ], [ [ h.conns || '-', h.conns_max || '-', h.conns_max > 0 ? full + '%' : '-' ] ])
		]);
	}

	draw(first);
	// only while its tab shows
	poll.add(() => node.closest('[data-tab-active="true"]') ? L.resolveDefault(callHealth(), {}).then(h => h.cpus && draw(h)) : Promise.resolve(), 5);

	return node;
}

// one LuCI tab per area of nettune-status, after the live one
function tabs(text, health) {
	const s = sections(text);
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
				p.rx.push({ cpus: maskCpus(val(r[1], 'rps')), flow: val(r[1], 'flow') });
			else
				p.tx.push({ cpus: maskCpus(val(r[1], 'xps')) });
		}
	});

	const cpus = (s.CPU || []).map(l => (l.match(/^cpu(\d+)/) || [])[1]).filter(x => x != null).map(Number);

	const root = E('div', {}, E('div', {}, [
		health.cpus ? pane('health', _('Health'), healthPane(health)) : '',
		pane('sys', _('Router & services'), [
			table([ _('Item'), _('Value') ], (s.System || []).map(l => { const r = split(l); return [ SYS_ITEM[r[0]] || r[0], r[1] ]; })),
			table([ _('Service'), _('State') ], (s.Services || []).map(l => { const r = split(l); return [ SERVICE[r[0]] || r[0], states(r[1]) ]; }))
		]),
		pane('cpu', _('CPU cores'), table([ _('CPU'), _('Type'), _('Governor'), _('Current'), _('Max') ], cpu)),
		pane('ports', _('Port queues & IRQs'), portsPane(ports, cpus)),
		pane('set', _('Config & kernel limits'), [
			table([ _('Option'), _('Value') ], (s.Settings || []).map(l => {
				const m = l.match(/^([^=]+)='?(.*?)'?$/);
				return m ? [ mono(m[1]), m[2] ] : [ l, '' ];
			})),
			table([ _('Kernel setting'), _('Value') ], (s.Kernel || []).map(l => { const r = split(l); return [ mono(r[0]), r[1] ]; }))
		])
	]));

	ui.tabs.initTabGroup(root.firstChild.querySelectorAll(':scope > [data-tab]'));

	return root;
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callReport(), ''),
			L.resolveDefault(callHealth(), {})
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
				tile(_('Packet steering'), st.applied ? STEER[st.steering] || st.steering : _('OpenWrt: %s').format(OWRT[st.packet_steering] || _('On'))),
				tile(_('irqbalance'), IRQBALANCE[st.irqbalance] || st.irqbalance || '-'),
				tile(_('Flow offloading'), flow[0])
			]),
			flow[1] ? E('div', { 'class': 'cbi-section-descr', 'style': 'margin-top:.5em' }, _('Flow offloading: %s').format(flow[1])) : '',
			// the usual SQM pitfall: shaping only sees what is not offloaded
			st.sqm && st.flow != 'off' ? E('div', { 'class': 'alert-message warning', 'style': 'margin-top:.5em' },
				st.flow == 'hardware'
					? _('Hardware flow offloading bypasses SQM. Turn offloading off under Network > Firewall.')
					: _('Software flow offloading can make SQM less accurate. If bufferbloat gets worse, turn it off under Network > Firewall.')) : '',
			this.buttons(st)
		]);
	},

	render(data) {
		const status = (data[1] || '').trim();

		return E([], [
			update.banner(),
			E('h2', 'nettune'),
			E('div', { 'class': 'cbi-map-descr' },
				_('Spreads network load over the CPU cores. To keep it off, turn off & restore, then disable at boot.')),
			data[0].pending ? update.applyNotice(_('Some saved settings are not applied yet.')) : '',
			data[0].cpus ? this.state(data[0]) : E('div', { 'class': 'cbi-section' }, [
				E('div', { 'class': 'alert-message warning' }, _('Could not read the status from luci.nettune.')),
				this.buttons({})
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Diagnostics')),
				status ? tabs(status, data[2]) : E('em', _('Could not run /usr/sbin/nettune-status.'))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
