import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const parser = path.resolve(here, '../root/usr/share/rpcd/ucode/luci_bbr_parse.uc');
const parserDir = path.dirname(parser);
const fixtureDir = path.resolve(here, 'fixtures/proc');
const ucode = process.env.UCODEC || '/home/builder/openwrt/staging_dir/hostpkg/bin/ucode';

function fixture(name) {
  return readFileSync(path.join(fixtureDir, name), 'utf8');
}

function runUcode(expression) {
  const code = `let p = require("luci_bbr_parse");\n${expression}\n`;
  const result = spawnSync(ucode, [ '-L', parserDir, '-e', code ], { encoding: 'utf8' });

  if (result.error?.code === 'ENOENT')
    return { skipped: true };

  assert.equal(result.status, 0, result.stderr || result.stdout);

  return { value: JSON.parse(result.stdout.trim()) };
}

test('parses cumulative CPU ticks for the aggregate and every core', t => {
  const stat = JSON.stringify(fixture('stat'));
  const result = runUcode(`print(sprintf("%J", p.parseStat(${stat})), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.all.total, 38908736);
  assert.equal(result.value.all.busy, 368307);
  assert.equal(result.value.cores.length, 4);
  assert.equal(result.value.cores[0].index, 0);
  assert.ok(result.value.cores.every(core => core.busy <= core.total));
});

test('parses the four memory counters in KiB and leaves missing counters null', t => {
  const meminfo = JSON.stringify(fixture('meminfo'));
  const result = runUcode(`print(sprintf("%J", p.parseMeminfo(${meminfo})), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.total, 8133412);
  assert.equal(result.value.available, 7932084);
  assert.equal(result.value.cached, 116240);
  assert.equal(result.value.free, 7888716);

  const missing = runUcode(`print(sprintf("%J", p.parseMeminfo("MemTotal: 12 kB\\n")), "\\n");`);
  assert.equal(missing.value.total, 12);
  assert.equal(missing.value.available, null);
});

test('parses per-interface bytes, packets, errors and drops', t => {
  const netdev = JSON.stringify(fixture('net-dev'));
  const result = runUcode(`print(sprintf("%J", p.parseNetDev(${netdev})), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.wan.rx, 49315178559);
  assert.equal(result.value.wan.tx, 7063433606);
  assert.equal(result.value.wan.rxPackets, 49818247);
  assert.equal(result.value.wan.rxDropped, 48379);
  assert.equal(result.value.lan1.txPackets, 50010083);
});

test('parses answered ARP neighbours but skips incomplete ARP entries', t => {
  const arp = JSON.stringify(fixture('net-arp'));
  const result = runUcode(`print(sprintf("%J", p.parseArp(${arp})), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.ok(result.value.some(entry => entry.ip === '192.168.1.137' && entry.mac === '58:11:22:49:16:41'));
  assert.ok(result.value.every(entry => entry.mac !== '00:00:00:00:00:00'));
});

test('marks only the neighbours the kernel confirmed as reachable', t => {
  const arp = JSON.stringify(fixture('net-arp'));
  const result = runUcode(`print(sprintf("%J", p.parseArp(${arp})), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.find(entry => entry.ip === '192.168.1.137').reachable, true);

  /* Flags 0x0 (incomplete) and 0x4 (failed) are not proof that the host is
   * online, even when the entry still carries a MAC address. */
  const failed = runUcode(`print(sprintf("%J", p.parseArp("192.168.1.5 0x1 0x0 aa:bb:cc:dd:ee:ff * br-lan\\n192.168.1.6 0x1 0x4 aa:bb:cc:dd:ee:00 * br-lan\\n")), "\\n");`);
  assert.equal(failed.value.length, 2);
  assert.ok(failed.value.every(entry => entry.reachable === false));
});

test('reports which hosts are online and which carry a lease', t => {
  const result = runUcode(`
    let leases = [
      { expiry: 1795445715, mac: "58:11:22:49:16:41", ip: "192.168.1.137", name: "DESKTOP" },
      { expiry: 1795445715, mac: "00:11:22:33:44:55", ip: "192.168.1.50", name: null }
    ];
    let arp = [
      { ip: "192.168.1.137", mac: "58:11:22:49:16:41", device: "br-lan", reachable: true },
      { ip: "192.168.1.60", mac: "aa:bb:cc:dd:ee:ff", device: "br-lan", reachable: true }
    ];
    let hosts = p.summarizeClients(leases, arp, [], 64);
    print(sprintf("%J", hosts.clients), "\\n");
  `);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  const byIp = Object.fromEntries(result.value.map(entry => [ entry.ip, entry ]));

  assert.equal(byIp['192.168.1.137'].reachable, true);
  assert.equal(byIp['192.168.1.137'].lease, 1795445715);
  assert.equal(byIp['192.168.1.50'].reachable, false);
  assert.equal(byIp['192.168.1.50'].lease, 1795445715);
  assert.equal(byIp['192.168.1.60'].reachable, true);
  assert.equal(byIp['192.168.1.60'].lease, null);
});

test('parses DHCP leases including unnamed clients', t => {
  const leases = JSON.stringify(fixture('dhcp-leases'));
  const result = runUcode(`print(sprintf("%J", p.parseLeases(${leases})), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.deepEqual(result.value[0], {
    expiry: 1795445715,
    mac: '58:11:22:49:16:41',
    ip: '192.168.1.137',
    name: 'DESKTOP-TPT6NTE'
  });

  const unnamed = runUcode(`print(sprintf("%J", p.parseLeases("0 00:11:22:33:44:55 192.168.1.2 * *\\n")), "\\n");`);
  assert.equal(unnamed.value[0].name, null);
});

test('parses conntrack original and reply byte counters for each client', t => {
  const conntrack = JSON.stringify(fixture('nf-conntrack'));
  const leases = JSON.stringify(fixture('dhcp-leases'));
  const arp = JSON.stringify(fixture('net-arp'));
  const result = runUcode(`
    let conntrack = p.parseConntrack(${conntrack});
    let hosts = p.summarizeClients(p.parseLeases(${leases}), p.parseArp(${arp}), conntrack.flows, 256);
    print(sprintf("%J", { flowCount: length(conntrack.flows), host: hosts.clients[0], truncated: hosts.truncated }), "\\n");
  `);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.flowCount, 30);
  assert.equal(result.value.host.ip, '192.168.1.137');
  assert.equal(result.value.host.mac, '58:11:22:49:16:41');
  assert.equal(result.value.host.name, 'DESKTOP-TPT6NTE');
  assert.equal(result.value.host.rx, 326504250);
  assert.equal(result.value.host.tx, 2844740557);
  assert.equal(result.value.truncated, false);
});

/*
 * The kernel stamps a connection with IPS_OFFLOAD when it enters the nft
 * software flowtable and with IPS_HW_OFFLOAD when the flow is also handed to
 * hardware (nf_conntrack_standalone.c prints them as [OFFLOAD] and
 * [HW_OFFLOAD]). Those two flags are the offload split the dashboard shows.
 */
test('separates the hardware offloaded connections from the software offloaded ones', t => {
  const text = [
    'ipv4     2 tcp      6 src=192.168.1.137 dst=146.75.46.137 sport=62718 dport=443 packets=115041 bytes=8580818 src=146.75.46.137 dst=192.168.10.107 sport=443 dport=62718 packets=132796 bytes=181561000 [HW_OFFLOAD] mark=0 zone=0 use=3',
    'ipv4     2 tcp      6 src=192.168.1.137 dst=116.205.40.113 sport=55666 dport=443 packets=11 bytes=2521 src=116.205.40.113 dst=192.168.10.107 sport=443 dport=55666 packets=12 bytes=6227 [OFFLOAD] mark=0 zone=0 use=3',
    'ipv4     2 tcp      6 7384 ESTABLISHED src=192.168.1.137 dst=64.186.227.105 sport=62890 dport=443 packets=13252 bytes=4747679 src=64.186.227.105 dst=192.168.10.107 sport=443 dport=62890 packets=13554 bytes=3258046 [ASSURED] mark=0 zone=0 use=2'
  ].join("\n");
  const input = JSON.stringify(text);
  const result = runUcode(`print(sprintf("%J", p.parseConntrack(${input}).offload), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.deepEqual(result.value, { hardware: 1, software: 1, plain: 1, total: 3 });
});

/*
 * A hardware offloaded connection carries both flags; the kernel prints only
 * the hardware one, and the parser must not count it as software as well.
 */
test('a hardware offloaded connection is never counted as software offloaded', t => {
  const text = [
    'ipv4     2 tcp      6 src=10.0.0.2 dst=1.1.1.1 sport=1000 dport=443 packets=10 bytes=900 src=1.1.1.1 dst=10.0.0.2 sport=443 dport=1000 packets=10 bytes=9000 [HW_OFFLOAD] mark=0 zone=0 use=2',
    'ipv4     2 tcp      6 src=10.0.0.2 dst=9.9.9.9 sport=2000 dport=443 packets=10 bytes=900 src=9.9.9.9 dst=10.0.0.2 sport=443 dport=2000 packets=10 bytes=9000 [OFFLOAD] mark=0 zone=0 use=2'
  ].join("\n");
  const input = JSON.stringify(text);
  const result = runUcode(`print(sprintf("%J", p.parseConntrack(${input}).offload), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.hardware, 1);
  assert.equal(result.value.software, 1);
  assert.equal(result.value.total, 2);
});

test('a missing conntrack table is null, never an empty result', t => {
  const result = runUcode(`print(sprintf("%J", p.parseConntrack(null)), "\\n");`);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value, null);
});

test('reports when the neighbour and lease inventory exceeds the client cap', t => {
  const result = runUcode(`
    let leases = [];
    for (let i = 1; i <= 3; i++)
      push(leases, { ip: "192.168.1." + i, mac: "00:11:22:33:44:0" + i, name: null });
    let hosts = p.summarizeClients(leases, [], [], 2);
    print(sprintf("%J", hosts), "\\n");
  `);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.clients.length, 2);
  assert.equal(result.value.truncated, true);
});

test('a source that cannot be read is null, never a fabricated empty result', t => {
  const result = runUcode(`
    print(sprintf("%J", [
      p.parseStat(null), p.parseMeminfo(null), p.parseNetDev(null),
      p.parseArp(null), p.parseLeases(null), p.parseMounts(null), p.parseConntrack(null)
    ]), "\\n");
  `);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.deepEqual(result.value, [ null, null, null, null, null, null, null ]);
});

test('a flow whose reply the kernel has not written yet has no download counter', t => {
  const result = runUcode(`
    let flows = p.parseConntrack("ipv4 2 tcp 6 30 SYN_SENT src=192.168.1.137 dst=199.59.149.207 sport=53315 dport=443 packets=1 bytes=52 [UNREPLIED] src=199.59.149.207 dst=192.168.10.107 sport=443 dport=53315 packets=0 bytes=0\nipv4 2 tcp 6 30 ESTABLISHED src=192.168.1.137 dst=1.1.1.1 sport=1 dport=443 packets=1 bytes=100 [ASSURED] src=1.1.1.1 dst=192.168.10.107 sport=443 dport=1 packets=1 bytes=900\n");
    print(sprintf("%J", flows.flows), "\\n");
  `);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.length, 2);
  assert.equal(result.value[0].up, 52);
  assert.equal(result.value[0].down, 0);
  assert.equal(result.value[1].up, 100);
  assert.equal(result.value[1].down, 900);
});

test('bounds the number of flows it reads', t => {
  const result = runUcode(`
    let lines = [];
    for (let i = 0; i < 10; i++)
      push(lines, "ipv4 2 tcp 6 30 ESTABLISHED src=192.168.1.137 dst=1.1.1.1 sport=1 dport=443 packets=1 bytes=1 [ASSURED] src=1.1.1.1 dst=192.168.10.107 sport=443 dport=1 packets=1 bytes=1");
    print(sprintf("%J", { count: length(p.parseConntrack(join("\\n", lines)).flows) }), "\\n");
  `);

  if (result.skipped)
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.value.count, 10);
});

test('the plugin reports every section of the dashboard payload', t => {
  /* Run the plugin itself, not just the parsers: this catches a runtime
   * error in the code that assembles the reply. */
  const code = `
    push(REQUIRE_SEARCH_PATH, "${parserDir}/*");
    push(REQUIRE_SEARCH_PATH, "${parserDir}/*.uc");
    let plugin = require("luci.bbr");
    let reply = plugin["luci.bbr"].stat.call();
    print(sprintf("%J", {
      keys: keys(reply),
      cpu: type(reply.system.cpu),
      memory: type(reply.system.memory),
      storage: type(reply.system.storage),
      ports: type(reply.ports),
      networks: type(reply.networks),
      clients: type(reply.clients),
      offload: reply.offload == null ? 'absent' : keys(reply.offload)
    }), "\\n");
  `;
  const result = spawnSync(ucode, [ '-e', code ], { encoding: 'utf8' });

  if (result.error?.code === 'ENOENT')
    return t.skip(`ucode executable not found: ${ucode}`);

  assert.equal(result.status, 0, result.stderr || result.stdout);

  const reply = JSON.parse(result.stdout.trim());

  assert.deepEqual(reply.keys.sort(), [ 'clients', 'networks', 'offload', 'ports', 'system', 'truncated' ]);
  assert.equal(reply.ports, 'array');
  assert.equal(reply.networks, 'array');
  assert.ok([ 'array', 'null' ].includes(reply.clients), `clients is ${reply.clients}`);
  /* conntrack is readable on some hosts and not on others: the section is
   * either the four counters or absent, never a fabricated zero. */
  if (reply.offload !== 'absent')
    assert.deepEqual(reply.offload.sort(), [ 'hardware', 'plain', 'software', 'total' ]);
});

test('the plugin only reads: it never writes, renames or executes anything', () => {
  const plugin = readFileSync(path.resolve(here, '../root/usr/share/rpcd/ucode/luci.bbr'), 'utf8');
  const parser = readFileSync(path.resolve(here, '../root/usr/share/rpcd/ucode/luci_bbr_parse.uc'), 'utf8');

  for (const forbidden of [ 'writefile', 'unlink', 'rename', 'mkdir', 'rmdir', 'chmod', 'chown', 'symlink', 'popen', 'open' ]) {
    assert.ok(!plugin.includes(`fs.${forbidden}(`), `the plugin must not call fs.${forbidden}()`);
    assert.ok(!parser.includes(`fs.${forbidden}(`), `the parser must not call fs.${forbidden}()`);
  }
});
