'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require form';
'require nettune.update as update';

const CALL = '/usr/libexec/nettune-call';
const REPO = 'https://github.com/choppyc79/nettune';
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
		r.map((c, i) => E('td', { 'class': 'td left', 'data-title': head[i] }, c))))));
}

const mono = t => E('code', { 'style': 'background:none;padding:0' }, t);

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
		const m = l.match(/^(\S+): (\S+)[^,]*, (\S+), (-?\d+)Mb\/s, (.*)$/);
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
		pane('sys', _('System'), [
			table([ _('Item'), _('Value') ], (s.System || []).map(split)),
			table([ _('Service'), _('State') ], (s.Services || []).map(l => { const r = split(l); return [ r[0], states(r[1]) ]; }))
		]),
		pane('cpu', _('CPU'), table([ _('CPU'), _('Type'), _('Governor'), _('Current'), _('Max') ], cpu)),
		pane('ports', _('Ports'), ports.map(p => E('div', {}, [
			E('h4', { 'style': 'display:flex;align-items:center;gap:.4em;flex-wrap:wrap' }, [
				p.name, ' ',
				badge(p.up, p.up ? _('up') : _('down')),
				E('span', { 'style': 'font-weight:normal;font-size:.85em;opacity:.7' },
					[ p.driver, p.speed > 0 ? p.speed + ' Mb/s' : '', _('%s RX / %s TX queues').format(val(p.q, 'rx'), val(p.q, 'tx')),
						val(p.q, 'rss') == 'yes' ? 'RSS' : '' ].filter(x => x).join(' · '))
			]),
			table([ _('Queue / IRQ'), _('Type'), _('CPUs'), _('Detail') ], p.rows)
		]))),
		pane('set', _('Settings'), [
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
			L.resolveDefault(fs.exec(CALL, [ 'status' ]).then(res => JSON.parse(res.stdout)), {}),
			L.resolveDefault(fs.exec('/usr/sbin/nettune-status'), {})
		]);
	},

	// installed version, state badge once checked (u: reply of "check"), Check now
	version(installed, u) {
		return E('div', { 'style': 'display:flex;align-items:center;gap:.6em;flex-wrap:wrap' }, [
			E('strong', installed || _('unknown')),
			u ? E('span', { 'class': 'label ' + (u.available ? 'warning' : 'success') },
				u.available ? _('%s available').format(u.latest) : _('Up to date')) : '',
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(this, 'handleCheck')
			}, _('Check now'))
		]);
	},

	handleCheck() {
		return update.check(true).then(L.bind(function(u) {
			dom.content(this.ver, this.version(u.installed, u));
			dom.content(this.note, update.notice(u));
		}, this)).catch(function(e) {
			ui.addNotification(null, E('p', _('Update check failed: %s').format(e.message)), 'error');
		});
	},

	render(data) {
		const status = (data[1].stdout || '').trim();
		const m = new form.Map('nettune', 'nettune');
		const s = m.section(form.NamedSection, 'main', 'nettune', _('Updates'),
			_('Checked against GitHub once per login. Nothing installs until you confirm.'));
		let o;

		this.note = E('div');
		this.ver = this.version(data[0].version, null);

		update.auto().then(L.bind(function(u) {
			dom.content(this.note, update.notice(u));
			if (u)
				dom.content(this.ver, this.version(u.installed, u));
		}, this));

		o = s.option(form.DummyValue, '_version', _('Version'));
		o.renderWidget = L.bind(function() { return this.ver; }, this);

		o = s.option(form.Flag, 'update_check', _('Check automatically'));
		o.default = '1';
		o.rmempty = false;

		o = s.option(form.DummyValue, '_source', _('Source'));
		o.renderWidget = () => E('a', { 'href': REPO, 'target': '_blank', 'rel': 'noreferrer' }, REPO);

		return m.render().then(L.bind(function(node) {
			return E([], [
				this.note,
				node,
				E('div', { 'class': 'cbi-section' }, [
					E('h3', _('Diagnostics')),
					E('div', { 'class': 'cbi-section-descr' }, _('Live state from nettune-status.')),
					status ? tabs(status) : E('em', _('Could not run /usr/sbin/nettune-status.'))
				])
			]);
		}, this));
	}
});
