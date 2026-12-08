const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const { invCmd, parseInv, svcCmd, winKillCmd, etimeSec, CAP_UNIX, PROC_UNIX, SVC_UNIX, START_UNIX, PKG_UNIX, APPS_UNIX, DEV_UNIX } = require('./inventory');

test('etimeSec', () => {
  assert.strictEqual(etimeSec('03:04'), 184);
  assert.strictEqual(etimeSec('02:03:04'), 7384);
  assert.strictEqual(etimeSec('1-02:03:04'), 86400 + 7384);
  assert.strictEqual(etimeSec('junk'), null);
});

test('capacity: Linux df -PT', () => {
  const r = parseInv('capacity', false, [
    'CORES 4', 'CPU Intel(R) Xeon(R) CPU E5-2676 v3 @ 2.40GHz', 'MEM 8221470720', 'SWAP 0',
    'DFT /dev/root      ext4  30298176 9876543 20405249  33% /',
    'DFT /dev/nvme1n1p1 xfs  104806400  1048576 103757824   2% /data/my disk',
    'DFT tmpfs          tmpfs   100      0      100   0% /run',
  ].join('\n'));
  assert.deepStrictEqual(r.summary.map(x => x.v), ['Intel(R) Xeon(R) CPU E5-2676 v3 @ 2.40GHz', 4, 8221470720, 0]);
  assert.strictEqual(r.rows.length, 2); // tmpfs dropped
  assert.deepStrictEqual(r.rows[0], { mount: '/', fs: '/dev/root', type: 'ext4', total: 30298176 * 1024, used: 9876543 * 1024, free: 20405249 * 1024, pct: 33 });
  assert.strictEqual(r.rows[1].mount, '/data/my disk');
});

test('capacity: macOS df + mount types', () => {
  const r = parseInv('capacity', false, [
    'CORES 10', 'CPU Apple M1 Pro', 'MEM 17179869184', 'SWAP 1073741824',
    'MNT /dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
    'MNT devfs on /dev (devfs, local, nobrowse)',
    'MNT map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)',
    'DF /dev/disk3s1s1   482797652 10342036 269203372     4%    /',
    'DF devfs                  205      205         0   100%    /dev',
    'DF map auto_home            0        0         0   100%    /System/Volumes/Data/home',
  ].join('\n'));
  assert.strictEqual(r.rows.length, 1);
  assert.strictEqual(r.rows[0].type, 'apfs');
  assert.strictEqual(r.summary[3].v, 1073741824);
});

test('capacity: Windows JSON (one disk = bare object)', () => {
  const r = parseInv('capacity', true, '{"cpu":"Intel Xeon ","cores":2,"mem":4294967296,"swap":0,"disks":{"mount":"C:\\\\","fs":"OS","type":"NTFS · Local","total":1000,"free":250}}');
  assert.strictEqual(r.summary[0].v, 'Intel Xeon');
  assert.strictEqual(r.summary[3].v, null);
  assert.deepStrictEqual(r.rows, [{ mount: 'C:\\', fs: 'OS', type: 'NTFS · Local', total: 1000, used: 750, free: 250, pct: 75 }]);
  assert.deepStrictEqual(parseInv('capacity', true, '').rows, []);
});

test('processes: ps and Windows JSON', () => {
  const u = parseInv('processes', false, '    1 root       0.0  0.1  11264 3-01:02:03 /sbin/init splash\n 4242 www-data  12.5  2.0 204800    05:00 nginx: worker process\n');
  assert.deepStrictEqual(u.rows[1], { pid: 4242, user: 'www-data', cpu: 12.5, mem: 2, rss: 204800 * 1024, age: 300, cmd: 'nginx: worker process', name: 'nginx' });
  assert.strictEqual(u.rows[0].name, 'init');
  const m = parseInv('processes', false, '  9 me 1.0 1.0 100 01:00 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=gpu\n 2 root 0 0 0 01:00 [kworker/0:1]\n');
  assert.deepStrictEqual(m.rows.map(r => r.name), ['Google Chrome', 'kworker/0:1']);
  assert.strictEqual(u.summary[0].v, 2);
  const w = parseInv('processes', true, '\uFEFF[{"pid":0,"cpu":99,"cmd":"System Idle Process"},{"pid":4,"user":null,"cpu":0.5,"mem":0,"rss":4096,"age":3600,"cmd":"System"}]');
  assert.strictEqual(w.rows.length, 1); // idle process dropped
  assert.deepStrictEqual(w.rows[0], { pid: 4, user: '', cpu: 0.5, mem: 0, rss: 4096, age: 3600, cmd: 'System', name: 'System' });
  assert.match(invCmd('processes', true), /^powershell .* -EncodedCommand [A-Za-z0-9+/=]+$/);
  assert.throws(() => invCmd('nope', false), /Unknown inventory section/);
});

