const statusLabel = document.getElementById('status');
const pauseButton = document.getElementById('pause');
const sessionsList = document.getElementById('sessions');
const client = document.getElementById('client');
const shareButton = document.getElementById('share');
const errorLabel = document.getElementById('error');
let current;
let activeTab;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function command(message) {
  try {
    current = await browser.runtime.sendMessage(message);
    errorLabel.textContent = '';
    render();
  } catch (error) {
    errorLabel.textContent = error.message || String(error);
  }
}

function render() {
  statusLabel.textContent = !current.connected ? 'Локальное соединение недоступно' : current.paused ? 'Управление приостановлено' : 'Подключено локально';
  pauseButton.disabled = false;
  pauseButton.textContent = current.paused ? 'Вернуть управление моделям' : 'Приостановить управление';
  sessionsList.replaceChildren();
  const selected = client.value;
  client.replaceChildren();
  for (const session of current.sessions) {
    const label = `${session.client} · ${session.session.slice(0, 8)}`;
    const option = element('option', label);
    option.value = session.session;
    client.append(option);
    const box = element('div', '', 'session');
    box.append(element('strong', label));
    if (session.paused) {
      const resume = element('button', 'Вернуть управление');
      resume.addEventListener('click', () => command({action: 'resume_session', session: session.session}));
      box.append(resume);
    }
    if (!session.tabs.length) box.append(element('p', 'Нет вкладок', 'muted'));
    for (const tab of session.tabs) {
      const row = element('div', '', 'row');
      const name = element('span', `${tab.active ? '● ' : ''}${tab.title || tab.url || 'Вкладка'}`, 'tab-name');
      name.title = tab.url || '';
      const release = element('button', 'Забрать');
      release.addEventListener('click', () => command({action: 'release', tab: tab.id}));
      row.append(name, release);
      box.append(row);
    }
    sessionsList.append(box);
  }
  if (!current.sessions.length) sessionsList.append(element('p', 'Модель ещё не подключилась. Вызовите browser status в MCP или firefox status в Pi.', 'muted'));
  if ([...client.options].some(option => option.value === selected)) client.value = selected;
  client.disabled = !current.sessions.length;
  const owned = current.sessions.some(session => session.tabs.some(tab => tab.id === activeTab?.id));
  shareButton.disabled = !current.sessions.length || owned || !/^https?:\/\//i.test(activeTab?.url || '');
}

pauseButton.addEventListener('click', () => command({action: 'pause', value: !current.paused}));
shareButton.addEventListener('click', () => command({action: 'share', session: client.value, tab: activeTab.id}));
(async () => {
  [activeTab] = await browser.tabs.query({currentWindow: true, active: true});
  await command({action: 'status'});
  setInterval(() => command({action: 'status'}), 1500);
})();
