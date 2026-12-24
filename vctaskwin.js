/* global api, vcTaskView */
// The undocked Recent Tasks window.
const query = new URLSearchParams(location.search);
const ids = (query.get('ids') || '').split(',').filter(Boolean);
document.documentElement.dataset.theme = query.get('theme') || ''; // the app's theme, as it was when undocked
const dock = Object.assign(document.createElement('button'), { type: 'button', className: 'sm vctDock', textContent: 'Dock', title: 'Back to the bottom of the vCenter page', onclick: () => api.vcenter.tasksDock() });
vcTaskView(document.querySelector('#vcTasks'), () => ids, [dock]).start();
