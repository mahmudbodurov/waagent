/* global renderChat */ // defined in chat.js
const state = {
  data: null,
  settings: null,
  view: 'chat',
  currentGroupId: null,
  groupDetail: null,
  currentDmId: null,
  dmDetail: null
};

const els = {
  loginPanel: document.getElementById('loginPanel'),
  contentPanel: document.getElementById('contentPanel'),
  loginStatus: document.getElementById('loginStatus'),
  logoutButton: document.getElementById('logoutButton'),
  settingsView: document.getElementById('settingsView'),
  connectionLabel: document.getElementById('connectionLabel'),
  refreshButton: document.getElementById('refreshButton'),
  saveStatus: document.getElementById('saveStatus'),
  viewTitle: document.getElementById('viewTitle'),
  viewSummary: document.getElementById('viewSummary'),
  groupsView: document.getElementById('groupsView'),
  groupDetailView: document.getElementById('groupDetailView'),
  dmDetailView: document.getElementById('dmDetailView'),
  dmsView: document.getElementById('dmsView'),
  usageView: document.getElementById('usageView'),
  mcpView: document.getElementById('mcpView'),
  scheduledView: document.getElementById('scheduledView'),
  healthView: document.getElementById('healthView'),
  logsView: document.getElementById('logsView'),
  factsView: document.getElementById('factsView'),
  navItems: [...document.querySelectorAll('.nav-item')],
  tabs: [...document.querySelectorAll('.tab')],
  tabbar: document.getElementById('tabbar'),
  appShell: document.getElementById('appShell'),
  scrim: document.getElementById('scrim'),
  menuButton: document.getElementById('menuButton')
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function setStatus(text, type = '') {
  els.saveStatus.textContent = text;
  els.saveStatus.className = `status-pill ${type}`.trim();
}

async function api(path, options = {}) {
  // The session lives in an HttpOnly cookie set by the one-time login link.
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    state.data = null;
    showApp(false);
  }
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function showApp(connected) {
  els.loginPanel.classList.toggle('hidden', connected);
  els.contentPanel.classList.toggle('hidden', !connected);
  document.querySelectorAll('.js-connection').forEach((el) => {
    el.textContent = connected ? 'Connected' : 'Locked';
  });
  els.tabbar.classList.toggle('hidden', !connected);
  els.menuButton.classList.toggle('hidden', !connected);
  if (!connected) setMenu(false);
  els.logoutButton.classList.toggle('hidden', !connected);
  els.refreshButton.classList.toggle('hidden', !connected);
}

function providerOptions(selected, allowEmpty = false) {
  const options = allowEmpty ? ['<option value="">Default</option>'] : [];
  for (const provider of state.data.providers) {
    options.push(
      `<option value="${escapeHtml(provider)}" ${provider === selected ? 'selected' : ''}>${escapeHtml(provider)}</option>`
    );
  }
  return options.join('');
}

function number(value) {
  return new Intl.NumberFormat().format(Number(value) || 0);
}

function formatDate(value) {
  if (!value) return 'Never';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(value));
}

function personaOptions(selected) {
  return state.data.personas
    .map(
      (persona) =>
        `<option value="${escapeHtml(persona)}" ${persona === selected ? 'selected' : ''}>${escapeHtml(persona)}</option>`
    )
    .join('');
}

