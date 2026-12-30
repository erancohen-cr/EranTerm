// What's new: shown once on the first open after an upgrade, and in Help → Version.
// Update `version` (the release being prepared = package.json + 1 patch) and `items` with every release worth
// announcing; a release that leaves them alone shows no splash.
const NOTES = {
  version: '0.1.40',
  items: [
    { icon: '🤖', isNew: true, title: 'Access for AI tools (MCP)', text: 'Claude Code and other AI tools can check your servers, read their details and logs, and collect them for a bug report. A second switch lets them run commands and scripts, each approved by you. Off by default: Settings > AI.' },
    { icon: '⧉', isNew: true, title: 'Server tabs in their own windows', text: 'Drag a tab out to open it in a new window, or between windows. Its connection and terminals stay as they are.' },
    { icon: '📄', isNew: true, title: 'File Manager', text: 'Right-click a file for every action, and view text files with search, copy and download.' },
    { icon: '🧩', title: 'Applications on a server', text: 'Assigning an application shows its check result right away, and assigning or unassigning is recorded in the Action Log.' },
    { icon: '›_', title: 'Menu and Log Console', text: 'The left menu scrolls when space is tight, a second click on the footer button hides the Log Console, and quitting during an update download asks first.' },
    { icon: '↓', title: 'Update progress you can see and stop', text: 'The footer shows the download percentage. Help > Check for Updates… opens the status and next steps, with cancel. Everything is written to the app log.' },
    { icon: '⇪', title: 'Updates on macOS', text: 'Choose Update and EranTerm downloads the new version itself. No .dmg to drag, no security warning.' },
    { icon: '⇄', title: 'Sniffer plugin', text: "Capture a server's packets from its tab. Decodes common protocols, follows TCP streams, saves .pcap or opens in Wireshark. Turn on in Plugins > Sniffer." },
    { icon: '▦', title: 'Applications: import and export', text: "Share application definitions as a JSON file. Nothing existing is overwritten. Log paths are folders now, and the editor's Save bar stays on top." },
    { icon: '≡', title: 'Scripts filtered by OS', text: '"Show only OS-related" matches scripts to your servers. Built-in scripts are now off until you tick them.' },
  ],
};
const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;
// seen: the version that last ran here ('' = not recorded); existing: this computer already had EranTerm data.
// Returns { from } when the splash is due, else null. Never on a fresh install.
const splashFor = ({ seen, existing, current, notes = NOTES.version }) =>
  (seen || existing) && !newer(notes, current) && (!seen || newer(notes, seen)) ? { from: seen } : null;
module.exports = { NOTES, splashFor };
