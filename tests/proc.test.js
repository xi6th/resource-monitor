// Run with: gjs -m tests/proc.test.js
import * as P from '../lib/proc.js';

let failed = 0;
const eq = (name, actual, expected) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        print(`ok   ${name}`);
    } else {
        failed++;
        print(`FAIL ${name}\n  got      ${a}\n  expected ${e}`);
    }
};

const stat1 = 'cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 50 0 50 350 50 0 0 0 0 0\ncpu1 50 0 50 350 50 0 0 0 0 0\nintr 1\n';
const stat2 = 'cpu  200 0 200 750 150 0 0 0 0 0\ncpu0 100 0 100 375 75 0 0 0 0 0\ncpu1 100 0 100 375 75 0 0 0 0 0\n';
const a = P.parseCpuStat(stat1);
const b = P.parseCpuStat(stat2);
eq('cpu cores counted', a.cores.length, 2);
eq('cpu aggregate', a.total, {idle: 800, total: 1000});
// delta total = 1300-1000 = 300, delta idle = 900-800 = 100 -> 200/300
eq('cpu usage', Math.round(P.cpuUsage(a.total, b.total) * 1000), 667);
eq('cpu usage zero delta', P.cpuUsage(a.total, a.total), 0);

const mem = P.parseMeminfo(
    'MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 400 kB\nCached: 200 kB\nSReclaimable: 50 kB\nSwapTotal: 200 kB\nSwapFree: 150 kB\n');
eq('mem used', mem.used, 600 * 1024);
eq('mem cached', mem.cached, 250 * 1024);
eq('swap used', mem.swapUsed, 50 * 1024);

const net = 'Inter-|   Receive |  Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n' +
    '    lo: 10 1 0 0 0 0 0 0 10 1 0 0 0 0 0 0\n  wlo1: 1000 5 0 0 0 0 0 0 400 3 0 0 0 0 0 0\ndocker0: 5 1 0 0 0 0 0 0 7 1 0 0 0 0 0 0\n';
const n = P.parseNetDev(net, name => name === 'wlo1');
eq('net filtered', [n.rx, n.tx, n.ifaces], [1000, 400, ['wlo1']]);
eq('net all', P.parseNetDev(net).rx, 1015);

eq('loadavg', P.parseLoadavg('0.52 0.40 0.31 1/800 1234\n'), [0.52, 0.4, 0.31]);
eq('uptime', P.parseUptime('12345.67 999.0\n'), 12345.67);

const mounts = '/dev/nvme0n1p2 / ext4 rw 0 0\n/dev/nvme0n1p1 /boot/efi vfat rw 0 0\n' +
    '/dev/nvme0n1p2 /var/lib/docker ext4 rw 0 0\n/dev/sda1 /mnt/My\\040Disk btrfs rw 0 0\n' +
    '/dev/sda1 /mnt/sub btrfs rw 0 0\ntmpfs /run tmpfs rw 0 0\n';
eq('mounts', P.parseMounts(mounts), ['/', '/mnt/My Disk']);

eq('cpu name', P.shortCpuName('model name\t: Intel(R) Core(TM) i7-10750H CPU @ 2.60GHz\n'), 'Intel Core i7-10750H');
eq('cpu name amd', P.shortCpuName('model name\t: AMD Ryzen 7 5800X 8-Core Processor\n'), 'AMD Ryzen 7 5800X');

eq('bytes', P.formatBytes(8.2 * 1024 ** 3), '8.2 GB');
eq('bytes small', P.formatBytes(512), '512 B');
eq('bytes large', P.formatBytes(250 * 1024 ** 3), '250 GB');
eq('rate', P.formatRate(1.5 * 1024 * 1024), '1.50 MB/s');
eq('rate short', P.formatRate(12.3 * 1024, true), '12.3K');
eq('rate zero', P.formatRate(0), '0 B/s');
eq('duration', [P.formatDuration(59), P.formatDuration(3700), P.formatDuration(200000)], ['0m', '1h 1m', '2d 7h']);
eq('percent', [P.percent(0.236), P.percent(2), P.percent(-1)], ['24%', '100%', '0%']);

if (failed)
    imports.system.exit(1);
print('all passed');
