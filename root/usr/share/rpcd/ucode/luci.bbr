/* Read-only rpcd data source for the BBR dashboard. */
'use strict';

const fs = require('fs');

/*
 * rpcd evaluates its plugins with "/" as the working directory, so the
 * default "./*.uc" require entry never reaches the parser next to this file.
 * Add this script's own directory to the search path first.
 */
push(REQUIRE_SEARCH_PATH, '/usr/share/rpcd/ucode/*.uc');

const parse = require('luci_bbr_parse');

const ROOT = '/sys/class/net';
const MAX_PORTS = 256;
const MAX_CLIENTS = 256;

function read(path, limit) {
	try {
		return fs.readfile(path, limit);
	}
	catch (e) {
		return null;
	}
}

function readNumber(path) {
	let value = read(path);

	if (value == null)
		return null;

	value = int(trim(value));

	/* int() yields NaN for anything that is not a number. */
	return value != value ? null : value;
}

/*
 * The physical ports of the device and the virtual interfaces that carry a
 * network.
 *
 * A port is a network device with a device symlink in sysfs (a real NIC) and
 * without a DSA directory (a DSA switch's master/conduit port is a real NIC
 * too, but not an end-user port). Every port reports its own counters.
 *
 * The virtual interfaces (the bridges and the uplink device) report the
 * counters of the whole network they carry, which is what the topology shows
 * on the device-to-network edges.
 */
function portData(netdev) {
	let ports = [];
	let networks = [];
	let masters = {};
	let truncated = false;
	let names = fs.lsdir(ROOT) || [];

	sort(names);

	for (let name in names) {
		let base = `${ROOT}/${name}`;

		if (!fs.access(`${base}/device`) || fs.access(`${base}/dsa`))
			continue;

		if (length(ports) >= MAX_PORTS) {
			truncated = true;
			break;
		}

		let counters = netdev != null ? netdev[name] : null;
		let speed = readNumber(`${base}/speed`);
		let master = fs.readlink(`${base}/master`);
		let masterName = master != null ? fs.basename(master) : null;
		let state = read(`${base}/operstate`);

		push(ports, {
			name,
			state: state != null ? trim(state) : null,
			master: masterName,
			speed: speed != null && speed > 0 ? speed : null,
			rx: counters ? counters.rx : null,
			tx: counters ? counters.tx : null,
			rxPackets: counters ? counters.rxPackets : null,
			txPackets: counters ? counters.txPackets : null,
			rxErrors: counters ? counters.rxErrors : null,
			txErrors: counters ? counters.txErrors : null,
			rxDropped: counters ? counters.rxDropped : null,
			txDropped: counters ? counters.txDropped : null
		});

		if (masterName)
			masters[masterName] = true;
	}

	/*
	 * Every interface that is not the loopback carries a network: the
	 * bridges, the uplink and the ports themselves. The topology looks the
	 * device of an interface up by name, so the caller picks the ones it
	 * needs; the uplink is no master of any port and would otherwise be
	 * missing.
	 */
	let virtual = {};

	if (netdev != null) {
		for (let name in keys(netdev)) {
			if (name == 'lo')
				continue;

			virtual[name] = true;
		}
	}

	let virtualNames = keys(virtual);

	sort(virtualNames);

	for (let name in virtualNames) {
		let counters = netdev != null ? netdev[name] : null;

		if (!counters)
			continue;

		push(networks, {
			name,
			rx: counters.rx,
			tx: counters.tx,
			rxPackets: counters.rxPackets,
			txPackets: counters.txPackets
		});
	}

	return { ports, networks, truncated };
}

function cpuTemperature() {
	let zones = fs.lsdir('/sys/class/thermal') || [];

	sort(zones);

	for (let zone in zones) {
		if (substr(zone, 0, 12) != 'thermal_zone')
			continue;

		let base = `/sys/class/thermal/${zone}`;
		let raw = readNumber(`${base}/temp`);

		if (raw == null)
			continue;

		return {
			type: trim(read(`${base}/type`) || zone),
			celsius: raw / 1000
		};
	}

	return null;
}

function storageData() {
	let mounts = parse.parseMounts(read('/proc/mounts'));

	if (mounts == null)
		return [];

	let result = [];
	let seen = {};

	/* The root filesystem is reported first, the RAM disk after it. */
	for (let wanted in [ '/', '/tmp' ]) {
		for (let mount in mounts) {
			if (mount.mount != wanted)
				continue;

			if (seen[mount.mount])
				continue;

			seen[mount.mount] = true;

			let stats;

			try {
				stats = fs.statvfs(mount.mount);
			}
			catch (e) {
				stats = null;
			}

			push(result, {
				mount: mount.mount,
				fstype: mount.fstype,
				used: stats != null ? (stats.totalsize - stats.freesize) / 1024 : null,
				total: stats != null ? stats.totalsize / 1024 : null
			});
		}
	}

	return result;
}

/*
 * The hosts of the local networks and their traffic. The neighbour table and
 * the lease file give the hosts, the connection tracking table the bytes
 * they moved. A source that cannot be read leaves its part empty instead of
 * reporting zeroes.
 */
function clientData(conntrack) {
	let arp = parse.parseArp(read('/proc/net/arp', 65536));
	let leases = parse.parseLeases(read('/tmp/dhcp.leases', 65536));

	if (arp == null && leases == null && conntrack == null)
		return { clients: null, truncated: false };

	let flows = conntrack != null ? conntrack.flows : [];
	let summary = parse.summarizeClients(leases || [], arp || [], flows, MAX_CLIENTS);

	return {
		clients: summary.clients,
		truncated: summary.truncated || (conntrack != null && conntrack.truncated)
	};
}

function status() {
	let stat = parse.parseStat(read('/proc/stat'));
	let netdev = parse.parseNetDev(read('/proc/net/dev'));
	let ports = portData(netdev);
	/*
	 * /proc/net/nf_conntrack is read on a two-second polling interval. Bound
	 * the read so a very large table cannot create a giant allocation; if it
	 * reaches this limit parseConntrack marks the sample truncated. The same
	 * sample feeds the client traffic and the offload split.
	 */
	let conntrack = parse.parseConntrack(read('/proc/net/nf_conntrack', 1048576));
	let clients = clientData(conntrack);

	return {
		system: {
			cpu: stat,
			temperature: cpuTemperature(),
			memory: parse.parseMeminfo(read('/proc/meminfo')),
			storage: storageData()
		},
		ports: ports.ports,
		networks: ports.networks,
		clients: clients.clients,
		/*
		 * How many connections the kernel runs through the hardware offload
		 * engine, how many through the software flowtable and how many it
		 * does not offload at all (IPS_HW_OFFLOAD / IPS_OFFLOAD in
		 * /proc/net/nf_conntrack). Empty when conntrack cannot be read.
		 */
		offload: conntrack != null ? conntrack.offload : null,
		truncated: { ports: ports.truncated, clients: clients.truncated }
	};
}

return {
	'luci.bbr': {
		stat: {
			call: function() {
				return status();
			}
		}
	}
};
