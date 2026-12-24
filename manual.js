// Manual top bar: search (window.find highlights and scrolls to the match), print, close.
const q = document.getElementById('q');
const find = back => { if (q.value) window.find(q.value, false, back, true); };
q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); } });
q.addEventListener('input', () => { getSelection().removeAllRanges(); find(false); q.focus(); });
document.getElementById('print').onclick = () => window.print();
document.getElementById('close').onclick = () => window.close();
// Contents column: open by default; folding it is remembered. It starts under the top bar, whatever its height.
const tocBtn = document.getElementById('tocbtn');
const fold = shut => { document.body.classList.toggle('notoc', shut); tocBtn.setAttribute('aria-expanded', !shut); };
const placeToc = () => document.body.style.setProperty('--top', `${document.querySelector('header.top').offsetHeight}px`);
try { fold(localStorage.getItem('manualToc') === 'shut'); } catch { fold(false); }
tocBtn.onclick = () => {
  const shut = !document.body.classList.contains('notoc');
  fold(shut);
  try { localStorage.setItem('manualToc', shut ? 'shut' : 'open'); } catch { /* not remembered */ }
};
window.addEventListener('resize', placeToc);
placeToc();
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') window.close();
  if ((e.metaKey || e.ctrlKey) && e.key === 'f') { e.preventDefault(); q.focus(); q.select(); }
});