test('services: systemd, SysV, Windows', () => {
  const sd = parseInv('services', false, [
    'SU ssh.service       loaded    active   running OpenBSD Secure Shell server',
    'SU nginx.service     loaded    failed   failed  A high performance web server',
    'SU foo.service       not-found inactive dead    foo.service',
    'SF ssh.service enabled enabled',
    'SF nginx.service enabled enabled',
    'SF rsync.service disabled enabled',
    'SF getty@.service enabled enabled',
  ].join('\n'));
  assert.deepStrictEqual(sd.rows.map(r => [r.name, r.state, r.startup]), [['ssh', 'running', 'enabled'], ['nginx', 'failed', 'enabled'], ['rsync', 'dead', 'disabled']]);
  assert.deepStrictEqual(sd.summary.map(x => x.v), [3, 1, 1]);
  const sv = parseInv('services', false, 'SV  [ + ]  cron\nSV  [ - ]  apache2\nSV  [ ? ]  hwclock.sh\n');
  assert.deepStrictEqual(sv.rows, [{ name: 'cron', state: 'running' }, { name: 'apache2', state: 'stopped' }, { name: 'hwclock.sh', state: 'unknown' }]);
  const mac = parseInv('services', false, 'LS \tservices = {\nLS \t\t   52625      - \tcom.jamf.daemon\nLS \t\t       0   (pe) \tcom.apple.kmh\nLS \t}\nLU -\t0\tcom.apple.progressd\n');
  assert.deepStrictEqual(mac.rows.map(r => [r.name, r.state, r.domain]), [['com.jamf.daemon', 'running', 'system'], ['com.apple.kmh', 'stopped', 'system'], ['com.apple.progressd', 'stopped', 'user']]);
  const w = parseInv('services', true, '[{"name":"Spooler","desc":"Print Spooler","state":"Stopped","account":"LocalSystem","pid":0,"startup":"Auto"},{"name":"W32Time","desc":"Windows Time","state":"Running","account":"NT AUTHORITY\\\\LocalService","pid":812,"startup":"Manual"}]');
  assert.deepStrictEqual(w.summary.map(x => x.v), [2, 1, 1]);
  assert.strictEqual(w.rows[0].pid, null);
});

