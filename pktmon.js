// Sniffer on Windows servers: the built-in pktmon.exe records to a file, which is converted and sent when the capture stops.
// (pktmon has no binary live output.) Pure functions, no I/O; main.js runs the scripts. See sniffer.js for Linux and macOS.
const { psCommand } = require('./winlogs');

const MARK = { on: '##ET-ON##', data: '##ET-DATA##', end: '##ET-END##' };
const PRE = `$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
trap{[Console]::Error.WriteLine($_.Exception.Message);exit 1}
$d=Join-Path $env:TEMP 'eranterm-sniffer'
`;
const FILTER_HELP = 'On Windows a filter can use: port 443, tcp port 80, udp port 53, host 10.0.0.5, net 10.0.0.0/24, tcp, udp, icmp, icmp6, arp, tcp syn. Join them with "and" / "or"; "not" and parentheses are not supported.';

// tcpdump-like text -> the arguments of one `pktmon filter add` per "or" part. Only checked words get out of here.
function toFilters(text) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return [];
  const bad = () => { throw new Error(FILTER_HELP); };
  const list = t.split(/\s+or\s+|\s*\|\|\s*/).map(part => {
    let proto = '', flags = [], link = '';
    const ports = [], ips = [], setProto = p => { if (proto && proto !== p) bad(); proto = p; };
    for (const c of part.split(/\s+and\s+|\s*&&\s*/)) {
      let m;
      if ((m = c.match(/^(?:(tcp|udp)\s+)?port\s+(\d{1,5})$/)) && Number(m[2]) <= 65535) { if (m[1]) setProto(m[1].toUpperCase()); ports.push(m[2]); }
      else if ((m = c.match(/^(?:host|net)\s+([0-9a-f:.]+(?:\/\d{1,3})?)$/)) && require('node:net').isIP(m[1].split('/')[0])) ips.push(m[1]);
      else if ((m = c.match(/^tcp((?:\s+(?:fin|syn|rst|psh|ack|urg))+)$/))) { setProto('TCP'); flags = m[1].trim().toUpperCase().split(/\s+/); }
      else if ((m = c.match(/^(tcp|udp|icmp|icmp6)$/))) setProto(c === 'icmp6' ? 'ICMPv6' : c.toUpperCase());
      else if ((m = c.match(/^(arp|ip|ip6)$/)) && !link) link = { arp: 'ARP', ip: 'IPv4', ip6: 'IPv6' }[c];
      else bad();
    }
    if (ports.length > 2 || ips.length > 2) bad();
    return [...(link ? ['-d', link] : []), ...(proto ? ['-t', proto, ...flags] : []), ...(ips.length ? ['-i', ...ips] : []), ...(ports.length ? ['-p', ...ports] : [])];
  });
  if (list.length > 32) throw new Error('pktmon takes up to 32 "or" parts in a filter.');
  return list;
}

const PROBE_CMD = psCommand(PRE + `if(Get-Command pktmon.exe -ErrorAction SilentlyContinue){'PKTMON'}
if(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){'ADMIN'}`);
const NO_PKTMON = 'This Windows version has no pktmon, which the Sniffer uses. It comes with Windows 10 version 2004, Windows Server 2022 and newer.';
const NO_ADMIN = 'Capturing on Windows needs an administrator: connect as a user in the Administrators group.';
const probeProblem = out => (!/^PKTMON\r?$/m.test(out) ? NO_PKTMON : !/^ADMIN\r?$/m.test(out) ? NO_ADMIN : '');

