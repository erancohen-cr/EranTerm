// Docker module: list a server's containers over SSH (no agent). `docker ps` / `docker stats` print one JSON object
// per line with --format "{{json .}}"; double quotes so the same command works in sh, cmd.exe and PowerShell.
const PS_CMD = 'docker ps -a --format "{{json .}}"';
const STATS_CMD = 'docker stats --no-stream --format "{{json .}}"';
// Non-interactive SSH shells often miss the usual install dirs (macOS Docker Desktop, Homebrew, snap).
const UNIX_PATH = 'PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/snap/bin:/usr/sbin:/sbin"; '; // snap installs docker in /snap/bin
const dockerCmd = (cmd, win) => (win ? cmd : UNIX_PATH + cmd);

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/; // docker's own rule for container names
const jsonLines = out => String(out).split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

// "0.0.0.0:8080->80/tcp, :::8080->80/tcp, 443/tcp" -> "8080→80/tcp, 443/tcp" (the IPv6 twin of a mapping is dropped).
function shortPorts(ports) {
  const seen = new Set();
  for (const p of String(ports || '').split(/,\s*/).filter(Boolean)) {
    const m = p.match(/^(?:.*:)?(\d+(?:-\d+)?)->(\S+)$/);
    seen.add(m ? `${m[1]}→${m[2]}` : p.trim());
  }
  return [...seen].join(', ');
}

// Health from the status text: "Up 2 hours (healthy)", "(unhealthy)", "(health: starting)".
const healthOf = status => (/\(unhealthy\)/.test(status) ? 'unhealthy' : /\(healthy\)/.test(status) ? 'healthy' : /health: starting/.test(status) ? 'starting' : '');

function parsePs(out) {
  return jsonLines(out).map(c => {
    const status = String(c.Status || '');
    const state = String(c.State || (/^Up/.test(status) ? (/\(Paused\)/.test(status) ? 'paused' : 'running') : /^Created/.test(status) ? 'created' : 'exited')).toLowerCase();
    return {
      id: String(c.ID || ''), name: String(c.Names || '').split(',')[0], image: String(c.Image || ''),
      command: String(c.Command || '').replace(/^"|"$/g, ''), created: String(c.CreatedAt || ''), status, state,
      health: healthOf(status), ports: shortPorts(c.Ports), portsFull: String(c.Ports || ''),
    };
  }).sort((a, b) => (a.state === 'running' ? 0 : 1) - (b.state === 'running' ? 0 : 1) || a.name.localeCompare(b.name));
}

// Keyed by container name. cpu / mem are numbers (percent); usage, net, block are docker's own text.
function parseStats(out) {
  const res = {};
  for (const s of jsonLines(out)) {
    const pct = v => { const n = parseFloat(String(v || '').replace('%', '')); return Number.isFinite(n) ? n : null; };
    res[String(s.Name || s.Container || '')] = { cpu: pct(s.CPUPerc), mem: pct(s.MemPerc), usage: String(s.MemUsage || ''), net: String(s.NetIO || ''), block: String(s.BlockIO || ''), pids: String(s.PIDs || '') };
  }
  return res;
}

// What went wrong, in words. needsRoot: the login user may not talk to the Docker socket (try sudo).
function dockerErr(msg) {
  const m = String(msg || '');
  if (/permission denied.*docker|docker\.sock.*permission denied|docker: permission denied/is.test(m)) return { needsRoot: true, text: 'This user may not use Docker (add it to the "docker" group, or save its password so EranTerm can use sudo).' };
  if (/docker: (command )?not found|not recognized as|command not found: docker|No such file or directory.*docker/i.test(m)) return { notInstalled: true, text: 'Docker is not installed on this server.' };
  if (/Cannot connect to the Docker daemon|daemon (is not )?running|error during connect/i.test(m)) return { daemonDown: true, text: 'Docker is installed, but its daemon is not running.' };
  return { text: m.trim() || 'Docker command failed.' };
}
// Docker failed for the login user, then with sudo too: which error to show. When sudo itself couldn't start (no
// password saved, not a sudoer, no sudo) the first error says more, unless it was about permissions: then sudo's does.
const SUDO_UNAVAILABLE = /needs root|sudo rejected|sudo asks for a password|not in the sudoers|is not allowed to execute|may not run sudo|sudo: (command )?not found|sudo: not found/i;
const sudoFailure = (plain, viaSudo) => (SUDO_UNAVAILABLE.test(viaSudo) && !dockerErr(plain).needsRoot ? plain : viaSudo);

// Container actions run over SSH (no terminal). Same name check: the name goes on a command line.
const ACTIONS = ['restart'];
function actionCmd(action, name) {
  if (!ACTIONS.includes(action)) throw new Error(`Unknown action: ${action}`);
  if (!NAME_RE.test(name)) throw new Error(`Unexpected container name: ${name}`);
  return `docker ${action} ${name}`;
}

// Terminal commands for a container (Logs / Shell buttons). Names are checked: they are typed into a shell.
function termCmd(kind, name, sudo = false) {
  if (!NAME_RE.test(name)) throw new Error(`Unexpected container name: ${name}`);
  const pre = sudo ? 'sudo ' : '';
  if (kind === 'logs') return `${pre}docker logs -f --tail 200 ${name}`;
  if (kind === 'shell') return `${pre}docker exec -it ${name} sh -c 'command -v bash >/dev/null && exec bash || exec sh'`;
  throw new Error(`Unknown action: ${kind}`);
}

if (typeof module !== 'undefined') module.exports = { PS_CMD, STATS_CMD, dockerCmd, parsePs, parseStats, shortPorts, dockerErr, sudoFailure, termCmd, actionCmd };