test('startup: Linux sources and Windows JSON', () => {
  const r = parseInv('startup', false, [
    'SD ssh.service', 'SD apt-daily.timer', 'SS ExecStart={ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -D ; ignore_errors=no }', 'SS Id=ssh.service', 'SS ', 'SS Id=apt-daily.timer', 'RC /etc/rc.local',
    'XF /etc/xdg/autostart/nm-applet.desktop', 'XN Network', 'XE nm-applet', 'XH 1',
    'CRON user:@reboot /home/me/start.sh --quiet',
    'CRON /etc/cron.d/agent:@reboot root /opt/agent/run',
  ].join('\n'));
  assert.deepStrictEqual(r.rows.map(x => [x.name, x.type, x.when]), [
    ['ssh', 'systemd service', 'at boot'], ['apt-daily.timer', 'systemd timer', 'on schedule'], ['rc.local', 'rc.local script', 'at boot'],
    ['Network', 'Desktop autostart', 'hidden (off)'], ['start.sh', 'cron @reboot', 'at boot'], ['run', 'cron @reboot', 'at boot']]);
  assert.strictEqual(r.rows[0].cmd, '/usr/sbin/sshd -D'); // ExecStart printed before Id
  assert.strictEqual(r.rows[1].cmd, '');
  assert.deepStrictEqual([r.rows[4].cmd, r.rows[4].user, r.rows[5].user, r.rows[5].loc], ['/home/me/start.sh --quiet', 'this user', 'root', '/etc/cron.d/agent']);
  assert.deepStrictEqual(r.summary.map(x => x.v), [6, 4, 0]);
  const m = parseInv('startup', false, 'PLF /Users/me/Library/LaunchAgents/x.plist\nPLL com.x.agent\nPLP \nPLA ["/opt/x","-d"]\nPLR \nPLK {"SuccessfulExit":false}\n');
  assert.deepStrictEqual(m.rows, [{ name: 'com.x.agent', type: 'Launch agent', when: 'at login', cmd: '/opt/x -d', loc: '/Users/me/Library/LaunchAgents/x.plist', user: 'this user' }]);
  const w = parseInv('startup', true, '{"name":"Agent","type":"Scheduled task","when":"at boot, at login","cmd":"C:\\\\a.exe","loc":"\\\\","user":"SYSTEM"}');
  assert.deepStrictEqual(w.summary.map(x => x.v), [1, 1, 1]);
});

test('packages: Linux managers, macOS, Windows', () => {
  const r = parseInv('packages', false, [
    'DP ii \tbash\t5.2-1\tamd64\t1800\tGNU Bourne Again SHell',
    'DP rc \told-pkg\t1.0\tamd64\t10\tremoved, config left',
    'RP gpg-pubkey\t1-2\t(none)\t0\tkey', 'RP nginx\t1.24-1.el9\tx86_64\t1234\tweb server',
    'AP musl-1.2.4-r2', 'PM linux 6.9.1',
    'SN core22   20240111  1122  latest/stable  canonical**  base', 'SN code 1.90 160 latest/stable vscode** classic',
    'FP org.gimp.GIMP\t2.10\tx86_64', 'BF wget 1.24.5', 'BC iterm2 3.5.0', 'PK com.apple.pkg.Core',
  ].join('\n'));
  assert.deepStrictEqual(r.rows.map(x => [x.name, x.version, x.source]), [
    ['bash', '5.2-1', 'dpkg'], ['nginx', '1.24-1.el9', 'rpm'], ['musl', '1.2.4-r2', 'apk'], ['linux', '6.9.1', 'pacman'],
    ['core22', '20240111', 'snap'], ['code', '1.90', 'snap'], ['org.gimp.GIMP', '2.10', 'flatpak'], ['wget', '1.24.5', 'brew'],
    ['iterm2', '3.5.0', 'brew cask'], ['com.apple.pkg.Core', '', 'pkgutil']]);
  assert.strictEqual(r.rows[0].size, 1800 * 1024);
  assert.strictEqual(r.summary[0].v, 10);
  const w = parseInv('packages', true, '[{"name":"7-Zip","version":"23.01","vendor":"Igor Pavlov","date":"20240105","size":5242880,"source":"installer","sys":false},'
    + '{"name":"7-Zip","version":"23.01","vendor":"Igor Pavlov","date":"20240105","size":5242880,"source":"installer","sys":false},'
    + '{"name":"VC Runtime","version":"14","source":"installer","sys":true},{"name":"KB5034439","vendor":"Security Update","date":"20240112","source":"update","sys":false}]');
  assert.deepStrictEqual(w.rows.map(x => [x.name, x.date, x.source]), [['7-Zip', '2024-01-05', 'installer'], ['VC Runtime', '', 'installer, system'], ['KB5034439', '2024-01-12', 'update']]);
  assert.deepStrictEqual(w.summary.map(x => x.label + '=' + x.v), ['Packages=3', 'installer=2', 'update=1']);
});