// pktmon is one system-wide recorder that outlives the program that started it, so this script stays until the end:
// it stops on Stop (stopCmd), after `seconds`, or when the connection is gone (stdin closes; a failed write would not
// tell, .NET ignores it), and always cleans up. What a killed script left is cleared by the next capture. Names are relative: no path needs quoting.
// Newer pktmon takes --capture / etl2pcap, older ones --etw / pcapng: the second form is tried when the first fails.
function recordCmd(filters, { mb = 100, seconds = 660 } = {}) {
  const add = filters.map(f => `P filter add ${f.join(" ")};C`).join('\n');
  const cmd = psCommand(PRE + `function P{$ErrorActionPreference='Continue';$script:o=(& pktmon.exe @args 2>&1|Out-String).Trim();$script:x=$LASTEXITCODE}
function C{if($x){throw "pktmon: $o"}}
function W($s){[Console]::Out.WriteLine($s);[Console]::Out.Flush()}
if(Test-Path $d){
$q=Get-Content "$d\\pid" -ErrorAction SilentlyContinue
if($q -and (Get-Process -Id $q -ErrorAction SilentlyContinue|?{$_.Name -like 'powershell*'})){throw 'Another EranTerm capture is running on this server.'}
P stop;Remove-Item $d -Recurse -Force
}else{[void](& logman.exe query PktMon -ets 2>$null);if($LASTEXITCODE -eq 0){throw 'pktmon is already recording on this server. Stop it first: pktmon stop'}}
[void](mkdir $d);Set-Location $d
try{
$PID|Set-Content pid
P filter remove
${add}
P start --capture --comp nics --pkt-size 0 --file-name c.etl --file-size ${mb}
if($x -or !(Test-Path c.etl)){P start --etw -p 0 -f c.etl -s ${mb};C}
$t=[Console]::OpenStandardInput().ReadAsync((New-Object byte[] 9),0,9)
$g=!$t.Wait(300)
W "${MARK.on} $env:SSH_CONNECTION"
$e=(Get-Date).AddSeconds(${seconds})
while(!(Test-Path stop) -and (Get-Date) -lt $e -and !($g -and $t.IsCompleted)){Start-Sleep -Milliseconds 500;W '.'}
P stop
if(!($g -and $t.IsCompleted) -and (Get-Content stop -ErrorAction SilentlyContinue) -ne 'drop'){
P etl2pcap c.etl --out c.pcapng
if(!(Test-Path c.pcapng)){P pcapng c.etl -o c.pcapng}
if(!(Test-Path c.pcapng)){throw "NO_PCAPNG $o"}
W '${MARK.data}'
$f=(Get-Item c.pcapng).OpenRead();$b=New-Object byte[] 49152
while(($n=$f.Read($b,0,49152)) -gt 0){W ([Convert]::ToBase64String($b,0,$n))}
$f.Close()
W '${MARK.end}'}
}finally{if($f){$f.Close()};P stop;P filter remove;Set-Location $env:TEMP;Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue}`);
  if (cmd.length > 8000) throw new Error('This filter is too long for a Windows server.'); // cmd.exe takes 8191 characters
  return cmd;
}
// drop: the capture was thrown away, so don't convert and send it.
const stopCmd = drop => psCommand(PRE + `if(Test-Path $d){Set-Content "$d\\stop" '${drop ? 'drop' : 'stop'}'}`);

