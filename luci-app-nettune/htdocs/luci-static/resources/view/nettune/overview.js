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
	software: [ _('Software'), _('Offloaded connections still use the steering set here.') ],
	hardware: [ _('Hardware'), _('Offloaded connections bypass the CPU, so steering only affects the rest.') ]
};

function label(ok, yes, no) {
	return E('span', { 'class': 'label ' + (ok ? 'success' : 'warning') }, ok ? yes : no);
}

// green dot for yes, red for no; the title keeps it readable without colour
function dot(ok) {
	return E('span', { 'title': ok ? _('Yes') : _('No'), 'style': 'color:' + (ok ? '#2ea043' : '#e5534b') }, '●');
}

function tile(title, body) {
	return E('div', { 'class': 'ifacebox', 'style': 'margin:0 .7em .7em 0;min-width:11em' }, [
		// no ifacebox-head: its fixed light background stays white on dark themes
		E('div', { 'style': 'padding:.3em .8em;border-bottom:1px solid var(--border-color-high, rgba(128,128,128,.4));opacity:.8' }, title),
		E('div', { 'class': 'ifacebox-body', 'style': 'padding:.6em' }, body)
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
			[ _('Port'), _('Driver'), _('Link'), _('Queues (RX/TX)'), _('Receive steering'), _('RPS CPUs'), _('XPS CPUs'), _('Interrupt CPUs') ],
			st.ports.map(function(p) {
				const rps = maskCpus(p.rps);

				return [
					p.name,
					p.driver,
					p.link == 'up' ? _('%s Mb/s').format(p.speed) : _('Down'),
					'%d / %d'.format(p.rxq, p.txq),
					rps.length ? (p.rss ? _('Hardware (RSS) + software (RPS)') : _('Software (RPS)'))
						: (p.rss ? _('Hardware (RSS)') : _('Off')),
					cpuText(rps, n),
					p.txq > 1 ? cpuText(maskCpus(p.xps), n) : _('n/a (one queue)'),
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
			[ _('CPU'), _('Type'), _('Top speed'), _('Governor'), _('Receive steering'), _('NIC interrupts') ],
			st.cpus.map(c => [
				'CPU ' + c.id,
				mixed ? (c.fast ? _('Fast core') : _('Efficiency core')) : '-',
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
			E('div', { 'style': 'display:flex;flex-wrap:wrap' }, [
				tile(_('Tuning'), label(st.applied, _('Applied'), _('Not applied'))),
				tile(_('Start at boot'), label(st.boot, _('Enabled'), _('Disabled'))),
				tile(_('CPU governor'), st.governor || _('Not available')),
				tile(_('OpenWrt packet steering'), STEER[st.packet_steering] || _('On')),
				tile(_('irqbalance'), st.irqbalance),
				tile(_('Flow offloading'), flow[0])
			]),
			flow[1] ? E('div', { 'class': 'cbi-section-descr' }, _('Flow offloading: %s').format(flow[1])) : '',
			E('div', { 'style': 'margin:.5em 0 1.5em' }, [
				this.button(st.applied ? _('Re-apply') : _('Apply'), 'apply', 'start'), ' ',
				this.button(_('Restore'), 'reset', 'stop'), ' ',
				st.boot
					? this.button(_('Disable at boot'), 'negative', 'disable')
					: this.button(_('Enable at boot'), 'positive', 'enable'), ' ',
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
		const note = E('div');

		// GitHub is asked after the page is up, so a slow or missing connection never holds it
		update.auto().then(u => dom.content(note, update.notice(u)));

		return E([], [
			note,
			E('h2', 'nettune'),
			E('div', { 'class': 'cbi-map-descr' },
				_('nettune tunes how this router handles network traffic: which CPU cores process packets and take the network ports\' interrupts, how fast the cores run, and a few port and connection settings.')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Apply uses what is chosen on the Tuning tab. Restore puts back what Apply changed; disable start at boot as well if it should stay that way after a reboot.')),
			E('div', { 'id': 'nettune' }, this.body(st))
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