test('apps: base packages removed, extras kept', () => {
  const d = parseInv('apps', false, [
    'DM bash\t5.2\tshell\trequired', 'DM curl\t8.5\tURL tool\toptional', 'DM nginx\t1.24\tweb\toptional', 'IB curl',
    'SN core22 20240111 1122 latest/stable canonical** base', 'SN code 1.90 160 latest/stable vscode** classic',
    'OP /opt/cybereason/', 'UL kubectl',
  ].join('\n'));
  assert.deepStrictEqual(d.rows.map(x => [x.name, x.source]), [['nginx', 'apt (manual)'], ['code', 'snap'], ['cybereason', '/opt'], ['kubectl', '/usr/local/bin']]);
  const rh = parseInv('apps', false, 'DN grub2-tools\t2.12\tboot\t1700000000\nDN htop\t3.3\tviewer\t1710000000\nDN acl\t2.3\tacl\t1700001000\nT0 1700000000\nHB     Install grub2-tools-1:2.12-1.el10.x86_64   @anaconda\n');
  assert.deepStrictEqual(rh.rows.map(x => [x.name, x.date]), [['htop', '2024-03-09']]); // grub2: installer; acl: within the image hour
  assert.deepStrictEqual(parseInv('apps', false, 'DM linux-generic\t6.1\tk\toptional\nDM ubuntu-server\t1\tm\toptional\n').rows, []);
  const m = parseInv('apps', false, 'MA /Applications/Safari.app\nMI com.apple.Safari\nMV 17\nMA /Applications/Claude.app\nMI com.anthropic.claude\nMV 1.0\nMS 1\nBL wget\n');
  assert.deepStrictEqual(m.rows.map(x => [x.name, x.source, x.version]), [['Claude', 'App Store', '1.0'], ['wget', 'brew', '']]);
  const w = parseInv('apps', true, '[{"name":"Microsoft Visual C++ 2019 X64 Minimum Runtime - 14.28","source":"installer"},{"name":"7-Zip","version":"23.01","vendor":"Igor Pavlov","date":"20240105","source":"installer"}]');
  assert.deepStrictEqual(w.rows[0], { name: '7-Zip', version: '23.01', vendor: 'Igor Pavlov', date: '2024-01-05', loc: '', source: 'installer' });
});

test('devices: Linux sysfs / lspci / input / lsblk, macOS JSON, Windows', () => {
  const r = parseInv('devices', false, [
    'USB 1d6b:0002\tLinux Foundation\txHCI Host Controller\t09\t480', 'USB 046d:c52b\tLogitech\tUSB Receiver\t00\t12',
    'PCI 00:02.0 "VGA compatible controller" "Intel Corporation" "HD Graphics 620" -r02 "Lenovo" "ThinkPad"',
    'IN I: Bus=0011 Vendor=0001 Product=0001 Version=ab41', 'IN N: Name="AT Translated Set 2 keyboard"', 'IN H: Handlers=sysrq kbd leds event0', 'IN ',
    'IN I: Bus=0011 Vendor=0002 Product=0013 Version=0006', 'IN N: Name="VirtualPS/2 VMware VMMouse"', 'IN H: Handlers=mouse0 event1', 'IN ',
    'BLK NAME="sda" SIZE="21474836480" TYPE="disk" MODEL="Virtual disk    " TRAN="spi" VENDOR="VMware  "',
    'BLK NAME="sr0" SIZE="1073741312" TYPE="rom" MODEL="VMware SATA CD00" TRAN="sata" VENDOR="NECVMWar"',
    'NET ens160\t00:50:56:aa:bb:cc\tup\tvmxnet3',
  ].join('\n'));
  assert.deepStrictEqual(r.rows.map(x => [x.type, x.name]), [
    ['USB hub', 'xHCI Host Controller'], ['USB', 'USB Receiver'], ['PCI', 'HD Graphics 620'], ['Keyboard', 'AT Translated Set 2 keyboard'],
    ['Mouse / pointer', 'VirtualPS/2 VMware VMMouse'], ['Disk', 'Virtual disk'], ['CD/DVD', 'VMware SATA CD00'], ['Network card', 'ens160']]);
  assert.deepStrictEqual([r.rows[1].detail, r.rows[2].detail, r.rows[3].id, r.rows[5].detail, r.rows[7].status], ['12 Mb/s', 'VGA compatible controller', '0001:0001', '21.5 GB · spi', 'up']);
  assert.strictEqual(parseInv('devices', false, 'PCX 0000:00:03.0\t0x8086\t0x100e\t0x020000\n').rows[0].detail, 'Network controller');
  const m = parseInv('devices', false, 'SPJSON\n' + JSON.stringify({
    SPUSBHostDataType: [{ _name: 'USB31Bus', _items: [{ _name: 'USB Receiver', USBDeviceKeyVendorName: 'Logitech', USBDeviceKeyVendorID: '0x046d', USBDeviceKeyProductID: '0xc534' }] }],
    SPBluetoothDataType: [{ device_connected: [{ 'Magic Keyboard': { device_address: 'AA:BB', device_minorType: 'Keyboard' } }], device_not_connected: [{ Headset: {} }] }],
    SPDisplaysDataType: [{ _name: 'Apple M5', spdisplays_vendor: 'sppci_vendor_Apple', spdisplays_ndrvs: [{ _name: 'Color LCD', spdisplays_main: 'spdisplays_yes' }] }],
  }));
  assert.deepStrictEqual(m.rows.map(x => [x.type, x.name, x.vendor, x.id, x.status]), [
    ['USB', 'USB Receiver', 'Logitech', '0x046d:0xc534', ''], ['Bluetooth', 'Magic Keyboard', '', 'AA:BB', 'connected'], ['Bluetooth', 'Headset', '', '', 'paired'],
    ['GPU', 'Apple M5', 'Apple', '', ''], ['Display', 'Color LCD', '', '', 'main']]);
  const w = parseInv('devices', true, '[{"name":"HID Keyboard Device","type":"Keyboard","vendor":"(Standard keyboards)","id":"HID\\\\VID_0E0F","status":"OK"},'
    + '{"name":"Generic Bus","type":"System"},{"name":"vmxnet3 Ethernet Adapter","type":"Net"}]');
  assert.deepStrictEqual(w.summary.map(x => x.label + '=' + x.v), ['Devices=2', 'Keyboard=1', 'Network card=1']);
});

