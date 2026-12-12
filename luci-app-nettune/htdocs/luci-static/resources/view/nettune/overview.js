'use strict';
'require view';
'require dom';
'require fs';
'require ui';
'require nettune.update as update';

const INIT = '/etc/init.d/nettune';
const CALL = '/usr/libexec/nettune-call';
const ro = !L.hasViewPermission() || null;

const STEER = { '': _('Default'), '0': _('Off'), '1': _('On'), '2': _('On, all CPUs') };
const FLOW = {
	off: [ _('Off'), '' ],
	software: [ _('Software'), _('offloaded flows still use this steering.') ],
	hardware: [ _('Hardware'), _('offloaded flows bypass the CPU; steering only affects the rest.') ]
};

function label(ok, yes, no) {
	return E('span', { 'class': 'label ' + (ok ? 'success' : 'warning') }, ok ? yes : no);
}

// green dot for yes, red for no; the title keeps it readable without colour
function dot(ok) {
	return E('span', { 'title': ok ? _('Yes') : _('No'), 'style': 'color:' + (ok ? '#2ea043' : '#e5534b') }, '●');
}

// theme-neutral card: no ifacebox, its fixed light head stays white on dark themes
function tile(title, body) {
	return E('div', { 'style': 'padding:.6em .8em;border:1px solid rgba(128,128,128,.35);border-radius:4px' }, [
		E('div', { 'style': 'font-size:.8em;opacity:.7;margin-bottom:.3em' }, title),
		E('div', { 'style': 'font-weight:bold' }, body)
	]);
}

function table(head, rows) {
	return E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, head.map(t => E('th', { 'class': 'th' }, t)))
	].concat(rows.map(r => E('tr', { 'class': 'tr' },
		r.map((c, i) => E('td', { 'class': 'td', 'data-title': head[i] }, c))))));
}

// hex mask -> CPU numbers
function maskCpus(hex) {
	const n = parseInt(hex || '0', 16) || 0, out = [];

	for (let i = 0; i < 32; i++)
		if (Math.floor(n / Math.pow(2, i)) % 2)
			out.push(i);

	return out;
}

// CPU numbers -> "All", "4-7", "0, 2" or "-"
function cpuText(list, total) {
	if (!list.length)
		return '-';

	if (list.length == total)
		return _('All');

	const parts = [];

	for (let i = 0; i < list.length; i++) {
		let j = i;

		while (j + 1 < list.length && list[j + 1] == list[j] + 1)
			j++;

		parts.push(j > i ? list[i] + '-' + list[j] : String(list[i]));
		i = j;
	}

	return parts.join(', ');
}

// "4 5" or "0-3,6" -> CPU numbers
function irqCpus(p) {
	const out = {};

	(p.irq || '').split(/[\s,]+/).forEach(function(part) {
		const m = part.match(/^(\d+)(?:-(\d+))?$/);

		for (let i = m ? +m[1] : 1; m && i <= +(m[2] || m[1]); i++)
			out[i] = true;
	});

	return Object.keys(out).map(Number).sort((a, b) => a - b);
}

return view.extend({
	load() {
		return L.resolveDefault(fs.exec(CALL, [ 'status' ]).then(res => JSON.parse(res.stdout)), null);
	},

	refresh() {
		return this.load().then(L.bind(function(st) {
			dom.content(document.getElementById('nettune'), this.body(st));
		}, this));
	},

	handleAction(action) {
		return fs.exec(INIT, [ action ]).then(function(res) {
			if (res.code)
				throw new Error((res.stderr || '').trim() || _('exit code %d').format(res.code));
		}).catch(function(e) {
			ui.addNotification(null, E('p', _('"%s %s" failed: %s').format(INIT, action, e.message)), 'error');
		}).then(L.bind(this.refresh, this));
	},

	button(text, style, action) {
		return E('button', {
			'class': 'btn cbi-button cbi-button-' + style,
			'click': ui.createHandlerFn(this, action ? 'handleAction' : 'refresh', action),
			'disabled': action ? ro : null
		}, text);
	},

	ports(st) {
		const n = st.cpus.length;

		return table(
			[ _('Port'), _('Driver'), _('Link'), _('Queues RX/TX'), _('Steering'), _('RPS'), _('XPS'), _('IRQ') ],
			st.ports.map(function(p) {
				const rps = maskCpus(p.rps);

				return [
					p.name,
					p.driver,
					p.link == 'up' ? _('%s Mb/s').format(p.speed) : _('Down'),
					'%d / %d'.format(p.rxq, p.txq),
					rps.length ? (p.rss ? _('RSS + RPS') : _('RPS')) : (p.rss ? _('RSS') : _('Off')),
					cpuText(rps, n),
					p.txq > 1 ? cpuText(maskCpus(p.xps), n) : _('n/a'),
					cpuText(irqCpus(p), n)
				];
			}));
	},

	cpus(st) {
		const rps = {}, irq = {}, mixed = st.cpus.some(c => !c.fast);

		st.ports.forEach(function(p) {
			maskCpus(p.rps).forEach(c => rps[c] = true);
			irqCpus(p).forEach(c => irq[c] = true);
		});

		return table(
			[ _('CPU'), _('Type'), _('Max'), _('Governor'), _('RPS'), _('IRQ') ],
			st.cpus.map(c => [
				'CPU ' + c.id,
				mixed ? (c.fast ? _('Fast') : _('Efficiency')) : '-',
				c.mhz ? _('%s GHz').format((c.mhz / 1000).toFixed(2)) : '-',
				c.governor || '-',
				dot(rps[c.id]),
				dot(irq[c.id])
			]));
	},

	body(st) {
		if (!st)
			return E('div', { 'class': 'alert-message warning' },
				_('Could not read the status from %s.').format(CALL));

		const flow = FLOW[st.flow] || FLOW.off;

		return [
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fill,minmax(10em,1fr));gap:.6em' }, [
				tile(_('Tuning'), label(st.applied, _('Applied'), _('Not applied'))),
				tile(_('Start at boot'), label(st.boot, _('Enabled'), _('Disabled'))),
				tile(_('CPU governor'), st.governor || _('Not available')),
				tile(_('Packet steering'), STEER[st.packet_steering] || _('On')),
				tile(_('irqbalance'), st.irqbalance),
				tile(_('Flow offloading'), flow[0])
			]),
			flow[1] ? E('div', { 'class': 'cbi-section-descr', 'style': 'margin-top:.5em' }, _('Flow offloading: %s').format(flow[1])) : '',
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.4em;margin:1em 0 1.5em' }, [
				this.button(st.applied ? _('Re-apply') : _('Apply'), 'apply', 'start'),
				this.button(_('Restore'), 'reset', 'stop'),
				st.boot
					? this.button(_('Disable at boot'), 'negative', 'disable')
					: this.button(_('Enable at boot'), 'positive', 'enable'),
				this.button(_('Refresh'), 'action')
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('Ports')),
				st.ports.length ? this.ports(st) : E('em', _('No physical Ethernet ports found.'))
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', _('CPUs')),
				this.cpus(st)
			])
		];
	},

	render(st) {
		return E([], [
			update.banner(),
			E('h2', 'nettune'),
			E('div', { 'class': 'cbi-map-descr' },
				_('Spreads packet and interrupt load over the CPU cores. Apply uses the Tuning tab. Restore undoes it; disable at boot too to keep it off.')),
			E('div', { 'id': 'nettune' }, this.body(st))
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