function renderModelInput(scope, id, models = {}) {
  const provider = scope.provider || 'ollama';
  const options = state.data.providerModelOptions[provider] || [];
  const value = models[provider] || '';
  const listId = `${id}-models-${provider}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `
        <input class="js-model wide" data-scope="${scope.type}" data-id="${escapeHtml(scope.id)}" data-provider="${escapeHtml(provider)}" list="${escapeHtml(listId)}" value="${escapeHtml(value)}" placeholder="Default model">
        <datalist id="${escapeHtml(listId)}">
            ${options.map((model) => `<option value="${escapeHtml(model)}"></option>`).join('')}
        </datalist>
    `;
}

function renderDeepSeekControls(scope, id, provider, deepseek = {}) {
  if (provider !== 'deepseek') return '';
  const mode = deepseek.thinking || 'default';
  const effort = deepseek.reasoningEffort || '';
  return `
        <div class="deepseek-controls">
            <select class="js-deepseek-field compact" data-scope="${scope.type}" data-id="${escapeHtml(id)}" data-field="thinking" aria-label="DeepSeek thinking mode">
                ${['default', 'enabled', 'disabled']
                  .map(
                    (option) => `
                    <option value="${option}" ${option === mode ? 'selected' : ''}>thinking: ${option}</option>
                `
                  )
                  .join('')}
            </select>
            <input class="js-deepseek-field compact" data-scope="${scope.type}" data-id="${escapeHtml(id)}" data-field="reasoningEffort" value="${escapeHtml(effort)}" placeholder="effort: env">
        </div>
    `;
}

// ── Bulk selection ──
function selectHeader(kind) {
  return `<th class="select-cell"><input aria-label="Select all" class="js-select-all" data-kind="${kind}" type="checkbox"></th>`;
}

function selectCell(kind, id, disabled = false) {
  return `<td class="select-cell"><input aria-label="Select" class="js-select" data-kind="${kind}" data-id="${escapeHtml(String(id))}" type="checkbox" ${disabled ? 'disabled' : ''}></td>`;
}

function bulkBar(kind, label = 'Delete selected') {
  return `
        <div class="bulk-bar">
            <span class="meta-line js-bulk-count" data-kind="${kind}">0 selected</span>
            <button class="small-button danger-light js-bulk-delete" data-kind="${kind}" disabled type="button">${escapeHtml(label)}</button>
        </div>`;
}

function updateBulkBar(kind) {
  const count = document.querySelectorAll(`.js-select[data-kind="${kind}"]:checked`).length;
  document.querySelectorAll(`.js-bulk-count[data-kind="${kind}"]`).forEach((el) => {
    el.textContent = `${count} selected`;
  });
  document.querySelectorAll(`.js-bulk-delete[data-kind="${kind}"]`).forEach((el) => {
    el.disabled = count === 0;
  });
}

async function runBulkDelete(button) {
  const kind = button.dataset.kind;
  const ids = [...document.querySelectorAll(`.js-select[data-kind="${kind}"]:checked`)].map(
    (input) => input.dataset.id
  );
  if (!ids.length) return;
  const disableOnly = kind === 'builtinTools';
  const question = disableOnly
    ? `Disable ${ids.length} selected tool${ids.length === 1 ? '' : 's'}?`
    : `Delete ${ids.length} selected item${ids.length === 1 ? '' : 's'}? This cannot be undone.`;
  if (!window.confirm(question)) return;
  const result = await api('/api/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ kind, ids })
  });
  const skipped = result.skipped?.length ? `, ${result.skipped.length} skipped` : '';
  if (kind === 'facts') renderFacts();
  else if (kind === 'jobs') renderScheduled();
  else await refresh();
  setStatus(`${disableOnly ? 'Disabled' : 'Deleted'} ${result.deleted}${skipped}`, 'saved');
}

function renderGroups() {
  const groups = state.data.groups || [];
  els.viewTitle.textContent = 'Groups';
  els.viewSummary.textContent = `${groups.length} configured group${groups.length === 1 ? '' : 's'}`;
  if (!groups.length) {
    els.groupsView.innerHTML = '<div class="empty">No group configs found.</div>';
    return;
  }
  els.groupsView.innerHTML = `
        ${bulkBar('groups')}
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        ${selectHeader('groups')}
                        <th>Group</th>
                        <th>Mode</th>
                        <th>Provider</th>
                        <th>Automation</th>
                        <th>Persona</th>
                        <th>Counts</th>
                        <th>Usage</th>
                    </tr>
                </thead>
                <tbody>
                    ${groups
                      .map(
                        (group) => `
                        <tr>
                            ${selectCell('groups', group.gid)}
                            <td>
                                <div class="group-name"><a href="#" class="js-group-link" data-gid="${escapeHtml(group.gid)}">${escapeHtml(group.name || 'Unnamed group')}</a></div>
                                <div class="mono">${escapeHtml(group.gid)}</div>
                                <div class="meta-line">${group.admins.length} admin${group.admins.length === 1 ? '' : 's'}</div>
                            </td>
                            <td>
                                <div class="toggle-grid">
                                    ${['active', 'llmOnly', 'autoRead', 'autoTyping']
                                      .map(
                                        (field) => `
                                        <label class="toggle">
                                            <input class="js-group-field" data-id="${escapeHtml(group.gid)}" data-field="${field}" type="checkbox" ${group[field] ? 'checked' : ''}>
                                            ${escapeHtml(field)}
                                        </label>
                                    `
                                      )
                                      .join('')}
                                </div>
                            </td>
                            <td>
                                <div class="provider-stack">
                                    <select class="js-group-field compact" data-id="${escapeHtml(group.gid)}" data-field="provider">
                                        ${providerOptions(group.provider)}
                                    </select>
                                    ${renderModelInput(
                                      {
                                        type: 'group',
                                        id: group.gid,
                                        provider: group.provider
                                      },
                                      group.gid,
                                      group.models
                                    )}
                                    ${renderDeepSeekControls({ type: 'group' }, group.gid, group.provider, group.deepseek)}
                                </div>
                            </td>
                            <td>
                                <div class="toggle-grid">
                                    ${['autoGreet', 'autoAsk', 'autoReact']
                                      .map(
                                        (field) => `
                                        <label class="toggle">
                                            <input class="js-group-field" data-id="${escapeHtml(group.gid)}" data-field="${field}" type="checkbox" ${group[field] ? 'checked' : ''}>
                                            ${escapeHtml(field)}
                                        </label>
                                    `
                                      )
                                      .join('')}
                                </div>
                                <div class="field-row">
                                    <input class="js-group-field compact" data-id="${escapeHtml(group.gid)}" data-field="digestTime" value="${escapeHtml(group.digestTime || '')}" placeholder="Digest HH:MM">
                                    <input class="js-group-field compact" data-id="${escapeHtml(group.gid)}" data-field="newsTime" value="${escapeHtml(group.newsTime || '')}" placeholder="News HH:MM">
                                </div>
                            </td>
                            <td>
                                <select class="js-group-field compact" data-id="${escapeHtml(group.gid)}" data-field="persona">
                                    ${personaOptions(group.persona)}
                                </select>
                            </td>
                            <td>
                                <div>${group.triggerCount} triggers</div>
                                <div class="meta-line">${group.stickerPath || group.stickerUrl ? 'Sticker set' : 'No sticker'}</div>
                            </td>
                            <td>
                                <div><strong>${number(group.usage.requests)}</strong> req</div>
                                <div class="meta-line"><strong>${number(group.usage.totalTokens)}</strong> tokens</div>
                            </td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
    `;
}

function renderGroupDetail() {
  const detail = state.groupDetail;
  if (!detail) {
    els.groupDetailView.innerHTML = '<div class="empty">No data.</div>';
    return;
  }
  const group = detail.group;
  const usageAll = detail.usage.allTime;
  const usage24h = detail.usage.last24h;
  const toolAll = detail.toolUsage.allTime || [];
  const tool24h = detail.toolUsage.last24h || [];

  els.viewTitle.textContent = group.name || 'Unnamed group';
  els.viewSummary.textContent = group.gid;

  function metricCards(total, label) {
    return `
            <div class="section-heading"><h3>${escapeHtml(label)}</h3></div>
            <div class="metric-grid">
                <div class="metric"><span>Requests</span><strong>${number(total.requests)}</strong></div>
                <div class="metric"><span>Total tokens</span><strong>${number(total.totalTokens)}</strong></div>
                <div class="metric"><span>Input</span><strong>${number(total.inputTokens)}</strong></div>
                <div class="metric"><span>Output</span><strong>${number(total.outputTokens)}</strong></div>
            </div>
        `;
  }

  function providerTable(rows) {
    if (!rows.length) return '<div class="empty">No token usage data.</div>';
    return `
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Provider</th>
                            <th>Model</th>
                            <th>Requests</th>
                            <th>Input</th>
                            <th>Output</th>
                            <th>Total</th>
                            <th>Cache</th>
                            <th>Last used</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows
                          .map(
                            (row) => `
                            <tr>
                                <td>${escapeHtml(row.provider)}</td>
                                <td class="mono">${escapeHtml(row.model || 'default')}</td>
                                <td>${number(row.requests)}</td>
                                <td>${number(row.inputTokens)}</td>
                                <td>${number(row.outputTokens)}</td>
                                <td>${number(row.totalTokens)}</td>
                                <td>
                                    <div>${number(row.cacheHitTokens)} hit</div>
                                    <div class="meta-line">${number(row.cacheMissTokens)} miss</div>
                                </td>
                                <td>${escapeHtml(formatDate(row.lastUsedAt))}</td>
                            </tr>
                        `
                          )
                          .join('')}
                    </tbody>
                </table>
            </div>
        `;
  }

  function toolTable(rows) {
    if (!rows.length) return '<div class="empty">No tool usage data.</div>';
    return `
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Tool</th>
                            <th>Calls</th>
                            <th>Last called</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows
                          .map(
                            (row) => `
                            <tr>
                                <td class="mono">${escapeHtml(row.toolName)}</td>
                                <td><strong>${number(row.callCount)}</strong></td>
                                <td>${escapeHtml(formatDate(row.lastCalledAt))}</td>
                            </tr>
                        `
                          )
                          .join('')}
                    </tbody>
                </table>
            </div>
        `;
  }

  function configTable() {
    const fields = [
      ['Active', group.active],
      ['LLM Only', group.llmOnly],
      ['Provider', group.provider],
      ['DeepSeek thinking', group.deepseek?.thinking || 'Default'],
      ['DeepSeek effort', group.deepseek?.reasoningEffort || 'Default'],
      ['Persona', group.persona],
      ['Triggers', group.triggerCount],
      ['Sticker', group.stickerPath || group.stickerUrl ? 'Yes' : 'No'],
      ['Auto Greet', group.autoGreet],
      ['Auto Ask', group.autoAsk],
      ['Auto React', group.autoReact],
      ['Auto Read', group.autoRead],
      ['Auto Typing', group.autoTyping],
      ['Digest Time', group.digestTime || '—'],
      ['News Time', group.newsTime || '—'],
      ['Admins', group.admins.length]
    ];
    return `
            <div class="table-wrap">
                <table class="compact-table">
                    <tbody>
                        ${fields
                          .map(
                            ([label, value]) => `
                            <tr>
                                <td class="config-label">${escapeHtml(label)}</td>
                                <td>${typeof value === 'boolean' ? `<span class="bool ${value ? 'true' : 'false'}">${value}</span>` : escapeHtml(String(value))}</td>
                            </tr>
                        `
                          )
                          .join('')}
                    </tbody>
                </table>
            </div>
        `;
  }

  els.groupDetailView.innerHTML = `
        <div class="detail-nav">
            <a href="#" class="js-back-to-groups">&larr; Back to Groups</a>
        </div>
        <div class="detail-grid">
            <div class="detail-main">
                <div class="usage-section">
                    ${metricCards(usage24h.total, 'Last 24 hours')}
                    ${providerTable(usage24h.rows)}
                </div>
                <div class="usage-section">
                    ${metricCards(usageAll.total, 'All time')}
                    ${providerTable(usageAll.rows)}
                </div>
            </div>
            <div class="detail-sidebar">
                <div class="usage-section">
                    <div class="section-heading"><h3>Configuration</h3></div>
                    ${configTable()}
                </div>
            </div>
        </div>
        <div class="usage-section stacked-section">
            <div class="section-heading"><h3>Tool usage</h3></div>
            <div class="tool-usage-grid">
                <div class="usage-section">
                    <div class="section-heading"><h4>Last 24 hours</h4></div>
                    ${toolTable(tool24h)}
                </div>
                <div class="usage-section">
                    <div class="section-heading"><h4>All time</h4></div>
                    ${toolTable(toolAll)}
                </div>
            </div>
        </div>
    `;
}

function renderDmDetail() {
  const detail = state.dmDetail;
  if (!detail) {
    els.dmDetailView.innerHTML = '<div class="empty">No data.</div>';
    return;
  }
  const dm = detail.dm;
  const usageAll = detail.usage.allTime;
  const usage24h = detail.usage.last24h;
  const toolAll = detail.toolUsage.allTime || [];
  const tool24h = detail.toolUsage.last24h || [];

  els.viewTitle.textContent = 'DM: ' + (dm.name || dm.senderNum);
  els.viewSummary.textContent = dm.senderNum;

  function metricCards(total, label) {
    return `
            <div class="section-heading"><h3>${escapeHtml(label)}</h3></div>
            <div class="metric-grid">
                <div class="metric"><span>Requests</span><strong>${number(total.requests)}</strong></div>
                <div class="metric"><span>Total tokens</span><strong>${number(total.totalTokens)}</strong></div>
                <div class="metric"><span>Input</span><strong>${number(total.inputTokens)}</strong></div>
                <div class="metric"><span>Output</span><strong>${number(total.outputTokens)}</strong></div>
            </div>
        `;
  }

  function providerTable(rows) {
    if (!rows.length) return '<div class="empty">No token usage data.</div>';
    return `
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Provider</th>
                            <th>Model</th>
                            <th>Requests</th>
                            <th>Input</th>
                            <th>Output</th>
                            <th>Total</th>
                            <th>Cache</th>
                            <th>Last used</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows
                          .map(
                            (row) => `
                            <tr>
                                <td>${escapeHtml(row.provider)}</td>
                                <td class="mono">${escapeHtml(row.model || 'default')}</td>
                                <td>${number(row.requests)}</td>
                                <td>${number(row.inputTokens)}</td>
                                <td>${number(row.outputTokens)}</td>
                                <td>${number(row.totalTokens)}</td>
                                <td>
                                    <div>${number(row.cacheHitTokens)} hit</div>
                                    <div class="meta-line">${number(row.cacheMissTokens)} miss</div>
                                </td>
                                <td>${escapeHtml(formatDate(row.lastUsedAt))}</td>
                            </tr>
                        `
                          )
                          .join('')}
                    </tbody>
                </table>
            </div>
        `;
  }

  function toolTable(rows) {
    if (!rows.length) return '<div class="empty">No tool usage data.</div>';
    return `
            <div class="table-wrap">
                <table>
                    <thead>
                        <tr>
                            <th>Tool</th>
                            <th>Calls</th>
                            <th>Last called</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows
                          .map(
                            (row) => `
                            <tr>
                                <td class="mono">${escapeHtml(row.toolName)}</td>
                                <td><strong>${number(row.callCount)}</strong></td>
                                <td>${escapeHtml(formatDate(row.lastCalledAt))}</td>
                            </tr>
                        `
                          )
                          .join('')}
                    </tbody>
                </table>
            </div>
        `;
  }

  function configTable() {
    const fields = [
      ['Name', dm.name || '—'],
      ['DM access', dm.owner ? 'Owner' : dm.allowed ? 'Allowed' : 'Blocked'],
      ['Provider', dm.provider || 'Default'],
      ['DeepSeek thinking', dm.deepseek?.thinking || 'Default'],
      ['DeepSeek effort', dm.deepseek?.reasoningEffort || 'Default'],
      [
        'Models',
        Object.keys(dm.models).length
          ? Object.entries(dm.models)
              .map(([p, m]) => `${p}: ${m}`)
              .join(', ')
          : 'None'
      ]
    ];
    return `
            <div class="table-wrap">
                <table class="compact-table">
                    <tbody>
                        ${fields
                          .map(
                            ([label, value]) => `
                            <tr>
                                <td class="config-label">${escapeHtml(label)}</td>
                                <td>${escapeHtml(String(value))}</td>
                            </tr>
                        `
                          )
                          .join('')}
                    </tbody>
                </table>
            </div>
        `;
  }

  els.dmDetailView.innerHTML = `
        <div class="detail-nav">
            <a href="#" class="js-back-to-dms">&larr; Back to DMs</a>
        </div>
        <div class="detail-grid">
            <div class="detail-main">
                <div class="usage-section">
                    ${metricCards(usage24h.total, 'Last 24 hours')}
                    ${providerTable(usage24h.rows)}
                </div>
                <div class="usage-section">
                    ${metricCards(usageAll.total, 'All time')}
                    ${providerTable(usageAll.rows)}
                </div>
            </div>
            <div class="detail-sidebar">
                <div class="usage-section">
                    <div class="section-heading"><h3>Configuration</h3></div>
                    ${configTable()}
                </div>
            </div>
        </div>
        <div class="usage-section stacked-section">
            <div class="section-heading"><h3>Tool usage</h3></div>
            <div class="tool-usage-grid">
                <div class="usage-section">
                    <div class="section-heading"><h4>Last 24 hours</h4></div>
                    ${toolTable(tool24h)}
                </div>
                <div class="usage-section">
                    <div class="section-heading"><h4>All time</h4></div>
                    ${toolTable(toolAll)}
                </div>
            </div>
        </div>
    `;
}

function renderDms() {
  const dms = state.data.dms || [];
  els.viewTitle.textContent = 'DMs';
  els.viewSummary.textContent = `${dms.length} configured DM${dms.length === 1 ? '' : 's'}`;
  els.dmsView.innerHTML = `
        <form class="inline-form js-dm-allow-form">
            <input name="senderNum" class="wide" placeholder="Phone or WhatsApp JID" required>
            <input name="name" placeholder="Name">
            <button type="submit">Allow DM</button>
        </form>
        ${
          !dms.length
            ? '<div class="empty">No DM users found.</div>'
            : `
        ${bulkBar('dms')}
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        ${selectHeader('dms')}
                        <th>Sender</th>
                        <th>DM access</th>
                        <th>Provider</th>
                        <th>Model</th>
                        <th>Usage</th>
                    </tr>
                </thead>
                <tbody>
                    ${dms
                      .map(
                        (dm) => `
                        <tr>
                            ${selectCell('dms', dm.senderNum, dm.owner)}
                            <td>
                                <div class="group-name"><a href="#" class="js-dm-link" data-sender="${escapeHtml(dm.senderNum)}">${escapeHtml(dm.name || dm.senderNum)}</a></div>
                                <div class="mono">${escapeHtml(dm.senderNum)}</div>
                                <div class="field-row inline-edit-row">
                                    <input class="js-dm-field compact" data-id="${escapeHtml(dm.senderNum)}" data-field="name" value="${escapeHtml(dm.name || '')}" placeholder="Set name...">
                                </div>
                            </td>
                            <td>
                                <label class="switch-row">
                                    <input type="checkbox" class="js-dm-field" data-id="${escapeHtml(dm.senderNum)}" data-field="allowed" ${dm.allowed ? 'checked' : ''} ${dm.owner ? 'disabled' : ''}>
                                    <span>${dm.owner ? 'Owner' : dm.allowed ? 'Allowed' : 'Blocked'}</span>
                                </label>
                            </td>
                            <td>
                                <select class="js-dm-field compact" data-id="${escapeHtml(dm.senderNum)}" data-field="provider">
                                    ${providerOptions(dm.provider, true)}
                                </select>
                            </td>
                            <td>
                                ${renderModelInput(
                                  {
                                    type: 'dm',
                                    id: dm.senderNum,
                                    provider: dm.provider || 'ollama'
                                  },
                                  dm.senderNum,
                                  dm.models
                                )}
                                ${renderDeepSeekControls({ type: 'dm' }, dm.senderNum, dm.provider, dm.deepseek)}
                            </td>
                            <td>
                                <div><strong>${number(dm.usage.requests)}</strong> req</div>
                                <div class="meta-line"><strong>${number(dm.usage.totalTokens)}</strong> tokens</div>
                            </td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
        `
        }
    `;
}

function usageMetricCards(total) {
  return `
        <div class="metric-grid">
            <div class="metric"><span>Requests</span><strong>${number(total.requests)}</strong></div>
            <div class="metric"><span>Total tokens</span><strong>${number(total.totalTokens)}</strong></div>
            <div class="metric"><span>Input</span><strong>${number(total.inputTokens)}</strong></div>
            <div class="metric"><span>Output</span><strong>${number(total.outputTokens)}</strong></div>
            <div class="metric"><span>Cache hit</span><strong>${number(total.cacheHitTokens)}</strong></div>
            <div class="metric"><span>Cache miss</span><strong>${number(total.cacheMissTokens)}</strong></div>
        </div>
    `;
}

function usageTable(rows) {
  if (!rows.length) return '<div class="empty">No token usage metrics found.</div>';
  return `
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>Provider</th>
                        <th>Model</th>
                        <th>Requests</th>
                        <th>Input</th>
                        <th>Output</th>
                        <th>Total</th>
                        <th>Cache</th>
                        <th>Last used</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows
                      .map(
                        (row) => `
                        <tr>
                            <td>${escapeHtml(row.provider)}</td>
                            <td class="mono">${escapeHtml(row.model || 'default')}</td>
                            <td>${number(row.requests)}</td>
                            <td>${number(row.inputTokens)}</td>
                            <td>${number(row.outputTokens)}</td>
                            <td>${number(row.totalTokens)}</td>
                            <td>
                                <div>${number(row.cacheHitTokens)} hit</div>
                                <div class="meta-line">${number(row.cacheMissTokens)} miss</div>
                            </td>
                            <td>${escapeHtml(formatDate(row.lastUsedAt))}</td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
    `;
}

function promptedToolMetricCards(total) {
  return `
        <div class="metric-grid">
            <div class="metric"><span>Prompted turns</span><strong>${number(total.promptedTurns)}</strong></div>
            <div class="metric"><span>Distinct tools</span><strong>${number(total.distinctTools)}</strong></div>
            <div class="metric"><span>Tool exposures</span><strong>${number(total.exposures)}</strong></div>
            <div class="metric"><span>Avg tools</span><strong>${Number(total.averageToolCount || 0).toFixed(1)}</strong></div>
            <div class="metric"><span>Last prompted</span><strong>${escapeHtml(formatDate(total.lastPromptedAt))}</strong></div>
        </div>
    `;
}

function promptedToolTable(rows) {
  if (!rows.length) return '<div class="empty">No prompted tool metrics found.</div>';
  return `
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        ${selectHeader('builtinTools')}
                        <th>Tool</th>
                        <th>Prompted</th>
                        <th>Last prompted</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows
                      .map(
                        (row) => `
                        <tr>
                            <td class="mono">${escapeHtml(row.toolName)}</td>
                            <td>${number(row.promptCount)}</td>
                            <td>${escapeHtml(formatDate(row.lastPromptedAt))}</td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
    `;
}

function promptedToolSetTable(rows) {
  if (!rows.length) return '<div class="empty">No prompted tool sets found.</div>';
  return `
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>Time</th>
                        <th>Chat</th>
                        <th>Count</th>
                        <th>Prompted tools</th>
                    </tr>
                </thead>
                <tbody>
                    ${rows
                      .map(
                        (row) => `
                        <tr>
                            <td>${escapeHtml(formatDate(row.createdAt))}</td>
                            <td class="mono">${escapeHtml(row.gid || 'unknown')}</td>
                            <td>${number(row.toolCount)}</td>
                            <td>
                                <div class="tool-chip-list">
                                    ${(row.toolNames || []).map((name) => `<span class="tool-chip">${escapeHtml(name)}</span>`).join('')}
                                </div>
                            </td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
    `;
}

function renderUsage() {
  const usage = state.data.usage || {
    allTime: { total: {}, rows: [] },
    last24h: { total: {}, rows: [] },
    promptedTools: {
      allTime: { total: {}, rows: [], recentSets: [] },
      last24h: { total: {}, rows: [], recentSets: [] }
    }
  };
  const prompted = usage.promptedTools || {
    allTime: { total: {}, rows: [], recentSets: [] },
    last24h: { total: {}, rows: [], recentSets: [] }
  };
  const recentPromptedSets = (prompted.last24h.recentSets || []).length
    ? prompted.last24h.recentSets
    : prompted.allTime.recentSets || [];
  els.viewTitle.textContent = 'Usage';
  els.viewSummary.textContent = `${number(usage.allTime.total.requests)} provider request${usage.allTime.total.requests === 1 ? '' : 's'} recorded`;
  els.usageView.innerHTML = `
        <div class="usage-section">
            <div class="section-heading">
                <h3>Last 24 hours</h3>
                <p>Provider/model token totals from recorded usage metadata.</p>
            </div>
            ${usageMetricCards(usage.last24h.total)}
            ${usageTable(usage.last24h.rows)}
        </div>
        <div class="usage-section">
            <div class="section-heading">
                <h3>All time</h3>
                <p>Full local SQLite token usage history.</p>
            </div>
            ${usageMetricCards(usage.allTime.total)}
            ${usageTable(usage.allTime.rows)}
        </div>
        <div class="usage-section">
            <div class="section-heading">
                <h3>Prompted tools</h3>
                <p>Tool schemas exposed to the model after semantic tool selection.</p>
            </div>
            <div class="tool-usage-grid">
                <div class="usage-section">
                    <div class="section-heading"><h3>Last 24 hours</h3></div>
                    ${promptedToolMetricCards(prompted.last24h.total || {})}
                    ${promptedToolTable(prompted.last24h.rows || [])}
                </div>
                <div class="usage-section">
                    <div class="section-heading"><h3>All time</h3></div>
                    ${promptedToolMetricCards(prompted.allTime.total || {})}
                    ${promptedToolTable(prompted.allTime.rows || [])}
                </div>
            </div>
            <div class="usage-section">
                <div class="section-heading">
                    <h3>Recent prompted sets</h3>
                    <p>Latest per-turn tool lists sent with the main LLM request.</p>
                </div>
                ${promptedToolSetTable(recentPromptedSets)}
            </div>
        </div>
    `;
}

function renderMcp() {
  const builtinTools = state.data.builtinTools || [];
  const builtinToolGroups = state.data.builtinToolGroups || [];
  const servers = state.data.mcpServers || [];
  els.viewTitle.textContent = 'Tools';
  els.viewSummary.textContent = `${builtinTools.length} built-in tool${builtinTools.length === 1 ? '' : 's'}, ${servers.length} MCP server${servers.length === 1 ? '' : 's'}`;
  const renderBuiltinToolTable = (tools) => `
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        <th>Tool</th>
                        <th>Status</th>
                        <th>Description</th>
                        <th>Fields</th>
                        <th>Usage</th>
                    </tr>
                </thead>
                <tbody>
                    ${tools
                      .map(
                        (tool) => `
                        <tr>
                            ${selectCell('builtinTools', tool.name)}
                            <td class="mono">${escapeHtml(tool.name)}</td>
                            <td>
                                <label class="toggle">
                                    <input class="js-builtin-tool-field" data-id="${escapeHtml(tool.name)}" type="checkbox" ${tool.enabled ? 'checked' : ''}>
                                    enabled
                                </label>
                            </td>
                            <td>${escapeHtml(tool.description)}</td>
                            <td>
                                <div class="tool-chip-list">
                                    ${(tool.fields || []).map((field) => `<span class="tool-chip">${escapeHtml(field)}</span>`).join('') || '<span class="meta-line">No fields</span>'}
                                </div>
                            </td>
                            <td>
                                <div><strong>${number(tool.usageCount)}</strong> calls</div>
                                <div class="meta-line">${formatDate(tool.lastUsedAt)}</div>
                            </td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
    `;
  els.mcpView.innerHTML = `
        <div class="usage-section">
            <div class="section-heading">
                <div>
                    <h3>Built-in tools</h3>
                    <p>Hardcoded tool schemas available to the LLM before MCP tools are merged. Toggle a whole group or individual tools. Built-in tools are part of the code, so they can be disabled but not deleted.</p>
                </div>
            </div>
            ${bulkBar('builtinTools', 'Disable selected')}
            ${
              builtinToolGroups.length
                ? builtinToolGroups
                    .map(
                      (group) => `
                <div class="tool-group">
                    <div class="tool-group-header">
                        <div>
                            <h4>${escapeHtml(group.label)}</h4>
                            <p>${escapeHtml(group.description)} ${number(group.enabledCount)}/${number(group.toolCount)} enabled.</p>
                        </div>
                        <div class="tool-group-actions">
                            <button class="small-button js-builtin-tool-group" data-id="${escapeHtml(group.id)}" data-enabled="true" type="button">Enable all</button>
                            <button class="small-button danger-light js-builtin-tool-group" data-id="${escapeHtml(group.id)}" data-enabled="false" type="button">Disable all</button>
                        </div>
                    </div>
                    ${renderBuiltinToolTable(group.tools || [])}
                </div>
            `
                    )
                    .join('')
                : '<div class="empty">No built-in tools found.</div>'
            }
        </div>
        <div class="usage-section stacked-section">
            <div class="section-heading">
                <div>
                    <h3>MCP servers</h3>
                    <p>External tool servers merged into the same tool list at runtime.</p>
                </div>
            </div>
            ${
              servers.length
                ? `
        ${bulkBar('mcp')}
        <div class="table-wrap">
            <table>
                <thead>
                    <tr>
                        ${selectHeader('mcp')}
                        <th>Server</th>
                        <th>Status</th>
                        <th>Command</th>
                        <th>Tools</th>
                    </tr>
                </thead>
                <tbody>
                    ${servers
                      .map(
                        (server) => `
                        <tr>
                            ${selectCell('mcp', server.name)}
                            <td>
                                <div class="mono">${escapeHtml(server.name)}</div>
                                <div class="meta-line">${escapeHtml(server.type)}</div>
                            </td>
                            <td>
                                <label class="toggle">
                                    <input class="js-mcp-field" data-id="${escapeHtml(server.name)}" type="checkbox" ${server.enabled ? 'checked' : ''}>
                                    enabled
                                </label>
                                <div class="meta-line">${server.connected ? 'connected' : 'stopped'}</div>
                            </td>
                            <td class="mono">${escapeHtml([server.command, ...(server.args || [])].filter(Boolean).join(' '))}</td>
                            <td>
                                <div>${server.toolCount} live</div>
                                <div class="meta-line">${escapeHtml((server.experts || []).join(', ') || 'No experts')}</div>
                            </td>
                        </tr>
                    `
                      )
                      .join('')}
                </tbody>
            </table>
        </div>
            `
                : '<div class="empty">No MCP servers registered.</div>'
            }
        </div>
    `;
}

function renderScheduled() {
  els.viewTitle.textContent = 'Scheduled Jobs';
  els.viewSummary.textContent = 'Pending, delivered, failed, and cancelled durable jobs';
  els.scheduledView.innerHTML = `
    <div class="usage-section">
      <div class="section-heading">
        <div>
          <h3>Scheduled jobs</h3>
          <p>Scheduled messages, reminders, and bot tasks across all chats.</p>
        </div>
      </div>
      <div class="empty">Loading scheduled jobs...</div>
    </div>
  `;
  api('/api/scheduled-jobs?status=all&limit=100')
    .then((data) => {
      if (state.view !== 'scheduled') return;
      const jobs = Array.isArray(data) ? data : data.jobs || [];
      const rows = jobs
        .map(
          (job) => `
            <tr>
              ${selectCell('jobs', job.id)}
              <td class="mono">#${number(job.id)}</td>
              <td>
                <div class="mono">${escapeHtml(job.chatKey)}</div>
                <div class="meta-line">${escapeHtml(job.sender || 'system')}</div>
              </td>
              <td>
                <span class="bool ${job.status === 'pending' ? 'true' : 'false'}">${escapeHtml(job.status)}</span>
                <div class="meta-line">${escapeHtml(job.type || 'message')}</div>
              </td>
              <td>${escapeHtml(job.message || '')}</td>
              <td>${formatDate(job.fireAt)}</td>
              <td>${job.failure ? escapeHtml(job.failure) : '<span class="meta-line">None</span>'}</td>
            </tr>
          `
        )
        .join('');
      els.scheduledView.innerHTML = `
        <div class="usage-section">
          <div class="section-heading">
            <div>
              <h3>Scheduled jobs</h3>
              <p>${number(jobs.length)} job${jobs.length === 1 ? '' : 's'} found.</p>
            </div>
          </div>
          ${
            jobs.length
              ? `
                ${bulkBar('jobs')}
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        ${selectHeader('jobs')}
                        <th>ID</th>
                        <th>Chat</th>
                        <th>Status</th>
                        <th>Message</th>
                        <th>Fire At</th>
                        <th>Failure</th>
                      </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                  </table>
                </div>
              `
              : '<div class="empty">No scheduled jobs found.</div>'
          }
        </div>
      `;
    })
    .catch((err) => {
      if (state.view !== 'scheduled') return;
      els.scheduledView.innerHTML = `<div class="empty">Could not load scheduled jobs: ${escapeHtml(err.message)}</div>`;
    });
}

function circuitRows(data) {
  const icon = { closed: '✅', 'half-open': '🟡', open: '⛔' };
  const row = (kind, c) => {
    const detail =
      c.state === 'open'
        ? `paused, retry in ${c.retryInSec}s${c.lastError ? ` — ${c.lastError}` : ''}`
        : c.failures
          ? `${c.failures} recent failure(s)${c.lastError ? ` — ${c.lastError}` : ''}`
          : 'ok';
    return `<tr><td>${icon[c.state] || '•'} ${escapeHtml(c.name)} <span class="meta-line">${kind}</span></td><td class="meta-line">${escapeHtml(detail)}</td></tr>`;
  };
  const rows = [
    ...(data.services || []).map((c) => row('service', c)),
    ...(data.providers || []).map((c) => row('AI', c))
  ];
  if (!rows.length) return '<p class="meta-line">No external service called yet.</p>';
  return `<table class="data-table"><tbody>${rows.join('')}</tbody></table>`;
}

function renderHealth() {
  els.viewTitle.textContent = 'System Health';
  els.viewSummary.textContent = 'Bot status and system metrics';
  els.healthView.innerHTML = `
    <div class="usage-section">
      <div class="section-heading">
        <h3>Bot status</h3>
        <p>Uptime, memory, and connection status.</p>
      </div>
      <div class="metric-grid">
        <div class="metric"><span>Status</span><strong id="healthStatus">Checking...</strong></div>
        <div class="metric"><span>Uptime</span><strong id="healthUptime">—</strong></div>
        <div class="metric"><span>Memory</span><strong id="healthMemory">—</strong></div>
        <div class="metric"><span>Channels</span><strong id="healthWa">—</strong></div>
        <div class="metric"><span>Node</span><strong id="healthNode">—</strong></div>
        <div class="metric"><span>Platform</span><strong id="healthPlatform">—</strong></div>
      </div>
    </div>
    <div class="usage-section">
      <div class="section-heading">
        <h3>Circuit breakers</h3>
        <p>A service that keeps failing is paused and skipped, then tried again. Open = paused.</p>
      </div>
      <div id="healthCircuits"><p class="meta-line">Loading…</p></div>
      <button class="js-circuits-reset" type="button">Reset all</button>
    </div>
  `;
  els.healthView.querySelector('.js-circuits-reset').addEventListener('click', async () => {
    try {
      await api('/api/circuits/reset', { method: 'POST', body: '{}' });
      setStatus('Circuits reset', 'ok');
      renderHealth();
    } catch (err) {
      setStatus(err.message, 'error');
    }
  });
  api('/api/health')
    .then((data) => {
      if (state.view !== 'health') return;
      document.getElementById('healthStatus').textContent = data.ok ? 'Online' : 'Unknown';
      document.getElementById('healthStatus').parentElement.className = 'metric';
      if (data.ok) document.getElementById('healthStatus').style.color = 'var(--ok)';
      document.getElementById('healthUptime').textContent = data.uptime || 'Unknown';
      document.getElementById('healthMemory').textContent = data.memory || 'Unknown';
      document.getElementById('healthWa').textContent = (data.channels || []).join(', ') || '—';
      document.getElementById('healthNode').textContent = data.nodeVersion || 'Unknown';
      document.getElementById('healthPlatform').textContent = data.platform || 'Unknown';
      document.getElementById('healthCircuits').innerHTML = circuitRows(data);
    })
    .catch(() => {
      if (state.view !== 'health') return;
      document.getElementById('healthStatus').textContent = 'Offline';
      document.getElementById('healthStatus').style.color = 'var(--danger)';
    });
}

function renderLogs() {
  els.viewTitle.textContent = 'Bot Logs';
  els.viewSummary.textContent = 'Recent log entries';
  els.logsView.innerHTML = `
    <div class="usage-section">
      <div class="section-heading">
        <h3>Recent logs</h3>
        <p>Last 100 log lines from the bot.</p>
      </div>
      <div class="empty">Loading logs...</div>
    </div>
  `;
  api('/api/logs')
    .then((data) => {
      if (state.view !== 'logs') return;
      const lines = data.lines || [];
      els.logsView.innerHTML = `
        <div class="usage-section">
          <div class="section-heading">
            <div>
              <h3>Recent logs</h3>
              <p>${number(lines.length)} line${lines.length === 1 ? '' : 's'} loaded from ${escapeHtml(data.fileName || 'log file')}.</p>
            </div>
          </div>
          ${
            lines.length
              ? `<pre class="log-output">${escapeHtml(lines.join('\n'))}</pre>`
              : '<div class="empty">No log file lines found.</div>'
          }
        </div>
      `;
    })
    .catch((err) => {
      if (state.view !== 'logs') return;
      els.logsView.innerHTML = `<div class="empty">Could not load logs: ${escapeHtml(err.message)}</div>`;
    });
}

function renderFacts() {
  els.viewTitle.textContent = 'Facts & Directions';
  els.viewSummary.textContent = 'Active standing rules and facts';
  els.factsView.innerHTML = `
    <div class="usage-section">
      <div class="section-heading">
        <h3>Active rules</h3>
        <p>Standing facts and directions that affect bot behavior.</p>
      </div>
      <div class="empty">Loading facts and directions...</div>
    </div>
  `;
  api('/api/facts')
    .then((data) => {
      if (state.view !== 'facts') return;
      const facts = data.facts || [];
      const directions = data.directions || [];
      const renderRows = (rows) =>
        rows
          .map(
            (row) => `
              <tr>
                ${selectCell('facts', row.id)}
                <td class="mono">#${number(row.id)}</td>
                <td class="mono">${escapeHtml(row.scope)}</td>
                <td><span class="bool ${row.status === 'active' ? 'true' : 'false'}">${escapeHtml(row.status)}</span></td>
                <td>${escapeHtml(row.content)}</td>
                <td>${formatDate(row.updatedAt)}</td>
              </tr>
            `
          )
          .join('');
      const renderTable = (title, rows) => `
        <div class="usage-section">
          <div class="section-heading">
            <div>
              <h3>${escapeHtml(title)}</h3>
              <p>${number(rows.length)} item${rows.length === 1 ? '' : 's'} stored.</p>
            </div>
          </div>
          ${
            rows.length
              ? `
                ${bulkBar('facts')}
                <div class="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        ${selectHeader('facts')}
                        <th>ID</th>
                        <th>Scope</th>
                        <th>Status</th>
                        <th>Content</th>
                        <th>Updated</th>
                      </tr>
                    </thead>
                    <tbody>${renderRows(rows)}</tbody>
                  </table>
                </div>
              `
              : `<div class="empty">No ${escapeHtml(title.toLowerCase())} found.</div>`
          }
        </div>
      `;
      els.factsView.innerHTML = `
        ${renderTable('Facts', facts)}
        ${renderTable('Directions', directions)}
      `;
    })
    .catch((err) => {
      if (state.view !== 'facts') return;
      els.factsView.innerHTML = `<div class="empty">Could not load facts and directions: ${escapeHtml(err.message)}</div>`;
    });
}

function setMenu(open) {
  els.appShell.classList.toggle('menu-open', open);
  els.scrim.classList.toggle('hidden', !open);
}

function render() {
  if (!state.data) return;
  showApp(true);
  setMenu(false);
  els.appShell.classList.toggle('chat-mode', state.view === 'chat');
  const navView = { groupDetail: 'groups', dmDetail: 'dms' }[state.view] || state.view;
  els.navItems.forEach((item) => item.classList.toggle('active', item.dataset.view === navView));
  const tabViews = els.tabs.map((t) => t.dataset.view);
  els.tabs.forEach((tab) =>
    tab.classList.toggle(
      'active',
      tab.dataset.view === navView || (tab.dataset.view === 'more' && !tabViews.includes(navView))
    )
  );
  for (const view of [
    'chat',
    'groups',
    'groupDetail',
    'dms',
    'dmDetail',
    'usage',
    'mcp',
    'scheduled',
    'health',
    'logs',
    'facts',
    'settings'
  ]) {
    const id =
      view === 'groupDetail'
        ? 'groupDetailView'
        : view === 'dmDetail'
          ? 'dmDetailView'
          : `${view}View`;
    const el = document.getElementById(id);
    if (el) el.classList.toggle('active-view', view === state.view);
  }
  if (state.view === 'chat') renderChat();
  if (state.view === 'groups') renderGroups();
  if (state.view === 'groupDetail') renderGroupDetail();
  if (state.view === 'dms') renderDms();
  if (state.view === 'dmDetail') renderDmDetail();
  if (state.view === 'usage') renderUsage();
  if (state.view === 'mcp') renderMcp();
  if (state.view === 'scheduled') renderScheduled();
  if (state.view === 'health') renderHealth();
  if (state.view === 'logs') renderLogs();
  if (state.view === 'facts') renderFacts();
  if (state.view === 'settings') renderSettings();
}

function optionList(items, selected) {
  return items
    .map(
      (item) =>
        `<option value="${escapeHtml(item.value)}" ${item.value === selected ? 'selected' : ''}>${escapeHtml(item.label)}</option>`
    )
    .join('');
}

function renderSettingsBody(s) {
  const providers = s.providers.map((p) => ({
    value: p.name,
    label: `${p.label}${p.ready ? '' : ' (key missing)'}${p.privacyAllowed ? '' : ' (blocked by privacy)'}`
  }));
  const privacyRows = s.providers
    .map(
      (p) =>
        `<tr><td>${p.privacyAllowed ? '✅' : '⛔'} ${escapeHtml(p.label)}</td><td class="meta-line">${escapeHtml(p.privacyNote)}</td></tr>`
    )
    .join('');
  const keyRows = s.keys
    .map(
      (k) => `<tr>
        <td>${escapeHtml(k.label)}<div class="meta-line"><code>${escapeHtml(k.key)}</code></div></td>
        <td>${k.set ? '<span class="badge ok">Set</span>' : '<span class="badge">Not set</span>'}</td>
        <td><input class="js-key-input" data-key="${escapeHtml(k.key)}" type="password" autocomplete="off" spellcheck="false" placeholder="${k.set ? 'Replace…' : 'Paste key'}" /></td>
      </tr>`
    )
    .join('');
  const checks = (name, options, selected, labels) =>
    `<div class="check-list">${options
      .map(
        (o) =>
          `<label><input type="checkbox" name="${name}" value="${escapeHtml(o)}" ${selected.includes(o) ? 'checked' : ''} ${o === 'web' && name === 'channels' ? 'checked disabled' : ''} /> ${escapeHtml(labels[o] || o)}</label>`
      )
      .join('')}</div>`;
  const tg = s.channels.telegram;
  const tgState = tg.connected
    ? `<span class="badge ok">@${escapeHtml(tg.bot)}</span> ${tg.paired ? '<span class="badge ok">paired</span>' : '<span class="badge">not paired</span>'}`
    : `<span class="badge">${tg.configured ? 'not connected' : 'no token'}</span>`;
  const accessLabels = {
    auto: 'Auto — Tailscale if signed in, else Cloudflare, else this computer',
    tailscale: `Tailscale (private to your tailnet) ${s.access.tailscale ? '✅' : '— not signed in'}`,
    funnel: 'Tailscale Funnel (public HTTPS)',
    cloudflare: `Cloudflare quick tunnel (public HTTPS) ${s.access.cloudflare ? '✅' : '— start Docker or install cloudflared'}`,
    lan: 'Same Wi-Fi (http)',
    local: 'This computer only'
  };
  const channelLabels = {
    web: 'Web chat (this panel, always on)',
    whatsapp: `WhatsApp ${s.channels.whatsappOwner ? '' : '— set OWNER_NUMBER first'}`,
    telegram: 'Telegram (needs a bot token below)'
  };
  return `
    <form class="usage-section js-settings-form" data-part="channels">
      <div class="section-heading"><h3>Channels</h3><p>Where the bot talks. All channels share one memory. Takes effect after a restart.</p></div>
      ${checks('channels', s.channels.options, s.channels.enabled, channelLabels)}
      <p>Telegram: ${tgState}</p>
      ${tg.connected ? '<button class="small-button js-telegram-pair" type="button">Pair my Telegram account</button> <span class="meta-line js-telegram-pair-out"></span>' : ''}
      <button type="submit">Save channels</button>
    </form>
    <form class="usage-section js-settings-form" data-part="provider">
      <div class="section-heading"><h3>AI provider</h3><p>Default provider for chats without their own setting. Takes effect after a restart.</p></div>
      <div class="field-row">
        <select name="provider">${optionList(providers, s.provider)}</select>
        <button type="submit">Save</button>
      </div>
    </form>
    <form class="usage-section js-settings-form" data-part="privacy">
      <div class="section-heading"><h3>Privacy</h3><p>Which AI providers may receive chat data. Applies immediately.</p></div>
      <label>Level <select name="level">${optionList(
        s.privacy.levels.map((l) => ({ value: l.value, label: `${l.value} — ${l.label}` })),
        s.privacy.level
      )}</select></label>
      <label>Allow anyway (comma separated, e.g. deepseek)
        <input name="allow" value="${escapeHtml(s.privacy.allow.join(','))}" autocomplete="off" /></label>
      <label>Trust (provider:zdr or provider:no_training, e.g. openai:zdr)
        <input name="trust" value="${escapeHtml(s.privacy.trust.join(','))}" autocomplete="off" /></label>
      <button type="submit">Save privacy</button>
      <table class="data-table"><tbody>${privacyRows}</tbody></table>
    </form>
    <form class="usage-section js-settings-form" data-part="keys">
      <div class="section-heading"><h3>API keys</h3><p>Write-only: saved keys are never shown again. Leave a field empty to keep the current key. Works at once (the Telegram token needs a restart).</p></div>
      <table class="data-table"><tbody>${keyRows}</tbody></table>
      <button type="submit">Save keys</button>
    </form>
    <form class="usage-section js-settings-form" data-part="access">
      <div class="section-heading"><h3>Panel access</h3><p>How login links reach your phone. Pick one or both of Tailscale and Cloudflare. Takes effect after a restart.</p></div>
      ${checks('access', s.access.options, s.access.modes, accessLabels)}
      <button type="submit">Save access</button>
    </form>`;
}

function renderSettings() {
  els.viewTitle.textContent = 'Settings';
  els.viewSummary.textContent = 'Channels, provider, privacy, keys and panel access';
  if (!state.settings) {
    els.settingsView.innerHTML = '<div class="empty">Loading…</div>';
    api('/api/settings')
      .then((data) => {
        state.settings = data;
        if (state.view === 'settings') renderSettings();
      })
      .catch((err) => setStatus(err.message, 'error'));
    return;
  }
  els.settingsView.innerHTML = renderSettingsBody(state.settings);
}

function settingsPatch(form) {
  const part = form.dataset.part;
  const value = (name) => form.elements[name]?.value ?? '';
  if (part === 'provider') return { provider: value('provider') };
  if (part === 'privacy') {
    return { privacy: { level: value('level'), allow: value('allow'), trust: value('trust') } };
  }
  const checked = (name) =>
    [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => input.value);
  if (part === 'access') return { access: { modes: checked('access') } };
  if (part === 'channels') return { channels: checked('channels') };
  const keys = {};
  form.querySelectorAll('.js-key-input').forEach((input) => {
    if (input.value.trim()) keys[input.dataset.key] = input.value.trim();
  });
  return { keys };
}

function settingsNotice(text, kind = '') {
  els.settingsView.querySelector('.js-settings-notice')?.remove();
  const note = document.createElement('p');
  note.className = `notice js-settings-notice ${kind}`;
  note.textContent = text;
  els.settingsView.prepend(note);
  note.scrollIntoView({ block: 'nearest' });
}

async function saveSettings(form) {
  setStatus('Saving', 'saving');
  let result;
  try {
    result = await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify(settingsPatch(form))
    });
  } catch (err) {
    // Shown in the page, not only the status pill: a lost session (bot restarted) must be obvious.
    if (!els.contentPanel.classList.contains('hidden')) {
      settingsNotice(
        `Not saved: ${err.message}. Get a new login link if the bot restarted.`,
        'error'
      );
    }
    throw err;
  }
  state.settings = result.settings;
  renderSettings();
  if (!result.changed.length) settingsNotice('Nothing to save: the fields were empty.');
  else if (result.restartRequired) settingsNotice('Saved. Restart the bot to apply it.');
  else settingsNotice(`Saved: ${result.changed.join(', ')}. Works now, no restart needed.`, 'ok');
}

async function refresh() {
  setStatus('Loading', 'saving');
  state.data = await api('/api/state');
  render();
  setStatus('Idle');
}

async function loadGroupDetail(gid) {
  setStatus('Loading', 'saving');
  state.groupDetail = await api(`/api/groups/${encodeURIComponent(gid)}/details`);
  state.currentGroupId = gid;
  state.view = 'groupDetail';
  render();
  setStatus('Idle');
}

function showGroups() {
  state.view = 'groups';
  state.currentGroupId = null;
  state.groupDetail = null;
  render();
}

async function loadDmDetail(senderNum) {
  setStatus('Loading', 'saving');
  state.dmDetail = await api(`/api/dms/${encodeURIComponent(senderNum)}/details`);
  state.currentDmId = senderNum;
  state.view = 'dmDetail';
  render();
  setStatus('Idle');
}

function showDms() {
  state.view = 'dms';
  state.currentDmId = null;
  state.dmDetail = null;
  render();
}

async function saveGroupField(target) {
  const gid = target.dataset.id;
  const field = target.dataset.field;
  const value = target.type === 'checkbox' ? target.checked : target.value;
  await api(`/api/groups/${encodeURIComponent(gid)}`, {
    method: 'PATCH',
    body: JSON.stringify({ [field]: value })
  });
  await refresh();
}

async function saveDmField(target) {
  const id = target.dataset.id;
  const field = target.dataset.field;
  const value = target.type === 'checkbox' ? target.checked : target.value;
  await api(`/api/dms/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ [field]: value })
  });
  await refresh();
}

async function createAllowedDm(form) {
  const formData = new FormData(form);
  await api('/api/dms', {
    method: 'POST',
    body: JSON.stringify({
      senderNum: formData.get('senderNum'),
      name: formData.get('name'),
      allowed: true
    })
  });
  form.reset();
  await refresh();
}

async function saveModel(target) {
  const id = target.dataset.id;
  const provider = target.dataset.provider;
  const endpoint = target.dataset.scope === 'group' ? 'groups' : 'dms';
  await api(`/api/${endpoint}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ models: { [provider]: target.value } })
  });
  await refresh();
}

function currentDeepSeekConfig(scope, id) {
  const source =
    scope === 'group'
      ? (state.data.groups || []).find((group) => group.gid === id)
      : (state.data.dms || []).find((dm) => dm.senderNum === id);
  return { ...(source?.deepseek || {}) };
}

async function saveDeepSeekField(target) {
  const id = target.dataset.id;
  const scope = target.dataset.scope;
  const field = target.dataset.field;
  const endpoint = scope === 'group' ? 'groups' : 'dms';
  const deepseek = currentDeepSeekConfig(scope, id);
  if (field === 'thinking') {
    if (target.value === 'default') {
      delete deepseek.thinking;
    } else {
      deepseek.thinking = target.value;
    }
  }
  if (field === 'reasoningEffort') {
    const value = target.value.trim();
    if (value) {
      deepseek.reasoningEffort = value;
    } else {
      delete deepseek.reasoningEffort;
    }
  }
  await api(`/api/${endpoint}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ deepseek })
  });
  await refresh();
}