test('counter tiles carry filters that match their counts', () => {
  const check = r => {
    for (const x of r.summary.filter(x => x.q)) {
      const n = r.rows.filter(row => x.q.every(([k, re]) => new RegExp(re, 'i').test(String(row[k] ?? '')))).length;
      assert.strictEqual(n, x.v, `${x.label}: filter finds ${n}, counter says ${x.v}`);
    }
    assert.ok(r.summary[0].all);
  };
  check(parseInv('packages', true, '[{"name":"a","source":"installer"},{"name":"b","source":"installer (this user)"},{"name":"c","source":"installer","sys":true},{"name":"KB1","source":"update"}]'));
  check(parseInv('apps', true, '[{"name":"a","source":"installer"},{"name":"b","source":"installer (this user)"},{"name":"c","source":"Microsoft Store"}]'));
  check(parseInv('services', true, '[{"name":"a","state":"Running","startup":"Auto"},{"name":"b","state":"Stopped","startup":"Auto (delayed)"},{"name":"c","state":"Stopped","startup":"Manual"}]'));
  check(parseInv('services', false, 'SU a.service loaded active running A\nSU b.service loaded failed failed B\nSF c.service disabled\n'));
  check(parseInv('startup', false, 'SD a.service\nSD b.timer\nCRON user:@reboot /x\n'));
  check(parseInv('devices', false, 'USB 1:2\tv\tp\t09\t480\nUSB 3:4\tv\tq\t00\t12\nNET eth0\tm\tup\td\n'));
  check(parseInv('packages', false, 'DP ii \tbash\t5\tamd64\t1\ts\nSN code 1 2 latest/stable x classic\n'));
});

