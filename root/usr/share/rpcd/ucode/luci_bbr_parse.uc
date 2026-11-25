// luci-theme-bbr: pure parsers for the bbr dashboard.
//
// Everything in this file takes text and returns data: no file is read and
// no device is touched, so the node test suite can feed it captured fixtures
// through the host ucode interpreter. The rpcd plugin (luci-bbr.uc) reads
// the real files and passes their contents in.
//
// The patterns are POSIX extended regular expressions: ucode's matcher does
// not know the perl shorthands (\w, \s inside a bracket expression).

/*
 * /proc/stat: cumulative CPU ticks. "cpu" is the sum of every core, "cpuN"
 * one core each. Idle time is idle + iowait; every other field is busy time.
 */
function parseStat(text) {
	if (text == null)
		return null;

	let all = null;
	let cores = [];

	for (let line in split(text, '\n')) {
		let m = match(line, /^cpu([0-9]*)[[:space:]]+(.+)$/);

		if (!m || m[2] == null)
			continue;

		let ticks = [];

		for (let value in split(trim(m[2]), /[[:space:]]+/))
			push(ticks, int(value));

		if (!length(ticks))
			continue;

		let total = 0;

		for (let value in ticks)
			total += value;

		let idle = (ticks[3] != null ? ticks[3] : 0) + (ticks[4] != null ? ticks[4] : 0);
		let entry = { busy: total - idle, total };

		if (m[1] == '') {
			all = entry;
		}
		else {
			entry.index = int(m[1]);
			push(cores, entry);
		}
	}

	sort(cores, (a, b) => a.index - b.index);

	return { all, cores };
}

/*
 * /proc/meminfo: the four counters the memory panel shows, in KiB. A missing
 * key stays null instead of pretending to be zero.
 */
function parseMeminfo(text) {
	if (text == null)
		return null;

	let values = {};

	for (let line in split(text, '\n')) {
		let m = match(line, /^([A-Za-z_()]+):[[:space:]]+([0-9]+)[[:space:]]*kB/);

		if (m)
			values[m[1]] = int(m[2]);
	}

	return {
		total: values.MemTotal != null ? values.MemTotal : null,
		available: values.MemAvailable != null ? values.MemAvailable : null,
		cached: values.Cached != null ? values.Cached : null,
		free: values.MemFree != null ? values.MemFree : null
	};
}

/*
 * /proc/net/dev: one line per interface with the receive and transmit
 * counters the kernel keeps. Returns { <name>: { rx, tx, ... } }.
 */
function parseNetDev(text) {
	if (text == null)
		return null;

	let counters = {};

	for (let line in split(text, '\n')) {
		let m = match(line, /^[[:space:]]*([A-Za-z0-9_.-]+):[[:space:]]*(.+)$/);

		if (!m)
			continue;

		if (m[1] == 'face' || m[1] == 'Inter-|')
			continue;

		let f = split(trim(m[2]), /[[:space:]]+/);

		if (length(f) < 16)
			continue;

		counters[m[1]] = {
			rx: int(f[0]),
			rxPackets: int(f[1]),
			rxErrors: int(f[2]),
			rxDropped: int(f[3]),
			tx: int(f[8]),
			txPackets: int(f[9]),
			txErrors: int(f[10]),
			txDropped: int(f[11])
		};
	}

	return counters;
}

/* /proc/net/arp: the IPv4 neighbours that answered, without empty MACs. */
/*
 * /proc/net/arp: one neighbour per line. The flags tell the state of the
 * entry; 0x2 is the only value that proves the host answered a probe
 * recently. Incomplete (0x0) and failed (0x4) entries carry no such proof
 * but still identify a device, so they are kept and marked unreachable.
 */
function parseArp(text) {
	if (text == null)
		return null;

	let entries = [];

	for (let line in split(text, '\n')) {
		let m = match(line, /^[[:space:]]*([[:digit:].]+)[[:space:]]+[^[:space:]]+[[:space:]]+(0x[[:xdigit:]]+)[[:space:]]+([[:xdigit:]:]+)[[:space:]]+[^[:space:]]+[[:space:]]+([^[:space:]]+)/);

		if (!m || m[3] == '00:00:00:00:00:00')
			continue;

		push(entries, {
			ip: m[1],
			mac: m[3],
			device: m[4],
			reachable: m[2] == '0x2'
		});
	}

	return entries;
}

/*
 * /tmp/dhcp.leases: "<expiry> <mac> <ip> <hostname> <client id>" per line.
 * dnsmasq writes "*" for a host without a name.
 */
function parseLeases(text) {
	if (text == null)
		return null;

	let entries = [];

	for (let line in split(text, '\n')) {
		let f = split(trim(line), /[[:space:]]+/);

		if (length(f) < 4)
			continue;

		push(entries, {
			expiry: int(f[0]),
			mac: f[1],
			ip: f[2],
			name: (f[3] != '*' && f[3] != '') ? f[3] : null
		});
	}

	return entries;
}

/*
 * /proc/net/nf_conntrack: each line is one flow with two address tuples, the
 * original direction first and the reply second, each with its own byte
 * counter. The fields are read by walking the words of the line, because the
 * tuples are separated by flags whose order the kernel decides.
 */