async function saveMcp(target) {
  const name = target.dataset.id;
  await api(`/api/mcp/${encodeURIComponent(name)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: target.checked })
  });
  await refresh();
}

async function saveBuiltinTool(target) {
  const name = target.dataset.id;
  await api(`/api/tools/builtin/${encodeURIComponent(name)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: target.checked })
  });
  await refresh();
}

async function saveBuiltinToolGroup(target) {
  const groupId = target.dataset.id;
  const enabled = target.dataset.enabled === 'true';
  await api(`/api/tools/builtin-groups/${encodeURIComponent(groupId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled })
  });
  await refresh();
}

async function guardedSave(fn, target) {
  try {
    setStatus('Saving', 'saving');
    await fn(target);
    setStatus('Saved', 'saved');
    window.setTimeout(() => setStatus('Idle'), 1200);
  } catch (err) {
    setStatus(err.message, 'error');
    await refresh().catch(() => {});
  }
}

els.logoutButton.addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST', body: '{}' }).catch(() => {});
  state.data = null;
  state.settings = null;
  els.loginStatus.textContent = 'Signed out.';
  showApp(false);
});

els.refreshButton.addEventListener('click', () => guardedSave(refresh, null));

els.menuButton.addEventListener('click', () =>
  setMenu(!els.appShell.classList.contains('menu-open'))
);
els.scrim.addEventListener('click', () => setMenu(false));

[...els.navItems, ...els.tabs].forEach((item) => {
  item.addEventListener('click', () => {
    if (item.dataset.view === 'more') return setMenu(true);
    state.view = item.dataset.view;
    state.currentGroupId = null;
    state.groupDetail = null;
    state.currentDmId = null;
    state.dmDetail = null;
    render();
  });
});

document.addEventListener('change', (event) => {
  const target = event.target;
  if (target.classList.contains('js-select-all')) {
    const table = target.closest('table');
    table
      .querySelectorAll(`.js-select[data-kind="${target.dataset.kind}"]:not(:disabled)`)
      .forEach((input) => {
        input.checked = target.checked;
      });
    return updateBulkBar(target.dataset.kind);
  }
  if (target.classList.contains('js-select')) return updateBulkBar(target.dataset.kind);
  if (target.classList.contains('js-group-field')) return guardedSave(saveGroupField, target);
  if (target.classList.contains('js-dm-field')) return guardedSave(saveDmField, target);
  if (target.classList.contains('js-model')) return guardedSave(saveModel, target);
  if (target.classList.contains('js-deepseek-field')) return guardedSave(saveDeepSeekField, target);
  if (target.classList.contains('js-mcp-field')) return guardedSave(saveMcp, target);
  if (target.classList.contains('js-builtin-tool-field'))
    return guardedSave(saveBuiltinTool, target);
});

document.addEventListener('submit', (event) => {
  const target = event.target;
  if (target.classList.contains('js-settings-form')) {
    event.preventDefault();
    return guardedSave(saveSettings, target);
  }
  if (target.classList.contains('js-dm-allow-form')) {
    event.preventDefault();
    return guardedSave(createAllowedDm, target);
  }
});

document.addEventListener('click', (event) => {
  const target = event.target;
  if (target.classList.contains('js-group-link')) {
    event.preventDefault();
    const gid = target.dataset.gid;
    if (gid) loadGroupDetail(gid);
  }
  if (target.classList.contains('js-dm-link')) {
    event.preventDefault();
    const sender = target.dataset.sender;
    if (sender) loadDmDetail(sender);
  }
  if (target.classList.contains('js-back-to-groups')) {
    event.preventDefault();
    showGroups();
  }
  if (target.classList.contains('js-back-to-dms')) {
    event.preventDefault();
    showDms();
  }
  if (target.classList.contains('js-telegram-pair')) {
    event.preventDefault();
    api('/api/telegram/pair', { method: 'POST', body: '{}' })
      .then((pairing) => {
        const out = document.querySelector('.js-telegram-pair-out');
        out.innerHTML = `<a href="${escapeHtml(pairing.url)}" rel="noopener" target="_blank">Open in Telegram</a> (works once, 10 min)`;
      })
      .catch((err) => setStatus(err.message, 'error'));
  }
  if (target.classList.contains('js-builtin-tool-group')) {
    event.preventDefault();
    guardedSave(saveBuiltinToolGroup, target);
  }
  if (target.classList.contains('js-bulk-delete')) {
    event.preventDefault();
    runBulkDelete(target).catch((err) => setStatus(err.message, 'error'));
  }
});

// A valid session cookie (from a one-time login link) opens the panel straight away.
refresh().catch(() => showApp(false));