test('service and kill commands: built per OS, unsafe input refused', () => {
  assert.strictEqual(svcCmd('linux', 'nginx', 'stop'), 'if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then systemctl stop nginx.service; else service nginx stop; fi');
  assert.match(svcCmd('linux', 'apt-daily.timer', 'start'), /systemctl start apt-daily\.timer;/);
  assert.strictEqual(svcCmd('macos', 'com.x.agent', 'restart', 'user'), 'launchctl kickstart -k gui/$(id -u)/com.x.agent');
  assert.strictEqual(svcCmd('macos', 'com.x.daemon', 'stop', 'system'), 'launchctl kill SIGTERM system/com.x.daemon');
  const ps = svcCmd('windows', 'W32Time', 'stop'), b64 = ps.split(' ').pop();
  assert.strictEqual(Buffer.from(b64, 'base64').toString('utf16le'), "Stop-Service -Name 'W32Time' -Force -ErrorAction Stop");
  for (const bad of ['a;b', '$(reboot)', 'x y', '', '../x']) assert.throws(() => svcCmd('linux', bad, 'stop'), /Invalid service name/);
  assert.throws(() => svcCmd('linux', 'nginx', 'disable'), /Unknown service action/);
  assert.match(Buffer.from(winKillCmd(1234, true).split(' ').pop(), 'base64').toString('utf16le'), /^Stop-Process -Id 1234 -Force -ErrorAction Stop$/);
  for (const bad of [0, 4, -1, '12;x', 1.5]) assert.throws(() => winKillCmd(bad), /Refusing/);
});

test('devices: serial numbers', () => {
  const l = parseInv('devices', false, 'USB 0781:5581\tSanDisk\tUltra\t00\t480\t4C530001\nUSB 1d6b:0002\tLinux\tHub\t09\t480\t0000:00:14.0\n'
    + 'BLK NAME="sda" SIZE="1" TYPE="disk" MODEL="SSD" TRAN="sata" VENDOR="ATA" SERIAL="S3Z9NB0K"\nSYS VMware, Inc.\tVMware7,1\tVMware-56 4d\n');
  assert.deepStrictEqual(l.rows.map(x => [x.type, x.serial]), [['USB', '4C530001'], ['USB hub', '0000:00:14.0'], ['Disk', 'S3Z9NB0K'], ['Computer', 'VMware-56 4d']]);
  const w = parseInv('devices', true, '[{"name":"Ultra","type":"DiskDrive","id":"USBSTOR\\\\DISK","serial":"  4C53  "},'
    + '{"name":"Stick","type":"USB","id":"USB\\\\VID_0781&PID_5581\\\\4C530001"},{"name":"Rx","type":"USB","id":"USB\\\\VID_046D&PID_C534\\\\5&2A1B&0&2"},'
    + '{"name":"Model","type":"ThisComputer","vendor":"VMware","serial":"Not Provided"}]');
  assert.deepStrictEqual(w.rows.map(x => [x.type, x.serial]), [['Disk', '4C53'], ['USB', '4C530001'], ['USB', ''], ['Computer', '']]);
  const m = parseInv('devices', false, 'SPJSON\n' + JSON.stringify({ SPHardwareDataType: [{ machine_name: 'MacBook Pro', serial_number: 'D4H' }],
    SPUSBHostDataType: [{ _name: 'Bus', _items: [{ _name: 'Hub', USBDeviceKeySerialNumber: 'Not Provided' }] }] }));
  assert.deepStrictEqual(m.rows.map(x => [x.type, x.name, x.serial]), [['Computer', 'MacBook Pro', 'D4H'], ['USB hub', 'Hub', '']]);
});

test('unix commands run on this machine', { skip: process.platform === 'win32' && 'needs a Unix shell' }, () => {
  const cap = parseInv('capacity', false, execFileSync('sh', ['-c', CAP_UNIX]).toString());
  assert.ok(cap.summary[1].v > 0 && cap.summary[2].v > 0, 'cores and memory');
  assert.ok(cap.rows.some(r => r.mount === '/'), 'root mount');
  const pr = parseInv('processes', false, execFileSync('sh', ['-c', PROC_UNIX]).toString());
  assert.ok(pr.rows.length > 5 && pr.rows.every(p => p.pid >= 0 && p.cmd));
  assert.ok(parseInv('services', false, execFileSync('sh', ['-c', SVC_UNIX]).toString()).rows.length > 0, 'services');
  parseInv('startup', false, execFileSync('sh', ['-c', START_UNIX]).toString()); // runs and parses (may be empty)
  parseInv('devices', false, execFileSync('sh', ['-c', DEV_UNIX]).toString());
});
