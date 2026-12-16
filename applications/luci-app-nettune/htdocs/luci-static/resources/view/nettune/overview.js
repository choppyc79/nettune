'use strict';
'require view';
'require rpc';
'require ui';
'require nettune.update as update';

const callStatus = rpc.declare({ object: 'luci.nettune', method: 'status' });
const callReport = rpc.declare({ object: 'luci.nettune', method: 'report', expect: { text: '' } });
const callService = rpc.declare({ object: 'luci.nettune', method: 'service', params: [ 'action' ] });
const ro = !L.hasViewPermission() || null;

const STEER = { '': _('Default'), '0': _('Off'), '1': _('On'), '2': _('On, all CPUs') };
const FLOW = {
	off: [ _('Off'), '' ],
	software: [ _('Software'), _('offloaded flows still use this steering.') ],
	hardware: [ _('Hardware'), _('offloaded flows bypass the CPU; steering only affects the rest.') ]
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
	return v.split(/\s+/).map(function(t) {
		const i = t.indexOf('='), k = t.slice(0, i), x = t.slice(i + 1);

		if (i > 0 && (x == 'yes' || x == 'no'))
			return badge(x == 'yes', k);

		return E('span', { 'style': 'margin-right:.8em;white-space:nowrap' },
			i > 0 ? [ E('span', { 'style': 'opacity:.6' }, k + ' '), x ] : t);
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

// one LuCI tab per area of nettune-status
function tabs(text) {
	const s = sections(text);
	const cpu = (s.CPU || []).map(function(l) {
		const m = l.trim().match(/^cpu(\S+)\s+(\S+)\s+(\S+)\s+(\d+) MHz \(max (\S+)\)/);

		return m ? [ 'CPU ' + m[1], m[2] == 'fast' ? _('Fast') : _('Efficiency'), m[3], m[4] + ' MHz', m[5] + ' MHz' ] : [ l.trim(), '', '', '', '' ];
	});
	const ports = [];

	(s.Interfaces || []).forEach(function(l) {
		const m = l.match(/^(\S+): (\S+)[^,]*, (\S+), (-?\d+|-)Mb\/s, (.*)$/);
		const p = ports[ports.length - 1];

		if (m)
			ports.push({ name: m[1], driver: m[2], up: m[3] == 'up', speed: m[4], q: m[5], rows: [] });
		else if (p) {
			const r = split(l);

			p.rows.push(r[0].indexOf('irq ') == 0
				? [ mono(r[0].slice(4)), 'IRQ', mono(val(r[1], 'cpus')), _('effective %s').format(val(r[1], 'eff')) ]
				: r[0].indexOf('rx-') == 0
					? [ mono(r[0]), 'RPS', mono(val(r[1], 'rps')), _('%s flows').format(val(r[1], 'flow')) ]
					: [ mono(r[0]), 'XPS', mono(val(r[1], 'xps')), '' ]);
		}
	});

	const root = E('div', {}, E('div', {}, [
		pane('sys', _('Router & services'), [
			table([ _('Item'), _('Value') ], (s.System || []).map(split)),
			table([ _('Service'), _('State') ], (s.Services || []).map(l => { const r = split(l); return [ r[0], states(r[1]) ]; }))
		]),
		pane('cpu', _('CPU cores'), table([ _('CPU'), _('Type'), _('Governor'), _('Current'), _('Max') ], cpu)),
		pane('ports', _('Port queues & IRQs'), ports.map(p => E('div', {}, [
			E('h4', { 'style': 'display:flex;align-items:center;gap:.4em;flex-wrap:wrap' }, [
				p.name, ' ',
				badge(p.up, p.up ? _('up') : _('down')),
				E('span', { 'style': 'font-weight:normal;font-size:.85em;opacity:.7' },
					[ [ p.driver, p.speed > 0 ? p.speed + ' Mb/s' : '', _('%s RX / %s TX queues').format(val(p.q, 'rx'), val(p.q, 'tx')),
						val(p.q, 'rss') == 'yes' ? 'RSS' : '' ].filter(x => x).join(' · ') ])
			]),
			table([ _('Queue / IRQ'), _('Type'), _('CPUs'), _('Detail') ], p.rows)
		]))),
		pane('set', _('Config & kernel limits'), [
			table([ _('Option'), _('Value') ], (s.Settings || []).map(l => {
				const m = l.match(/^([^=]+)='?(.*?)'?$/);
				return m ? [ mono(m[1]), m[2] ] : [ l, '' ];
			})),
			table([ _('Kernel setting'), _('Value') ], (s.Kernel || []).map(l => { const r = split(l); return [ mono(r[0]), r[1] ]; }))
		])
	]));

	ui.tabs.initTabGroup(root.firstChild.childNodes);

	return root;
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callStatus(), {}),
			L.resolveDefault(callReport(), '')
		]);
	},

	handleAction(action) {
		return callService(action).then(function(r) {
			if (!r || r.code !== 0)
				throw new Error(r && r.error ? r.error : _('exit code %s').format(r ? r.code : '?'));

			window.location.reload();
		}).catch(function(e) {
			ui.addNotification(null, E('p', [ _('"nettune %s" failed: %s').format(action, e.message) ]), 'error');
		});
	},

	button(text, style, action) {
		return E('button', {
			'class': 'btn cbi-button cbi-button-' + style,
			'click': action ? ui.createHandlerFn(this, 'handleAction', action) : () => window.location.reload(),
			'disabled': action ? ro : null
		}, text);
	},

	// tiles plus the apply/restore/boot buttons
	state(st) {
		const flow = FLOW[st.flow] || FLOW.off;

		return E('div', { 'class': 'cbi-section' }, [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fill,minmax(10em,1fr));gap:.6em' }, [
				tile(_('Tuning'), badge(st.applied, st.applied ? _('Applied') : _('Not applied'))),
				tile(_('Start at boot'), badge(st.boot, st.boot ? _('Enabled') : _('Disabled'))),
				tile(_('CPU governor'), st.governor || _('Not available')),
				tile(_('Packet steering'), STEER[st.packet_steering] || _('On')),
				tile(_('irqbalance'), st.irqbalance || '-'),
				tile(_('Flow offloading'), flow[0])
			]),
			flow[1] ? E('div', { 'class': 'cbi-section-descr', 'style': 'margin-top:.5em' }, _('Flow offloading: %s').format(flow[1])) : '',
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.4em;margin-top:1em' }, [
				this.button(st.applied ? _('Re-apply') : _('Apply'), 'apply', 'start'),
				this.button(_('Restore'), 'reset', 'stop'),
				st.boot
					? this.button(_('Disable at boot'), 'negative', 'disable')
					: this.button(_('Enable at boot'), 'positive', 'enable'),
				this.button(_('Refresh'), 'action')
			])
		]);
	},

	render(data) {
		const status = (data[1] || '').trim();

		return E([], [
			update.banner(),
			E('h2', 'nettune'),
			E('div', { 'class': 'cbi-map-descr' },
				_('Spreads packet and interrupt load over the CPU cores. Apply uses the Tuning tab. Restore undoes it; disable at boot too to keep it off.')),
			data[0].cpus ? this.state(data[0]) : E('div', { 'class': 'alert-message warning' }, _('Could not read the status from luci.nettune.')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Diagnostics')),
				status ? tabs(status) : E('em', _('Could not run /usr/sbin/nettune-status.'))
			])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
