'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require form';
'require nettune.update as update';

const CALL = '/usr/libexec/nettune-call';
const REPO = 'https://github.com/choppyc79/nettune';
const LINE = '1px solid rgba(128,128,128,.35)';

// nettune-status text -> [ { title, lines } ] by its "== Title ==" headers
function sections(text) {
	const out = [];

	text.split('\n').forEach(function(l) {
		const m = l.match(/^== (.+) ==$/);

		if (m)
			out.push({ title: m[1], lines: [] });
		else if (out.length && l.trim())
			out[out.length - 1].lines.push(l);
	});

	return out;
}

// "key  rest" -> [ key, rest ]; "irq 63 ..." keeps "irq 63" as the key
function split(l) {
	const m = l.trim().match(/^(irq \S+|\S+)\s+(.*)$/);

	return m ? [ m[1], m[2] ] : [ l.trim(), '' ];
}

// "rps=ff flow=128" -> dimmed names, plain values
function pairs(v) {
	return v.split(/\s+/).map(function(t) {
		const i = t.indexOf('=');

		return E('span', { 'style': 'margin-right:1.2em;white-space:nowrap' },
			i > 0 ? [ E('span', { 'style': 'opacity:.6' }, t.slice(0, i) + ' '), t.slice(i + 1) ] : t);
	});
}

function grid(rows) {
	return E('table', { 'class': 'table', 'style': 'margin:0;font-size:.9em' }, rows.map(r =>
		E('tr', { 'class': 'tr' }, r.map((c, i) =>
			E('td', { 'class': 'td', 'style': i ? '' : 'width:1%;white-space:nowrap;opacity:.75' }, c)))));
}

function card(title, sub, body) {
	return E('div', { 'style': 'border:' + LINE + ';border-radius:4px;overflow:hidden' }, [
		E('div', { 'style': 'padding:.4em .8em;border-bottom:' + LINE + ';background:rgba(128,128,128,.08)' }, [
			E('strong', title),
			sub ? E('span', { 'style': 'margin-left:.6em;font-size:.85em;opacity:.7' }, sub) : ''
		]),
		body
	]);
}

// one card per section; Interfaces becomes one card per port
function cards(text) {
	const out = [];

	sections(text).forEach(function(sec) {
		switch (sec.title) {
		case 'Settings':
			out.push(card(sec.title, '', grid(sec.lines.map(l => {
				const m = l.match(/^([^=]+)='?(.*?)'?$/);
				return m ? [ m[1], m[2] ] : [ l, '' ];
			}))));
			break;

		case 'CPU':
			out.push(card(sec.title, '', grid(sec.lines.map(l => l.trim().split(/\s+/).length > 3
				? l.trim().match(/^(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/).slice(1) : split(l)))));
			break;

		case 'Services':
			out.push(card(sec.title, '', grid(sec.lines.map(l => { const r = split(l); return [ r[0], pairs(r[1]) ]; }))));
			break;

		case 'Interfaces':
			sec.lines.reduce(function(port, l) {
				const m = l.match(/^(\S+): (.*)$/);

				if (m) {
					port = { name: m[1], sub: m[2].replace(/ -,/, ',').replace(/-1Mb\/s, /, ''), rows: [] };
					out.push(port);
				}
				else if (port) {
					const r = split(l);
					port.rows.push([ r[0], pairs(r[1]) ]);
				}

				return port;
			}, null);
			break;

		default:
			out.push(card(sec.title, '', grid(sec.lines.map(split))));
		}
	});

	return out.map(c => c.name ? card(c.name, c.sub, grid(c.rows)) : c);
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
					E('div', { 'class': 'cbi-section-descr' }, _('Live state from nettune-status. Paste the raw output when reporting a problem.')),
					status ? E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fill,minmax(24em,1fr));gap:.8em' }, cards(status)) : '',
					E('details', { 'style': 'margin-top:1em', 'open': status ? null : '' }, [
						E('summary', { 'style': 'cursor:pointer' }, _('Raw output')),
						E('pre', { 'style': 'max-height:30em;overflow:auto;font-size:.85em;padding:.8em;border:' + LINE + ';border-radius:4px' },
							status || _('Could not run /usr/sbin/nettune-status.'))
					])
				])
			]);
		}, this));
	}
});