const MAX_FLOWS = 4096;

function parseConntrack(text) {
	if (text == null)
		return null;

	let flows = [];
	let offload = { hardware: 0, software: 0, plain: 0, total: 0 };
	let truncated = false;

	for (let line in split(text, '\n')) {
		if (!(line = trim(line)))
			continue;

		/*
		 * The offload flags are counted for every line, even the ones past
		 * the flow cap: the offload split must not depend on how many client
		 * flows are kept. The kernel prints the hardware flag instead of the
		 * software one for a flow it handed to the hardware engine, so the
		 * hardware flag is checked first.
		 */
		offload.total++;

		if (index(line, '[HW_OFFLOAD]') >= 0)
			offload.hardware++;
		else if (index(line, '[OFFLOAD]') >= 0)
			offload.software++;
		else
			offload.plain++;

		if (length(flows) >= MAX_FLOWS) {
			truncated = true;
			continue;
		}

		let tuples = [];
		let current = null;

		for (let word in split(line, /[[:space:]]+/)) {
			if (substr(word, 0, 4) == 'src=') {
				if (current != null)
					push(tuples, current);

				if (length(tuples) >= 2)
					break;

				current = { src: substr(word, 4), dst: null, bytes: null };

				continue;
			}

			if (current == null)
				continue;

			if (substr(word, 0, 4) == 'dst=')
				current.dst = substr(word, 4);
			else if (substr(word, 0, 6) == 'bytes=')
				current.bytes = int(substr(word, 6));
		}

		if (current != null && length(tuples) < 2)
			push(tuples, current);

		if (!length(tuples) || tuples[0].dst == null || tuples[0].bytes == null)
			continue;

		push(flows, {
			src: tuples[0].src,
			dst: tuples[0].dst,
			up: tuples[0].bytes,
			/* A flow whose reply tuple the kernel has not written yet has no
			 * download counter; it must not be reported as zero. */
			down: length(tuples) > 1 && tuples[1].bytes != null ? tuples[1].bytes : null
		});
	}

	return { flows, truncated, offload };
}

/* Sort key for IPv4 addresses; an address that is not IPv4 sorts last. */
let ipNumber = function(ip) {
	let m = match(ip, /^([0-9]+)\.([0-9]+)\.([0-9]+)\.([0-9]+)$/);

	if (!m)
		return 9007199254740991;

	return int(m[1]) * 16777216 + int(m[2]) * 65536 + int(m[3]) * 256 + int(m[4]);
};

/*
 * Attribute every flow to the clients it involves (see the design's section
 * on client traffic).
 *
 * A flow whose original source is a client is that client's upload, and its
 * reply is the same client's download. A flow between two clients counts
 * once in each direction. An inbound flow (the client only appears in the
 * reply tuple because the original destination is the router) is counted
 * from the reply.
 */
function summarizeClients(leases, arp, flows, limit) {
	let clients = {};
	let order = [];

	function ensure(ip, mac, name) {
		if (clients[ip] == null) {
			clients[ip] = { mac: mac || null, ip, name: name || null, rx: 0, tx: 0, reachable: false, lease: null };
			push(order, ip);
		}
		else {
			if (!clients[ip].mac && mac)
				clients[ip].mac = mac;

			if (!clients[ip].name && name)
				clients[ip].name = name;
		}
	}

	for (let lease in leases) {
		ensure(lease.ip, lease.mac, lease.name);
		clients[lease.ip].lease = lease.expiry;
	}

	for (let entry in arp) {
		ensure(entry.ip, entry.mac, null);
		clients[entry.ip].reachable = clients[entry.ip].reachable || entry.reachable === true;
	}

	function add(ip, key, bytes) {
		if (clients[ip] != null && bytes > 0)
			clients[ip][key] += bytes;
	}

	for (let flow in flows) {
		if (clients[flow.src] != null) {
			add(flow.src, 'tx', flow.up);
			add(flow.src, 'rx', flow.down);
		}

		if (clients[flow.dst] != null) {
			add(flow.dst, 'rx', flow.up);
			add(flow.dst, 'tx', flow.down);
		}
	}

	let result = [];
	let truncated = false;

	for (let ip in order) {
		if (length(result) >= limit) {
			truncated = true;
			break;
		}

		push(result, clients[ip]);
	}

	sort(result, (a, b) => {
		let na = ipNumber(a.ip);
		let nb = ipNumber(b.ip);

		return na - nb;
	});

	return { clients: result, truncated };
}

/*
 * /proc/mounts: the mount points and their filesystem types.
 */
function parseMounts(text) {
	if (text == null)
		return null;

	let mounts = [];

	for (let line in split(text, '\n')) {
		let f = split(trim(line), /[[:space:]]+/);

		if (length(f) < 3)
			continue;

		push(mounts, { source: f[0], mount: f[1], fstype: f[2] });
	}

	return mounts;
}

return {
	parseStat,
	parseMeminfo,
	parseNetDev,
	parseArp,
	parseLeases,
	parseConntrack,
	parseMounts,
	summarizeClients,
	ipNumber
};