// stderr of recordCmd -> what to tell the user.
function winError(text) {
  const t = String(text).replace(/#< CLIXML[\s\S]*/, '').trim();
  if (/NO_PCAPNG/.test(t)) return 'This Windows version records packets but can\'t convert them to a capture file. That needs Windows 10 version 2004, Windows Server 2022 or newer.';
  return t;
}

// The script's output, as it arrives -> { ssh } once recording, then the capture file in pieces.
class WinFeed {
  constructor() { this.rest = ''; this.ssh = null; this.sending = false; this.ended = false; }
  push(text) { // -> [Buffer]
    const lines = (this.rest + text).split('\n'), out = [];
    this.rest = lines.pop();
    for (const l of lines.map(x => x.trim())) {
      if (l.startsWith(MARK.on)) this.ssh = l.slice(MARK.on.length).trim();
      else if (l === MARK.data) this.sending = true;
      else if (l === MARK.end) { this.sending = false; this.ended = true; }
      else if (this.sending && l) out.push(Buffer.from(l, 'base64'));
    }
    return out;
  }
}

// ---------- pcapng in, pcap out ----------
class PcapngReader {
  constructor() { this.rest = Buffer.alloc(0); this.le = true; this.ifs = []; }
  push(chunk) { // -> [{ ts (seconds), len, link, data }]
    const b = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk, out = [];
    const u32 = o => (this.le ? b.readUInt32LE(o) : b.readUInt32BE(o)), u16 = o => (this.le ? b.readUInt16LE(o) : b.readUInt16BE(o));
    let at = 0;
    while (b.length - at >= 12) {
      const section = b.readUInt32BE(at) === 0x0a0d0d0a;
      if (section) { this.le = b.readUInt32LE(at + 8) === 0x1a2b3c4d; this.ifs = []; }
      else if (!this.seen) throw new Error('The server sent something other than a packet capture.');
      this.seen = true;
      const type = u32(at), size = u32(at + 4);
      if (size < 12 || size % 4 || size > 0x1000000) throw new Error('The packet capture is damaged.');
      if (b.length - at < size) break;
      const end = at + size - 4;
      if (type === 1) {
        let tick = 1e-6;
        for (let o = at + 16; o + 4 <= end;) { // options: only the clock resolution matters
          const code = u16(o), len = u16(o + 2);
          if (!code) break;
          if (code === 9 && len) { const v = b[o + 4]; tick = v & 128 ? 2 ** -(v & 127) : 10 ** -v; }
          o += 4 + len + (-len & 3);
        }
        this.ifs.push({ link: u16(at + 8), tick });
      } else if (type === 6 && size >= 32) {
        const i = this.ifs[u32(at + 8)], cap = u32(at + 20);
        if (!i || at + 28 + cap > end) throw new Error('The packet capture is damaged.');
        out.push({ ts: (u32(at + 12) * 2 ** 32 + u32(at + 16)) * i.tick, len: u32(at + 24), link: i.link, data: b.subarray(at + 28, at + 28 + cap) });
      }
      at += size;
    }
    this.rest = Buffer.from(b.subarray(at));
    return out;
  }
}
function pcapHeader(link) {
  const h = Buffer.alloc(24);
  h.writeUInt32LE(0xa1b2c3d4, 0); h.writeUInt16LE(2, 4); h.writeUInt16LE(4, 6); h.writeUInt32LE(262144, 16); h.writeUInt32LE(link, 20);
  return h;
}
function pcapRecord({ ts, len, data }) {
  const r = Buffer.alloc(16), s = Math.floor(ts);
  r.writeUInt32LE(s >>> 0, 0); r.writeUInt32LE(Math.min(999999, Math.round((ts - s) * 1e6)), 4); r.writeUInt32LE(data.length, 8); r.writeUInt32LE(Math.max(len, data.length), 12);
  return Buffer.concat([r, data]);
}
// pktmon can log one packet at several adapters (teams, virtual switches): the same bytes within a millisecond are one packet.
function deduper() {
  let recent = [];
  return p => {
    recent = recent.filter(x => Math.abs(p.ts - x.ts) < 0.001);
    if (recent.some(x => x.data.equals(p.data))) return false;
    recent.push(p);
    return true;
  };
}
// Is this decoded packet part of EranTerm's own SSH connection? ssh: the server's %SSH_CONNECTION%.
function ownPacket(ssh) {
  const [a = '', ap, b = '', bp] = String(ssh || '').split(/\s+/), join = (ip, port) => (ip.includes(':') ? `[${ip.replace(/%.*/, '')}]:${port}` : `${ip}:${port}`);
  if (!bp) return () => false;
  const x = join(a, ap), y = join(b, bp);
  return r => (r.src === x && r.dst === y) || (r.src === y && r.dst === x);
}

module.exports = { toFilters, PROBE_CMD, probeProblem, recordCmd, stopCmd, winError, WinFeed, PcapngReader, pcapHeader, pcapRecord, deduper, ownPacket, MARK };
